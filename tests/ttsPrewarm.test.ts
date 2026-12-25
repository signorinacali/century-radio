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
		put: vi.fn()
	};
});

const ttsSpies = vi.hoisted(() => ({
	setCachedAudio: null as null | ReturnType<typeof vi.fn>,
	synthesizeDeepgramSpeech: null as null | ReturnType<typeof vi.fn>,
	synthesizeBroadcastScript: null as null | ReturnType<typeof vi.fn>,
	real: {} as Record<string, (...args: unknown[]) => unknown>
}));

vi.mock('@vercel/blob', () => ({
	BlobNotFoundError: blobMocks.BlobNotFoundError,
	get: blobMocks.get,
	head: blobMocks.head,
	list: blobMocks.list,
	put: blobMocks.put
}));

vi.mock('../src/lib/server/cache/blobCache', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../src/lib/server/cache/blobCache')>();
	ttsSpies.real.setCachedAudio = actual.setCachedAudio as (...args: unknown[]) => unknown;
	ttsSpies.setCachedAudio = vi.fn(actual.setCachedAudio);
	return {
		...actual,
		setCachedAudio: ttsSpies.setCachedAudio
	};
});

vi.mock('../src/lib/server/tts/deepgram', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../src/lib/server/tts/deepgram')>();
	ttsSpies.real.synthesizeDeepgramSpeech = actual.synthesizeDeepgramSpeech as (...args: unknown[]) => unknown;
	ttsSpies.real.synthesizeBroadcastScript = actual.synthesizeBroadcastScript as (...args: unknown[]) => unknown;
	ttsSpies.synthesizeDeepgramSpeech = vi.fn(actual.synthesizeDeepgramSpeech);
	ttsSpies.synthesizeBroadcastScript = vi.fn(actual.synthesizeBroadcastScript);
	return {
		...actual,
		synthesizeDeepgramSpeech: ttsSpies.synthesizeDeepgramSpeech,
		synthesizeBroadcastScript: ttsSpies.synthesizeBroadcastScript
	};
});

import { buildBroadcastCacheKey } from '../src/lib/server/broadcastService';
import {
	assertSafeBlobKey,
	clearMemoryCaches,
	getCachedAudio,
	getCachedAudioStream,
	getCachedJson,
	hasCachedBlob,
	setCachedAudio,
	setCachedJson
} from '../src/lib/server/cache/blobCache';
import { buildDeterministicBroadcast } from '../src/lib/server/llm/scriptGenerator';
import {
	buildTtsCacheKey,
	isValidSegmentId,
	listTtsRequestsForDay,
	prewarmBroadcastDayTts,
	resolveTtsAudio
} from '../src/lib/server/tts/prewarm';
import { GET as ttsGetHandler } from '../src/routes/api/tts/+server';

const sampleFacts = [
	{
		kind: 'event' as const,
		year: 1926,
		date: '1926-07-19',
		text: 'The Paramount Theatre opened its summer stage in New York.',
		source: {
			provider: 'wikipedia' as const,
			title: 'Paramount Theatre — July 19, 1926',
			url: 'https://en.wikipedia.org/wiki/Paramount_Theatre_(New_York_City)',
			originalDate: '1926-07-19'
		},
		detailedContext:
			'Opened as a grand 3,664-seat movie palace and showcase theater on Times Square in Midtown Manhattan.',
		pressCitations: [
			{
				newspaper: 'The New York Times',
				headline: 'Brilliant Opening at New Paramount',
				date: 'July 20, 1926',
				url: 'https://www.nytimes.com/'
			}
		]
	},
	{
		kind: 'death' as const,
		year: 1926,
		date: '1926-07-19',
		text: 'Clement Shorter, 69, British journalist and editor of The Sphere.',
		source: {
			provider: 'wikipedia' as const,
			title: 'Clement Shorter — July 19, 1926',
			originalDate: '1926-07-19'
		},
		category: 'obituary'
	}
];

