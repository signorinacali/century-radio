import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const blobMocks = vi.hoisted(() => {
	class MockBlobNotFoundError extends Error {
		constructor() {
			super('Vercel Blob: The requested blob does not exist');
			this.name = 'BlobNotFoundError';
		}
	}

	return {
		BlobNotFoundError: MockBlobNotFoundError,
		get: vi.fn(),
		head: vi.fn(),
		list: vi.fn(),
		put: vi.fn(),
		waitUntil: vi.fn()
	};
});

vi.mock('@vercel/blob', () => ({
	BlobNotFoundError: blobMocks.BlobNotFoundError,
	get: blobMocks.get,
	head: blobMocks.head,
	list: blobMocks.list,
	put: blobMocks.put
}));

vi.mock('@vercel/functions', () => ({
	waitUntil: blobMocks.waitUntil
}));

import {
	BLOB_PUT_TIMEOUT_MS,
	BoundedLruCache,
	clearMemoryCaches,
	flushPendingBlobWrites,
	getCachedAudio,
	getCachedAudioStream,
	getCachedJson,
	getLastBlobError,
	hasCachedBlob,
	listCachedAudioKeys,
	MEMORY_BINARY_MAX_BYTES,
	setCachedAudio,
	setCachedJson
} from '../src/lib/server/cache/blobCache';

function makeStream(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
	return new ReadableStream<Uint8Array>({
		start(controller) {
			for (const chunk of chunks) {
				controller.enqueue(chunk);
			}
			controller.close();
		}
	});
}

describe('BoundedLruCache', () => {
	it('evicts least-recently-used entries when maxEntries is exceeded', () => {
		const cache = new BoundedLruCache<string>(2, 1024);
		cache.set('a', 'alpha', 10);
		cache.set('b', 'beta', 10);

		// Touch 'a' so 'b' becomes least-recently-used
		expect(cache.get('a')).toBe('alpha');

		cache.set('c', 'gamma', 10);

		expect(cache.size).toBe(2);
		expect(cache.byteLength).toBe(20);
		expect(cache.has('b')).toBe(false);
		expect(cache.get('a')).toBe('alpha');
		expect(cache.get('c')).toBe('gamma');
	});

	it('evicts oldest entries to stay within maxBytes budget', () => {
		const cache = new BoundedLruCache<string>(10, 100);
		cache.set('k1', 'v1', 40);
		cache.set('k2', 'v2', 40);
		expect(cache.byteLength).toBe(80);

		// Adding 50 bytes requires evicting k1 (40) -> 40 + 50 = 90 <= 100
		cache.set('k3', 'v3', 50);
		expect(cache.has('k1')).toBe(false);
		expect(cache.has('k2')).toBe(true);
		expect(cache.has('k3')).toBe(true);
		expect(cache.byteLength).toBe(90);

		// Updating an existing key adjusts total byteLength without double-counting
		cache.set('k2', 'v2-smaller', 10);
		expect(cache.byteLength).toBe(60);
	});

	it('skips inserting single items larger than maxBytes and drops any stale entry for the key', () => {
		const cache = new BoundedLruCache<Uint8Array>(5, 100);
		cache.set('big', new Uint8Array(20), 20);
		expect(cache.has('big')).toBe(true);

		const inserted = cache.set('big', new Uint8Array(101), 101);
		expect(inserted).toBe(false);
		expect(cache.has('big')).toBe(false);
		expect(cache.byteLength).toBe(0);
	});
});

