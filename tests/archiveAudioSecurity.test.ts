import { afterEach, describe, expect, it, vi } from 'vitest';
import { getCatalogTracks, resolveArchiveMp3Url } from '../src/lib/server/archive/great78';
import {
	assertSafeBlobKey,
	getCachedAudio,
	getCachedJson,
	MEMORY_BINARY_MAX_ENTRIES,
	MEMORY_JSON_MAX_ENTRIES,
	setCachedAudio,
	setCachedJson
} from '../src/lib/server/cache/blobCache';
import { GET } from '../src/routes/api/archive-audio/+server';

const SAMPLE_TRACK = getCatalogTracks(1927)[0];
const DOTTED_TRACK = getCatalogTracks(1927).find((t) => t.identifier.includes('.'));

function makeEvent(id: string | null, headers?: Record<string, string>) {
	const url = new URL('https://century-radio.local/api/archive-audio');
	if (id !== null) {
		url.searchParams.set('id', id);
	}
	const request = new Request(url.toString(), { headers });
	return { url, request } as Parameters<typeof GET>[0];
}

async function expectHttpErrorStatus(result: unknown, expectedStatus: number) {
	try {
		await result;
		expect.fail(`Expected HTTP ${expectedStatus} error, but request succeeded`);
	} catch (err) {
		expect(err).toMatchObject({ status: expectedStatus });
	}
}

describe('archive-audio proxy security hardening', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('rejects non-catalog identifiers with 404 without making outbound fetches', async () => {
		const fetchSpy = vi.spyOn(globalThis, 'fetch');

		expect(await resolveArchiveMp3Url('not-in-curated-catalog-item')).toBeNull();
		await expectHttpErrorStatus(GET(makeEvent('not-in-curated-catalog-item')), 404);
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('rejects missing, dot-segment, and path-traversal identifiers with 400', async () => {
		const fetchSpy = vi.spyOn(globalThis, 'fetch');

		for (const badId of [null, '', '.', '..', 'foo..bar', '../secret', 'item/sub', 'bad id']) {
			await expectHttpErrorStatus(GET(makeEvent(badId)), 400);
		}
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('streams valid catalog tracks (including single-dot IDs) with validated headers and nosniff', async () => {
		const targetTrack = DOTTED_TRACK ?? SAMPLE_TRACK;
		const audioBytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00]);
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
			new Response(audioBytes, {
				status: 200,
				headers: {
					'Content-Type': 'audio/mpeg; charset=binary',
					'Content-Length': String(audioBytes.byteLength),
					'Accept-Ranges': 'bytes'
				}
			})
		);

		const res = await GET(makeEvent(targetTrack.identifier));
		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toBe('audio/mpeg');
		expect(res.headers.get('x-content-type-options')).toBe('nosniff');
		expect(res.headers.get('content-length')).toBe(String(audioBytes.byteLength));
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(audioBytes);

		expect(fetchSpy).toHaveBeenCalledTimes(1);
		const [, init] = fetchSpy.mock.calls[0];
		expect(init?.redirect).toBe('manual');
	});

	it('forwards valid byte Range headers and drops invalid Range headers', async () => {
		const fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementation(async () => {
				return new Response(new Uint8Array([1, 2, 3, 4]), {
					status: 206,
					headers: {
						'Content-Type': 'audio/mpeg',
						'Content-Length': '4',
						'Content-Range': 'bytes 0-3/100'
					}
				});
			});

		// Open-ended range probe used by HTML5 audio elements
		const validRes = await GET(makeEvent(SAMPLE_TRACK.identifier, { Range: 'bytes=0-' }));
		expect(validRes.status).toBe(206);
		expect(validRes.headers.get('x-content-type-options')).toBe('nosniff');
		expect(validRes.headers.get('content-range')).toBe('bytes 0-3/100');
		const firstHeaders = fetchSpy.mock.calls[0][1]?.headers as Record<string, string>;
		expect(firstHeaders['Range']).toBe('bytes=0-');

		// Invalid range headers must be dropped
		for (const invalidRange of ['bytes=-', 'bytes=0-10, 20-30', 'items=0-5', 'bytes=abc-def']) {
			await GET(makeEvent(SAMPLE_TRACK.identifier, { Range: invalidRange }));
			const lastCallHeaders = fetchSpy.mock.calls.at(-1)?.[1]?.headers as Record<string, string>;
			expect(lastCallHeaders['Range']).toBeUndefined();
		}
	});

	it('follows HTTPS redirects to *.archive.org and fails closed on disallowed redirect targets', async () => {
		const audioBytes = new Uint8Array([0xff, 0xfb, 0x90, 0x64]);
		const fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValueOnce(
				new Response(null, {
					status: 302,
					headers: {
						Location: 'https://ia800100.us.archive.org/12/items/test/track.mp3'
					}
				})
			)
			.mockResolvedValueOnce(
				new Response(audioBytes, {
					status: 200,
					headers: { 'Content-Type': 'audio/mp3' }
				})
			);

		const res = await GET(makeEvent(SAMPLE_TRACK.identifier));
		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toBe('audio/mp3');
		expect(res.headers.get('x-content-type-options')).toBe('nosniff');
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(audioBytes);
		expect(fetchSpy).toHaveBeenCalledTimes(2);
		expect(fetchSpy.mock.calls[1][0]).toBe(
			'https://ia800100.us.archive.org/12/items/test/track.mp3'
		);

		// Disallowed redirect targets must fail closed with 502
		for (const badTarget of [
			'https://evil.example/payload.mp3',
			'https://archive.org.evil.com/payload.mp3',
			'http://ia800100.us.archive.org/insecure.mp3',
			'https://user:pass@archive.org/download/item/file.mp3'
		]) {
			fetchSpy.mockResolvedValueOnce(
				new Response(null, {
					status: 302,
					headers: { Location: badTarget }
				})
			);
			await expectHttpErrorStatus(GET(makeEvent(SAMPLE_TRACK.identifier)), 502);
		}
	});

	it('fails closed with 502 when redirects exceed maximum hop count', async () => {
		vi.spyOn(globalThis, 'fetch').mockImplementation(
			async () =>
				new Response(null, {
					status: 302,
					headers: { Location: 'https://ia800100.us.archive.org/loop.mp3' }
				})
		);

		await expectHttpErrorStatus(GET(makeEvent(SAMPLE_TRACK.identifier)), 502);
	});

	it('rejects non-audio or missing upstream Content-Type with 502 instead of reflecting', async () => {
		const fetchSpy = vi.spyOn(globalThis, 'fetch');

		for (const badType of ['text/html; charset=utf-8', 'image/svg+xml', 'application/javascript', null]) {
			const headers = new Headers();
			if (badType !== null) headers.set('Content-Type', badType);
			fetchSpy.mockResolvedValueOnce(new Response('<script>alert(1)</script>', { status: 200, headers }));
			await expectHttpErrorStatus(GET(makeEvent(SAMPLE_TRACK.identifier)), 502);
		}
	});

	it('rejects oversized Content-Length with 502 and aborts oversized streamed bodies', async () => {
		const fetchSpy = vi.spyOn(globalThis, 'fetch');

		// Declared Content-Length > 25 MiB
		fetchSpy.mockResolvedValueOnce(
			new Response(new Uint8Array([1, 2, 3]), {
				status: 200,
				headers: {
					'Content-Type': 'audio/mpeg',
					'Content-Length': String(25 * 1024 * 1024 + 1)
				}
			})
		);
		await expectHttpErrorStatus(GET(makeEvent(SAMPLE_TRACK.identifier)), 502);

		// Chunked stream exceeding 25 MiB without Content-Length
		const chunk = new Uint8Array(1024 * 1024); // 1 MiB
		let chunksSent = 0;
		const hugeStream = new ReadableStream<Uint8Array>({
			pull(controller) {
				if (chunksSent < 26) {
					chunksSent++;
					controller.enqueue(chunk);
				} else {
					controller.close();
				}
			}
		});
		fetchSpy.mockResolvedValueOnce(
			new Response(hugeStream, {
				status: 200,
				headers: { 'Content-Type': 'audio/mpeg' }
			})
		);

		const res = await GET(makeEvent(SAMPLE_TRACK.identifier));
		expect(res.headers.get('x-content-type-options')).toBe('nosniff');
		await expect(res.arrayBuffer()).rejects.toThrow(/exceeded maximum allowed size/i);
	});
});