describe('TTS pre-warm', () => {
	beforeEach(() => {
		clearMemoryCaches();
		blobMocks.get.mockReset();
		blobMocks.head.mockReset();
		blobMocks.list.mockReset();
		blobMocks.put.mockReset();
		blobMocks.get.mockResolvedValue(null);
	});

	afterEach(() => {
		// Restore in case a test mutated the environment
		process.env.BLOB_READ_WRITE_TOKEN = '';
		vi.restoreAllMocks();
	});

	it('builds cache keys byte-identical to the /api/tts format for main and intro parts', () => {
		expect(
			buildTtsCacheKey({ stationId: 'wcrn', date: '1926-07-19', segmentId: 'seg-01-id', part: 'main' })
		).toBe('tts/v3/wcrn/1926-07-19/seg-01-id.mp3');
		expect(
			buildTtsCacheKey({ stationId: 'wgn', date: '1926-11-15', segmentId: 'seg-07-ads', part: 'intro' })
		).toBe('tts/v3/wgn/1926-11-15/seg-07-ads-intro.mp3');
		// Unrecognized station IDs normalize to wcrn exactly like /api/tts does
		expect(
			buildTtsCacheKey({ stationId: 'bogus', date: '1926-07-19', segmentId: 'seg-02-news', part: 'main' })
		).toBe('tts/v3/wcrn/1926-07-19/seg-02-news.mp3');
	});

	it('lists one main request per tts_blob segment and one intro request per introAudioUrl, with no duplicate pairs', () => {
		const day = buildDeterministicBroadcast('1926-07-19', sampleFacts, 'wcrn');
		const requests = listTtsRequestsForDay(day);

		const ttsSegments = day.segments.filter(
			(s) => s.audio.sourceType === 'tts_blob' && s.audio.url.startsWith('/api/tts')
		);
		const introSegments = day.segments.filter(
			(s) => s.introAudioUrl && s.introAudioUrl.startsWith('/api/tts') && s.introAudioUrl.includes('part=intro')
		);

		const mainRequests = requests.filter((r) => r.part === 'main');
		const introRequests = requests.filter((r) => r.part === 'intro');

		expect(mainRequests.length).toBe(ttsSegments.length);
		expect(mainRequests.length).toBeGreaterThan(0);
		expect(introRequests.length).toBe(introSegments.length);
		expect(introRequests.length).toBeGreaterThan(0);

		// Every request carries the day id and station id, and the segment id from its URL
		for (const r of requests) {
			expect(r.date).toBe(day.id);
			expect(r.stationId).toBe(day.stationId);
			expect(r.segmentId.length).toBeGreaterThan(0);
		}
		expect(mainRequests.map((r) => r.segmentId).sort()).toEqual(
			ttsSegments.map((s) => s.id).sort()
		);
		expect(introRequests.map((r) => r.segmentId).sort()).toEqual(
			introSegments.map((s) => s.id).sort()
		);

		// No duplicate segment:part pairs
		const pairs = requests.map((r) => `${r.segmentId}:${r.part}`);
		expect(new Set(pairs).size).toBe(pairs.length);
	});

	it('skips all synthesis with reason no_blob_token when BLOB_READ_WRITE_TOKEN is unset', async () => {
		delete process.env.BLOB_READ_WRITE_TOKEN;

		const result = await prewarmBroadcastDayTts('1926-07-19', 'wcrn');

		expect(result.ok).toBe(true);
		expect(result.reason).toBe('no_blob_token');
		expect(result.items).toEqual([]);
		expect(result.synthesized).toBe(0);
		expect(result.cached).toBe(0);
		expect(result.failed).toBe(0);
		expect(result.incomplete).toBe(false);
	});

	it('skips with reason no_broadcast instead of triggering cold generation when the day is not cached', async () => {
		// Any token value works: the broadcast cache lookup fails (uncached key),
		// and pre-warm must return without calling getOrCreateBroadcastDay.
		process.env.BLOB_READ_WRITE_TOKEN = 'test-token-unused-for-uncached-key';

		const result = await prewarmBroadcastDayTts('1926-07-19', 'wcrn');

		expect(result.ok).toBe(true);
		expect(result.reason).toBe('no_broadcast');
		expect(result.items).toEqual([]);
		expect(result.synthesized).toBe(0);
		expect(result.failed).toBe(0);

		delete process.env.BLOB_READ_WRITE_TOKEN;
	});

	it('checks existing prewarmed MP3s via list() prefix listing without calling get() to download audio', async () => {
		const day = buildDeterministicBroadcast('1926-07-19', sampleFacts, 'wcrn');
		const expectedRequests = listTtsRequestsForDay(day);
		await setCachedJson(buildBroadcastCacheKey('1926-07-19', 'wcrn'), day);

		process.env.BLOB_READ_WRITE_TOKEN = 'test-token-prewarm-list';
		blobMocks.list.mockResolvedValueOnce({
			blobs: expectedRequests.map((r) => ({ pathname: buildTtsCacheKey(r) })),
			hasMore: false
		});

		const result = await prewarmBroadcastDayTts('1926-07-19', 'wcrn');

		expect(result.ok).toBe(true);
		expect(result.incomplete).toBe(false);
		expect(result.cached).toBe(expectedRequests.length);
		expect(result.synthesized).toBe(0);
		expect(result.failed).toBe(0);
		expect(blobMocks.list).toHaveBeenCalledTimes(1);
		expect(blobMocks.get).not.toHaveBeenCalled();
	});

	it('streams Blob audio directly through resolveTtsAudio and /api/tts without buffering', async () => {
		process.env.BLOB_READ_WRITE_TOKEN = 'test-token-stream';
		const audioChunk = new Uint8Array([0x49, 0x44, 0x33, 0x04]);
		const blobStream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(audioChunk);
				controller.close();
			}
		});
		blobMocks.get.mockResolvedValueOnce({
			statusCode: 200,
			stream: blobStream
		});

		const resolved = await resolveTtsAudio({
			date: '1926-07-19',
			stationId: 'wcrn',
			segmentId: 'seg-01-id',
			part: 'main'
		});
		expect(resolved.ok).toBe(true);
		if (resolved.ok) {
			expect(resolved.fromCache).toBe(true);
			expect(resolved.stream).toBe(blobStream);
			expect(resolved.bytes).toBeUndefined();
			await resolved.stream?.cancel();
		}

		const routeStream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(audioChunk);
				controller.close();
			}
		});
		blobMocks.get.mockResolvedValueOnce({
			statusCode: 200,
			stream: routeStream
		});

		const response = await ttsGetHandler({
			url: new URL('https://radio.local/api/tts?date=1926-07-19&station=wcrn&segment=seg-01-id')
		} as Parameters<typeof ttsGetHandler>[0]);

		expect(response.status).toBe(200);
		expect(response.headers.get('Content-Type')).toBe('audio/mpeg');
		expect(response.headers.get('Cache-Control')).toBe('public, max-age=86400, immutable');
		expect(response.body).toBe(routeStream);
		const bodyBytes = new Uint8Array(await response.arrayBuffer());
		expect(Array.from(bodyBytes)).toEqual([0x49, 0x44, 0x33, 0x04]);
	});

	it('serves in-memory cached TTS audio from /api/tts via zero-copy Buffer view', async () => {
		const backing = new Uint8Array([0, 99, 100, 101, 102, 0]);
		const slice = backing.subarray(1, 5);
		const cacheKey = buildTtsCacheKey({
			stationId: 'wcrn',
			date: '1926-07-19',
			segmentId: 'seg-01-id',
			part: 'main'
		});
		await setCachedAudio(cacheKey, slice);

		const response = await ttsGetHandler({
			url: new URL('https://radio.local/api/tts?date=1926-07-19&station=wcrn&segment=seg-01-id')
		} as Parameters<typeof ttsGetHandler>[0]);

		expect(response.status).toBe(200);
		expect(response.headers.get('Content-Type')).toBe('audio/mpeg');
		expect(response.headers.get('Cache-Control')).toBe('public, max-age=86400, immutable');
		expect(blobMocks.get).not.toHaveBeenCalled();
		const bodyBytes = new Uint8Array(await response.arrayBuffer());
		expect(Array.from(bodyBytes)).toEqual([99, 100, 101, 102]);
	});
});