describe('blobCache', () => {
	beforeEach(() => {
		clearMemoryCaches();
		blobMocks.get.mockReset();
		blobMocks.head.mockReset();
		blobMocks.list.mockReset();
		blobMocks.put.mockReset();
		blobMocks.waitUntil.mockReset();
		delete process.env.BLOB_READ_WRITE_TOKEN;
	});

	afterEach(async () => {
		await flushPendingBlobWrites();
		delete process.env.BLOB_READ_WRITE_TOKEN;
		vi.restoreAllMocks();
	});

	it('returns warm JSON cache hits without calling JSON.parse', async () => {
		const payload = { id: '1926-07-19', station: 'wcrn', segments: [{ id: 'seg-1' }] };
		await setCachedJson('broadcasts/wcrn/1926-07-19.v3.json', payload);

		const parseSpy = vi.spyOn(JSON, 'parse');
		const hit1 = await getCachedJson<typeof payload>('broadcasts/wcrn/1926-07-19.v3.json');
		const hit2 = await getCachedJson<typeof payload>('broadcasts/wcrn/1926-07-19.v3.json');

		expect(hit1).toBe(payload);
		expect(hit2).toBe(payload);
		expect(parseSpy).not.toHaveBeenCalled();
		expect(blobMocks.get).not.toHaveBeenCalled();
		expect(blobMocks.put).not.toHaveBeenCalled();
	});

	it('parses JSON once on cold Blob hit and avoids JSON.parse on subsequent hits', async () => {
		process.env.BLOB_READ_WRITE_TOKEN = 'test-rw-token';
		const raw = JSON.stringify({ ok: true, count: 42 });
		blobMocks.get.mockResolvedValueOnce({
			statusCode: 200,
			stream: makeStream([new TextEncoder().encode(raw)])
		});

		const parseSpy = vi.spyOn(JSON, 'parse');
		const first = await getCachedJson<{ ok: boolean; count: number }>('json/cold-key.json');
		const second = await getCachedJson<{ ok: boolean; count: number }>('json/cold-key.json');

		expect(first).toEqual({ ok: true, count: 42 });
		expect(second).toBe(first);
		expect(blobMocks.get).toHaveBeenCalledTimes(1);
		expect(parseSpy).toHaveBeenCalledTimes(1);
	});

	it('passes a zero-copy Buffer view to put() in setCachedAudio and skips oversized in-memory items', async () => {
		process.env.BLOB_READ_WRITE_TOKEN = 'test-rw-token';
		blobMocks.put.mockResolvedValue({ url: 'https://blob.example/audio.mp3' });

		// Use a sliced Uint8Array with non-zero byteOffset to verify zero-copy view offset/length
		const backing = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]);
		const slice = backing.subarray(2, 6); // [2, 3, 4, 5]
		await setCachedAudio('tts/v3/wcrn/1926-07-19/seg-01.mp3', slice);

		expect(blobMocks.put).toHaveBeenCalledTimes(1);
		const putBody = blobMocks.put.mock.calls[0][1] as Buffer;
		expect(Buffer.isBuffer(putBody)).toBe(true);
		expect(putBody.buffer).toBe(slice.buffer);
		expect(putBody.byteOffset).toBe(slice.byteOffset);
		expect(putBody.byteLength).toBe(slice.byteLength);
		expect(Array.from(putBody)).toEqual([2, 3, 4, 5]);

		// Oversized binary item must still upload to Blob, but must not be pinned in memory
		const oversized = new Uint8Array(MEMORY_BINARY_MAX_BYTES + 1);
		await setCachedAudio('tts/v3/wcrn/1926-07-19/oversized.mp3', oversized);
		expect(blobMocks.put).toHaveBeenCalledTimes(2);

		// Without token, hasCachedBlob only inspects memoryBinaryCache -> must be false
		delete process.env.BLOB_READ_WRITE_TOKEN;
		expect(await hasCachedBlob('tts/v3/wcrn/1926-07-19/oversized.mp3')).toBe(false);
		expect(await hasCachedBlob('tts/v3/wcrn/1926-07-19/seg-01.mp3')).toBe(true);
	});

	it('returns in-memory bytes on warm getCachedAudioStream hit and passes through Blob stream on cold hit', async () => {
		const warmBytes = new Uint8Array([10, 20, 30]);
		await setCachedAudio('tts/warm.mp3', warmBytes);

		const warm = await getCachedAudioStream('tts/warm.mp3');
		expect(warm).toEqual({ kind: 'bytes', bytes: warmBytes });
		expect(blobMocks.get).not.toHaveBeenCalled();

		process.env.BLOB_READ_WRITE_TOKEN = 'test-rw-token';
		const coldStream = makeStream([new Uint8Array([1, 2]), new Uint8Array([3, 4])]);
		blobMocks.get.mockResolvedValueOnce({
			statusCode: 200,
			stream: coldStream
		});

		const cold = await getCachedAudioStream('tts/cold.mp3');
		expect(cold?.kind).toBe('stream');
		if (cold?.kind === 'stream') {
			expect(cold.stream).toBe(coldStream);
			const buffered = new Uint8Array(await new Response(cold.stream).arrayBuffer());
			expect(Array.from(buffered)).toEqual([1, 2, 3, 4]);
		}

		// Cold streamed audio must not be pinned into memoryBinaryCache
		delete process.env.BLOB_READ_WRITE_TOKEN;
		expect(await hasCachedBlob('tts/cold.mp3')).toBe(false);
	});

	it('checks Blob existence via head() in hasCachedBlob and handles missing/error states cleanly', async () => {
		// Without token: only checks memoryBinaryCache, never calls head()
		expect(await hasCachedBlob('tts/missing.mp3')).toBe(false);
		expect(blobMocks.head).not.toHaveBeenCalled();

		await setCachedAudio('tts/in-memory.mp3', new Uint8Array([9]));
		process.env.BLOB_READ_WRITE_TOKEN = 'test-rw-token';

		// Memory hit short-circuits before head()
		expect(await hasCachedBlob('tts/in-memory.mp3')).toBe(true);
		expect(blobMocks.head).not.toHaveBeenCalled();

		// Remote head() hit
		blobMocks.head.mockResolvedValueOnce({ pathname: 'tts/remote.mp3', size: 1234 });
		expect(await hasCachedBlob('tts/remote.mp3')).toBe(true);
		expect(blobMocks.head).toHaveBeenCalledTimes(1);

		// BlobNotFoundError returns false without setting lastBlobError
		const prevError = getLastBlobError();
		blobMocks.head.mockRejectedValueOnce(new blobMocks.BlobNotFoundError());
		expect(await hasCachedBlob('tts/not-found.mp3')).toBe(false);
		expect(getLastBlobError()).toBe(prevError);

		// Network error records lastBlobError and returns false
		blobMocks.head.mockRejectedValueOnce(new Error('network timeout during head'));
		expect(await hasCachedBlob('tts/network-fail.mp3')).toBe(false);
		expect(getLastBlobError()).toBe('network timeout during head');
	});

	it('resolves setCachedJson before delayed put() finishes, populates memory immediately, passes abortSignal, and registers with waitUntil', async () => {
		process.env.BLOB_READ_WRITE_TOKEN = 'test-rw-token';
		let resolvePut!: () => void;
		let putSettled = false;
		blobMocks.put.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					resolvePut = () => {
						putSettled = true;
						resolve();
					};
				})
		);

		const payload = { id: '1926-07-19', ok: true };
		await setCachedJson('broadcasts/wcrn/1926-07-19.v3.json', payload);

		// Returned before remote put() completed
		expect(putSettled).toBe(false);
		// Memory cache populated synchronously before remote I/O finishes
		expect(await getCachedJson('broadcasts/wcrn/1926-07-19.v3.json')).toBe(payload);
		expect(blobMocks.get).not.toHaveBeenCalled();

		// put() received an AbortSignal timeout guard
		expect(blobMocks.put).toHaveBeenCalledTimes(1);
		const putOptions = blobMocks.put.mock.calls[0][2] as { abortSignal?: AbortSignal };
		expect(putOptions.abortSignal).toBeInstanceOf(AbortSignal);
		expect(BLOB_PUT_TIMEOUT_MS).toBeGreaterThan(0);

		// Background promise registered with Vercel waitUntil
		expect(blobMocks.waitUntil).toHaveBeenCalledTimes(1);
		expect(blobMocks.waitUntil.mock.calls[0][0]).toBeInstanceOf(Promise);

		resolvePut();
		await flushPendingBlobWrites();
		expect(putSettled).toBe(true);
	});

	it('resolves setCachedAudio before delayed put() finishes, populates memory immediately, passes abortSignal, and registers with waitUntil', async () => {
		process.env.BLOB_READ_WRITE_TOKEN = 'test-rw-token';
		let resolvePut!: () => void;
		let putSettled = false;
		blobMocks.put.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					resolvePut = () => {
						putSettled = true;
						resolve();
					};
				})
		);

		const bytes = new Uint8Array([0x49, 0x44, 0x33, 0x04]);
		await setCachedAudio('tts/v3/wcrn/1926-07-19/seg-bg.mp3', bytes, 'audio/mpeg');

		// Returned before remote put() completed
		expect(putSettled).toBe(false);
		// Memory cache populated immediately
		expect(await getCachedAudio('tts/v3/wcrn/1926-07-19/seg-bg.mp3')).toBe(bytes);
		expect(blobMocks.get).not.toHaveBeenCalled();

		// put() received an AbortSignal timeout guard
		expect(blobMocks.put).toHaveBeenCalledTimes(1);
		const putOptions = blobMocks.put.mock.calls[0][2] as { abortSignal?: AbortSignal };
		expect(putOptions.abortSignal).toBeInstanceOf(AbortSignal);

		// Background promise registered with Vercel waitUntil
		expect(blobMocks.waitUntil).toHaveBeenCalledTimes(1);
		expect(blobMocks.waitUntil.mock.calls[0][0]).toBeInstanceOf(Promise);

		resolvePut();
		await flushPendingBlobWrites();
		expect(putSettled).toBe(true);
	});

	it('records failed background put() errors in lastBlobError without throwing or unhandled rejections', async () => {
		process.env.BLOB_READ_WRITE_TOKEN = 'test-rw-token';
		const unhandled: unknown[] = [];
		const onUnhandled = (reason: unknown) => {
			unhandled.push(reason);
		};
		process.on('unhandledRejection', onUnhandled);

		try {
			blobMocks.put.mockRejectedValueOnce(new Error('json blob upload failed'));
			await expect(setCachedJson('broadcasts/wcrn/fail.json', { ok: false })).resolves.toBeUndefined();
			await flushPendingBlobWrites();
			expect(getLastBlobError()).toBe('json blob upload failed');

			blobMocks.put.mockRejectedValueOnce(new Error('audio blob upload timed out'));
			await expect(
				setCachedAudio('tts/v3/wcrn/1926-07-19/fail.mp3', new Uint8Array([1, 2, 3]))
			).resolves.toBeUndefined();
			await flushPendingBlobWrites();
			expect(getLastBlobError()).toBe('audio blob upload timed out');

			// Also verify safe fallback when waitUntil throws outside Vercel runtime
			blobMocks.waitUntil.mockImplementationOnce(() => {
				throw new Error('No Vercel request context');
			});
			blobMocks.put.mockResolvedValueOnce({ url: 'https://blob.example/fallback.json' });
			await expect(setCachedJson('broadcasts/wcrn/fallback.json', { ok: true })).resolves.toBeUndefined();
			await flushPendingBlobWrites();

			expect(unhandled).toEqual([]);
		} finally {
			process.off('unhandledRejection', onUnhandled);
		}
	});

	it('flushPendingBlobWrites() waits for all in-flight uploads to settle and respects an optional timeoutMs bound', async () => {
		process.env.BLOB_READ_WRITE_TOKEN = 'test-rw-token';
		let resolveFirst!: () => void;
		let rejectSecond!: (err: Error) => void;
		let settledCount = 0;

		blobMocks.put
			.mockImplementationOnce(
				() =>
					new Promise<void>((resolve) => {
						resolveFirst = () => {
							settledCount++;
							resolve();
						};
					})
			)
			.mockImplementationOnce(
				() =>
					new Promise<void>((_resolve, reject) => {
						rejectSecond = (err: Error) => {
							settledCount++;
							reject(err);
						};
					})
			);

		await setCachedJson('broadcasts/wcrn/flush-1.json', { n: 1 });
		await setCachedAudio('tts/v3/wcrn/1926-07-19/flush-2.mp3', new Uint8Array([5, 6]));

		let flushDone = false;
		const flushPromise = flushPendingBlobWrites().then(() => {
			flushDone = true;
		});

		await Promise.resolve();
		expect(flushDone).toBe(false);

		resolveFirst();
		await Promise.resolve();
		expect(flushDone).toBe(false);

		rejectSecond(new Error('second upload rejected'));
		await flushPromise;
		expect(flushDone).toBe(true);
		expect(settledCount).toBe(2);
		expect(getLastBlobError()).toBe('second upload rejected');

		// Bounded flush returns once timeoutMs elapses even if a put() is still stalled
		let resolveStalled!: () => void;
		blobMocks.put.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					resolveStalled = resolve;
				})
		);
		await setCachedJson('broadcasts/wcrn/stalled.json', { stalled: true });

		const start = Date.now();
		await flushPendingBlobWrites(30);
		expect(Date.now() - start).toBeLessThan(200);

		resolveStalled();
		await flushPendingBlobWrites();
	});
});