describe('blobCache key validation and bounded memory caches', () => {
	it('rejects unsafe cache keys containing traversal, dot segments, leading slashes, backslashes, or control chars', async () => {
		const badKeys = [
			'',
			'/leading/slash.json',
			'trailing/slash/',
			'double//slash.json',
			'../escape.json',
			'prefix/../escape.json',
			'.',
			'./relative.json',
			'prefix/./file.json',
			'back\\slash.json',
			'null\u0000byte.json',
			'line\nbreak.json'
		];

		for (const key of badKeys) {
			expect(() => assertSafeBlobKey(key)).toThrow(/Blob cache key/);
			await expect(getCachedJson(key)).rejects.toThrow(/Blob cache key/);
			await expect(setCachedJson(key, { ok: true })).rejects.toThrow(/Blob cache key/);
			await expect(getCachedAudio(key)).rejects.toThrow(/Blob cache key/);
			await expect(setCachedAudio(key, new Uint8Array([1]))).rejects.toThrow(/Blob cache key/);
		}

		expect(() => assertSafeBlobKey('broadcasts/wcrn/1926-11-15.v3.json')).not.toThrow();
		expect(() => assertSafeBlobKey('tts/v3/wcrn/1926-11-15/seg-01-id.mp3')).not.toThrow();
	});

	it('evicts oldest entries from in-memory JSON and binary caches when limits are exceeded', async () => {
		const firstJsonKey = 'test-evict-json/entry-0.json';
		await setCachedJson(firstJsonKey, { idx: 0 });
		for (let i = 1; i <= MEMORY_JSON_MAX_ENTRIES; i++) {
			await setCachedJson(`test-evict-json/entry-${i}.json`, { idx: i });
		}
		expect(await getCachedJson(firstJsonKey)).toBeNull();
		expect(await getCachedJson(`test-evict-json/entry-${MEMORY_JSON_MAX_ENTRIES}.json`)).toEqual({
			idx: MEMORY_JSON_MAX_ENTRIES
		});

		const firstAudioKey = 'test-evict-bin/entry-0.mp3';
		await setCachedAudio(firstAudioKey, new Uint8Array([0]));
		for (let i = 1; i <= MEMORY_BINARY_MAX_ENTRIES; i++) {
			await setCachedAudio(`test-evict-bin/entry-${i}.mp3`, new Uint8Array([i % 256]));
		}
		expect(await getCachedAudio(firstAudioKey)).toBeNull();
		expect(await getCachedAudio(`test-evict-bin/entry-${MEMORY_BINARY_MAX_ENTRIES}.mp3`)).toEqual(
			new Uint8Array([MEMORY_BINARY_MAX_ENTRIES % 256])
		);
	});
});