function mockBlobStream(bytes: Uint8Array) {
	return {
		stream: new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(bytes);
				controller.close();
			}
		})
	};
}

describe('TTS segment and Blob key validation', () => {
	beforeEach(() => {
		clearMemoryCaches();
		blobMocks.get.mockReset().mockResolvedValue(null);
		blobMocks.head.mockReset();
		blobMocks.put.mockReset().mockResolvedValue(undefined);
	});

	afterEach(() => {
		process.env.BLOB_READ_WRITE_TOKEN = '';
		vi.restoreAllMocks();
	});

	it('validates segment IDs against strict allowlist', () => {
		expect(isValidSegmentId('seg-01-id')).toBe(true);
		expect(isValidSegmentId('seg_02_news')).toBe(true);
		expect(isValidSegmentId('a'.repeat(128))).toBe(true);

		const invalidIds = [
			'',
			'a'.repeat(129),
			'..',
			'../secret',
			'seg/01',
			'seg\\01',
			'seg?foo=bar',
			'seg#hash',
			'seg%2e%2e',
			'seg 01',
			'seg.mp3',
			'seg\n01'
		];
		for (const id of invalidIds) {
			expect(isValidSegmentId(id), `expected ${JSON.stringify(id)} to be invalid`).toBe(false);
		}
	});

	it('throws in buildTtsCacheKey when segmentId or date is invalid', () => {
		const badSegments = ['', '..', '../secret', 'a/b', 'a\\b', 'a?b', 'a#b'];
		for (const segmentId of badSegments) {
			expect(() =>
				buildTtsCacheKey({ stationId: 'wcrn', date: '1926-07-19', segmentId, part: 'main' })
			).toThrow();
		}

		expect(() =>
			buildTtsCacheKey({ stationId: 'wcrn', date: '../1926-07-19', segmentId: 'seg-01-id', part: 'main' })
		).toThrow();
		expect(() =>
			buildTtsCacheKey({ stationId: 'wcrn', date: 'not-a-date', segmentId: 'seg-01-id', part: 'main' })
		).toThrow();
	});

	it('rejects invalid segmentId or date in resolveTtsAudio with HTTP 400 without calling @vercel/blob get()', async () => {
		process.env.BLOB_READ_WRITE_TOKEN = 'test-token';
		const badSegments = ['', '..', '../../broadcasts/wcrn/1926-07-19.v3.json', 'a/b', 'a\\b', 'a?b', 'a#b'];

		for (const segmentId of badSegments) {
			const res = await resolveTtsAudio({
				date: '1926-07-19',
				stationId: 'wcrn',
				segmentId,
				part: 'main'
			});
			expect(res).toEqual({ ok: false, status: 400, error: 'Invalid date or segment parameter' });
		}

		const badDateRes = await resolveTtsAudio({
			date: '1926-99-99',
			stationId: 'wcrn',
			segmentId: 'seg-01-id',
			part: 'main'
		});
		expect(badDateRes).toEqual({ ok: false, status: 400, error: 'Invalid date or segment parameter' });
		expect(blobMocks.get).not.toHaveBeenCalled();
	});

	it('resolves valid seg-01-id via @vercel/blob get() in resolveTtsAudio', async () => {
		process.env.BLOB_READ_WRITE_TOKEN = 'test-token';
		const audioBytes = new Uint8Array([0x49, 0x44, 0x33, 0x04]);
		blobMocks.get.mockResolvedValueOnce(mockBlobStream(audioBytes));

		const res = await resolveTtsAudio({
			date: '1926-07-20',
			stationId: 'wcrn',
			segmentId: 'seg-01-id',
			part: 'main'
		});

		expect(res.ok).toBe(true);
		if (res.ok) {
			expect(res.fromCache).toBe(true);
			expect(res.cacheKey).toBe('tts/v3/wcrn/1926-07-20/seg-01-id.mp3');
			const bodyBytes = res.stream
				? new Uint8Array(await new Response(res.stream).arrayBuffer())
				: res.bytes;
			expect(Array.from(bodyBytes)).toEqual(Array.from(audioBytes));
		}
		expect(blobMocks.get).toHaveBeenCalledTimes(1);
		expect(blobMocks.get).toHaveBeenCalledWith(
			'tts/v3/wcrn/1926-07-20/seg-01-id.mp3',
			expect.objectContaining({ access: 'private' })
		);
	});

	it('rejects invalid segment parameters in GET /api/tts with 400 without calling @vercel/blob get()', async () => {
		process.env.BLOB_READ_WRITE_TOKEN = 'test-token';
		const badSegments = ['', '..', '../secret', 'a/b', 'a\\b', 'a?b', 'a#b'];

		for (const seg of badSegments) {
			const url = new URL('https://century.test/api/tts');
			url.searchParams.set('date', '1926-07-21');
			url.searchParams.set('station', 'wcrn');
			url.searchParams.set('segment', seg);

			await expect(ttsGetHandler({ url } as Parameters<typeof ttsGetHandler>[0])).rejects.toMatchObject({
				status: 400
			});
		}

		expect(blobMocks.get).not.toHaveBeenCalled();
	});

	it('serves valid seg-01-id audio in GET /api/tts', async () => {
		process.env.BLOB_READ_WRITE_TOKEN = 'test-token';
		const audioBytes = new Uint8Array([0xff, 0xfb, 0x90, 0x00]);
		blobMocks.get.mockResolvedValueOnce(mockBlobStream(audioBytes));

		const url = new URL('https://century.test/api/tts?date=1926-07-22&station=wcrn&segment=seg-01-id');
		const response = await ttsGetHandler({ url } as Parameters<typeof ttsGetHandler>[0]);

		expect(response.status).toBe(200);
		expect(response.headers.get('Content-Type')).toBe('audio/mpeg');
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(audioBytes);
		expect(blobMocks.get).toHaveBeenCalledTimes(1);
		expect(blobMocks.get).toHaveBeenCalledWith(
			'tts/v3/wcrn/1926-07-22/seg-01-id.mp3',
			expect.objectContaining({ access: 'private' })
		);
	});

	it('validates Blob cache keys across blobCache helpers without invoking @vercel/blob on unsafe keys', async () => {
		process.env.BLOB_READ_WRITE_TOKEN = 'test-token';

		const validKeys = [
			'broadcasts/wcrn/1926-07-19.v3.json',
			'tts/v3/wcrn/1926-07-19/seg-01-id.mp3',
			'archive-meta/78_sample_record.json',
			'wiki-summary/paramount_theatre_(new_york_city).json'
		];
		for (const key of validKeys) {
			expect(() => assertSafeBlobKey(key), `expected ${key} to be valid`).not.toThrow();
		}

		const unsafeKeys = [
			'',
			'/leading/slash.json',
			'trailing/slash/',
			'empty//segment.json',
			'.',
			'..',
			'tts/v3/./seg-01-id.mp3',
			'tts/v3/../broadcasts/wcrn/1926-07-19.v3.json',
			'tts/v3/back\\slash.mp3',
			'tts/v3/query?a=1.mp3',
			'tts/v3/frag#hash.mp3',
			'tts/v3/encoded%2e%2e.mp3',
			'tts/v3/white space.mp3',
			'tts/v3/ctrl\nchar.mp3',
			'tts/v3/null\x00byte.mp3'
		];

		for (const key of unsafeKeys) {
			expect(() => assertSafeBlobKey(key), `expected ${JSON.stringify(key)} to throw`).toThrow();
			await expect(getCachedJson(key)).rejects.toThrow();
			await expect(setCachedJson(key, { ok: true })).rejects.toThrow();
			await expect(getCachedAudio(key)).rejects.toThrow();
			await expect(getCachedAudioStream(key)).rejects.toThrow();
			await expect(hasCachedBlob(key)).rejects.toThrow();
			await expect(setCachedAudio(key, new Uint8Array([1, 2, 3]))).rejects.toThrow();
		}

		expect(blobMocks.get).not.toHaveBeenCalled();
		expect(blobMocks.head).not.toHaveBeenCalled();
		expect(blobMocks.put).not.toHaveBeenCalled();
	});
});