describe('blobCache.listCachedAudioKeys', () => {
	beforeEach(() => {
		clearMemoryCaches();
		blobMocks.list.mockReset();
		blobMocks.get.mockReset();
		blobMocks.put.mockReset();
		process.env.BLOB_READ_WRITE_TOKEN = 'test-blob-token';
	});

	afterEach(() => {
		delete process.env.BLOB_READ_WRITE_TOKEN;
	});

	it('paginates through @vercel/blob list() using hasMore and cursor', async () => {
		blobMocks.list
			.mockResolvedValueOnce({
				blobs: [
					{ pathname: 'tts/v3/wcrn/1926-07-19/seg-01.mp3' },
					{ pathname: 'tts/v3/wcrn/1926-07-19/seg-02.mp3' }
				],
				hasMore: true,
				cursor: 'cursor-page-2'
			})
			.mockResolvedValueOnce({
				blobs: [{ pathname: 'tts/v3/wcrn/1926-07-19/seg-03.mp3' }],
				hasMore: false,
				cursor: undefined
			});

		const keys = await listCachedAudioKeys('tts/v3/wcrn/1926-07-19/');

		expect(blobMocks.list).toHaveBeenCalledTimes(2);
		expect(blobMocks.list).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({
				prefix: 'tts/v3/wcrn/1926-07-19/',
				cursor: undefined,
				token: 'test-blob-token'
			})
		);
		expect(blobMocks.list).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				prefix: 'tts/v3/wcrn/1926-07-19/',
				cursor: 'cursor-page-2',
				token: 'test-blob-token'
			})
		);
		expect([...keys].sort()).toEqual([
			'tts/v3/wcrn/1926-07-19/seg-01.mp3',
			'tts/v3/wcrn/1926-07-19/seg-02.mp3',
			'tts/v3/wcrn/1926-07-19/seg-03.mp3'
		]);
	});

	it('merges matching keys from memoryBinaryCache and ignores other prefixes', async () => {
		blobMocks.put.mockResolvedValue({});
		await setCachedAudio('tts/v3/wgn/1926-07-20/seg-mem.mp3', new Uint8Array([1, 2, 3]));
		await setCachedAudio('tts/v3/wcrn/1926-07-20/seg-other.mp3', new Uint8Array([4, 5, 6]));

		blobMocks.list.mockResolvedValueOnce({
			blobs: [{ pathname: 'tts/v3/wgn/1926-07-20/seg-blob.mp3' }],
			hasMore: false
		});

		const keys = await listCachedAudioKeys('tts/v3/wgn/1926-07-20/');

		expect(keys.has('tts/v3/wgn/1926-07-20/seg-mem.mp3')).toBe(true);
		expect(keys.has('tts/v3/wgn/1926-07-20/seg-blob.mp3')).toBe(true);
		expect(keys.has('tts/v3/wcrn/1926-07-20/seg-other.mp3')).toBe(false);
	});

	it('returns only matching memory keys without calling list() when BLOB_READ_WRITE_TOKEN is unset', async () => {
		delete process.env.BLOB_READ_WRITE_TOKEN;
		await setCachedAudio('tts/v3/2lo/1926-07-21/seg-local.mp3', new Uint8Array([9]));

		const keys = await listCachedAudioKeys('tts/v3/2lo/1926-07-21/');

		expect(blobMocks.list).not.toHaveBeenCalled();
		expect(keys.has('tts/v3/2lo/1926-07-21/seg-local.mp3')).toBe(true);
	});

	it('records list() errors in lastBlobError without throwing', async () => {
		blobMocks.list.mockRejectedValueOnce(new Error('Blob list rate limited'));

		const keys = await listCachedAudioKeys('tts/v3/wcrn/1926-07-22/');

		expect(keys).toBeInstanceOf(Set);
		expect(getLastBlobError()).toContain('Blob list rate limited');
	});
});
