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
		put: vi.fn()
	};
});

vi.mock('@vercel/blob', () => ({
	BlobNotFoundError: blobMocks.BlobNotFoundError,
	get: blobMocks.get,
	head: blobMocks.head,
	put: blobMocks.put
}));

import { buildBroadcastCacheKey } from '../src/lib/server/broadcastService';
import {
	clearMemoryCaches,
	setCachedAudio,
	setCachedJson
} from '../src/lib/server/cache/blobCache';
import { buildDeterministicBroadcast } from '../src/lib/server/llm/scriptGenerator';
import {
	buildTtsCacheKey,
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

	it('checks existing prewarmed MP3s via head() without calling get() to download audio', async () => {
		const day = buildDeterministicBroadcast('1926-07-19', sampleFacts, 'wcrn');
		const expectedRequests = listTtsRequestsForDay(day);
		await setCachedJson(buildBroadcastCacheKey('1926-07-19', 'wcrn'), day);

		process.env.BLOB_READ_WRITE_TOKEN = 'test-token-prewarm-head';
		blobMocks.head.mockResolvedValue({ pathname: 'tts/mock.mp3', size: 12345 });

		const result = await prewarmBroadcastDayTts('1926-07-19', 'wcrn');

		expect(result.ok).toBe(true);
		expect(result.incomplete).toBe(false);
		expect(result.cached).toBe(expectedRequests.length);
		expect(result.synthesized).toBe(0);
		expect(result.failed).toBe(0);
		expect(blobMocks.head).toHaveBeenCalledTimes(expectedRequests.length);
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