describe('TTS in-process coalescing', () => {
	beforeEach(() => {
		clearMemoryCaches();
		blobMocks.get.mockReset().mockResolvedValue(null);
		blobMocks.head.mockReset();
		blobMocks.list.mockReset();
		blobMocks.put.mockReset().mockResolvedValue(undefined);
		ttsSpies.setCachedAudio!.mockReset().mockImplementation(ttsSpies.real.setCachedAudio);
		ttsSpies.synthesizeDeepgramSpeech!
			.mockReset()
			.mockImplementation(ttsSpies.real.synthesizeDeepgramSpeech);
		ttsSpies.synthesizeBroadcastScript!
			.mockReset()
			.mockImplementation(ttsSpies.real.synthesizeBroadcastScript);
	});

	afterEach(() => {
		process.env.BLOB_READ_WRITE_TOKEN = '';
		vi.restoreAllMocks();
	});

	it('coalesces K=5 concurrent cold resolveTtsAudio calls into 1 Blob lookup, 1 synthesis, and 1 Blob write', async () => {
		process.env.BLOB_READ_WRITE_TOKEN = 'test-token-coalesce';
		const day = buildDeterministicBroadcast('1926-07-19', sampleFacts, 'wcrn');
		const firstMain = listTtsRequestsForDay(day).find((r) => r.part === 'main')!;
		const synthesizedBytes = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0xaa, 0xbb]);

		let releaseSynth!: (bytes: Uint8Array) => void;
		ttsSpies.synthesizeBroadcastScript!.mockImplementation(
			() =>
				new Promise<Uint8Array>((resolve) => {
					releaseSynth = resolve;
				})
		);

		const K = 5;
		const pending = Array.from({ length: K }, () => resolveTtsAudio(firstMain, { day }));

		// Wait a microtask tick so the first caller enters synthesis and callers 2..5 attach to inFlightTts
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(ttsSpies.synthesizeBroadcastScript).toHaveBeenCalledTimes(1);

		releaseSynth(synthesizedBytes);
		const results = await Promise.all(pending);

		expect(blobMocks.get).toHaveBeenCalledTimes(1);
		expect(ttsSpies.synthesizeBroadcastScript).toHaveBeenCalledTimes(1);
		expect(ttsSpies.setCachedAudio).toHaveBeenCalledTimes(1);
		expect(blobMocks.put).toHaveBeenCalledTimes(1);

		for (const res of results) {
			expect(res.ok).toBe(true);
			if (res.ok) {
				expect(res.fromCache).toBe(false);
				expect(res.bytes).toBeDefined();
				expect(Array.from(res.bytes!)).toEqual(Array.from(synthesizedBytes));
			}
		}

		console.info(
			'[benchmark:tts-coalescing]',
			JSON.stringify({
				concurrentRequests: K,
				before: { blobLookups: K, deepgramCalls: K, blobWrites: K },
				after: {
					blobLookups: blobMocks.get.mock.calls.length,
					deepgramCalls: ttsSpies.synthesizeBroadcastScript!.mock.calls.length,
					blobWrites: blobMocks.put.mock.calls.length
				}
			})
		);
	});

	it('clears inFlightTts after a failed 503 synthesis so subsequent calls retry and succeed', async () => {
		process.env.BLOB_READ_WRITE_TOKEN = 'test-token-retry';
		const day = buildDeterministicBroadcast('1926-07-19', sampleFacts, 'wcrn');
		const firstMain = listTtsRequestsForDay(day).find((r) => r.part === 'main')!;

		ttsSpies.synthesizeBroadcastScript!.mockRejectedValueOnce(new Error('Deepgram 429 rate limited'));

		const [firstA, firstB] = await Promise.all([
			resolveTtsAudio(firstMain, { day }),
			resolveTtsAudio(firstMain, { day })
		]);

		expect(firstA).toEqual({ ok: false, status: 503, error: 'Deepgram 429 rate limited' });
		expect(firstB).toEqual({ ok: false, status: 503, error: 'Deepgram 429 rate limited' });
		expect(ttsSpies.synthesizeBroadcastScript).toHaveBeenCalledTimes(1);
		expect(ttsSpies.setCachedAudio).not.toHaveBeenCalled();

		// Retry after failure must not return a stale in-flight failure
		const recoveredBytes = new Uint8Array([0xff, 0xfb, 0x90, 0x64]);
		ttsSpies.synthesizeBroadcastScript!.mockResolvedValueOnce(recoveredBytes);

		const retry = await resolveTtsAudio(firstMain, { day });
		expect(retry.ok).toBe(true);
		if (retry.ok) {
			expect(retry.fromCache).toBe(false);
			expect(Array.from(retry.bytes!)).toEqual(Array.from(recoveredBytes));
		}
		expect(ttsSpies.synthesizeBroadcastScript).toHaveBeenCalledTimes(2);
		expect(ttsSpies.setCachedAudio).toHaveBeenCalledTimes(1);
	});

	it('tees shared Blob streams so concurrent warm-cache callers each receive an unlocked stream', async () => {
		process.env.BLOB_READ_WRITE_TOKEN = 'test-token-stream-coalesce';
		const audioBytes = new Uint8Array([0x49, 0x44, 0x33, 0x05, 0x06]);
		let releaseBlobGet!: (value: { statusCode: number; stream: ReadableStream<Uint8Array> }) => void;
		blobMocks.get.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					releaseBlobGet = resolve;
				})
		);

		const req = {
			date: '1926-07-23',
			stationId: 'wcrn' as const,
			segmentId: 'seg-01-id',
			part: 'main' as const
		};

		const pending = [resolveTtsAudio(req), resolveTtsAudio(req), resolveTtsAudio(req)];
		releaseBlobGet({ statusCode: 200, ...mockBlobStream(audioBytes) });

		const results = await Promise.all(pending);
		expect(blobMocks.get).toHaveBeenCalledTimes(1);

		for (const res of results) {
			expect(res.ok).toBe(true);
			if (res.ok) {
				expect(res.fromCache).toBe(true);
				expect(res.stream).toBeDefined();
				const body = new Uint8Array(await new Response(res.stream).arrayBuffer());
				expect(Array.from(body)).toEqual(Array.from(audioBytes));
			}
		}
	});
});
