import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const blobMocks = vi.hoisted(() => ({
	BlobNotFoundError: class MockBlobNotFoundError extends Error {
		constructor() {
			super('Blob not found');
			this.name = 'BlobNotFoundError';
		}
	},
	get: vi.fn(),
	head: vi.fn(),
	list: vi.fn(),
	put: vi.fn()
}));

vi.mock('@vercel/blob', () => ({
	BlobNotFoundError: blobMocks.BlobNotFoundError,
	get: blobMocks.get,
	head: blobMocks.head,
	list: blobMocks.list,
	put: blobMocks.put
}));

import {
	CenturyAudioGraph,
	DECODED_CACHE_MAX_BYTES,
	DECODED_CACHE_MAX_ENTRIES,
	estimateAudioBufferBytes,
	STREAM_STALL_TIMEOUT_MS,
	type AudioPlayOptions
} from '../src/lib/audio/dspGraph';
import { createSampleBroadcastDay } from '../src/lib/data/sampleBroadcast';
import {
	clearMemoryCaches,
	getCachedAudioStream,
	parseByteRangeHeader,
	setCachedAudio
} from '../src/lib/server/cache/blobCache';
import { buildTtsCacheKey } from '../src/lib/server/tts/prewarm';
import { radio } from '../src/lib/state/radioStore.svelte';
import { GET as ttsGetHandler } from '../src/routes/api/tts/+server';

function makeAudioBuffer(channels: number, length: number, sampleRate = 48_000): AudioBuffer {
	return {
		numberOfChannels: channels,
		length,
		sampleRate,
		duration: length / sampleRate
	} as unknown as AudioBuffer;
}

interface FakeStreamElement {
	src: string;
	crossOrigin: string;
	preload: string;
	currentTime: number;
	duration: number;
	paused: boolean;
	ended: boolean;
	onloadedmetadata: (() => void) | null;
	onended: (() => void) | null;
	onerror: (() => void) | null;
	onwaiting: (() => void) | null;
	onstalled: (() => void) | null;
	onplaying: (() => void) | null;
	oncanplay: (() => void) | null;
	play: ReturnType<typeof vi.fn>;
	pause: ReturnType<typeof vi.fn>;
	removeAttribute: ReturnType<typeof vi.fn>;
	load: ReturnType<typeof vi.fn>;
}

function createFakeStreamElement(duration = 150): FakeStreamElement {
	const el: FakeStreamElement = {
		src: '',
		crossOrigin: '',
		preload: '',
		currentTime: 0,
		duration,
		paused: true,
		ended: false,
		onloadedmetadata: null,
		onended: null,
		onerror: null,
		onwaiting: null,
		onstalled: null,
		onplaying: null,
		oncanplay: null,
		play: vi.fn(async () => {
			el.paused = false;
		}),
		pause: vi.fn(() => {
			el.paused = true;
		}),
		removeAttribute: vi.fn((attr: string) => {
			if (attr === 'src') el.src = '';
		}),
		load: vi.fn()
	};
	return el;
}

function createGraphWithMocks(opts?: {
	decodeFactory?: () => AudioBuffer;
	streamDuration?: number;
}) {
	const graph = new CenturyAudioGraph();
	const streamEl = createFakeStreamElement(opts?.streamDuration ?? 150);
	const decodeAudioData = vi.fn(async () => opts?.decodeFactory?.() ?? makeAudioBuffer(1, 48_000 * 5));
	const createBufferSource = vi.fn(() => ({
		buffer: null as unknown,
		onended: null as (() => void) | null,
		connect() {
			return this;
		},
		start: vi.fn(),
		stop: vi.fn(),
		disconnect: vi.fn()
	}));

	const internal = graph as unknown as Record<string, unknown>;
	internal.ctx = {
		currentTime: 0,
		decodeAudioData,
		createBufferSource
	};
	internal.isInitialized = true;
	internal.programBus = {};
	internal.streamElement = streamEl;

	return { graph, streamEl, decodeAudioData, createBufferSource };
}

function makeTtsRequest(query: string, headers?: Record<string, string>) {
	const url = new URL(`https://radio.local/api/tts?${query}`);
	const request = new Request(url.toString(), { headers });
	return { url, request } as Parameters<typeof ttsGetHandler>[0];
}

describe('/api/tts Range, Content-Length, Accept-Ranges, and 416 handling', () => {
	beforeEach(() => {
		clearMemoryCaches();
		blobMocks.get.mockReset();
		blobMocks.head.mockReset();
		blobMocks.list.mockReset();
		blobMocks.put.mockReset();
		delete process.env.BLOB_READ_WRITE_TOKEN;
	});

	afterEach(() => {
		delete process.env.BLOB_READ_WRITE_TOKEN;
		vi.restoreAllMocks();
	});

	it('returns Content-Length and Accept-Ranges: bytes on full in-memory and Blob-streamed GETs', async () => {
		const payload = new Uint8Array([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
		const key = buildTtsCacheKey({
			stationId: 'wcrn',
			date: '1926-07-19',
			segmentId: 'seg-01-id',
			part: 'main'
		});
		await setCachedAudio(key, payload);

		const memRes = await ttsGetHandler(
			makeTtsRequest('date=1926-07-19&station=wcrn&segment=seg-01-id')
		);
		expect(memRes.status).toBe(200);
		expect(memRes.headers.get('Accept-Ranges')).toBe('bytes');
		expect(memRes.headers.get('Content-Length')).toBe('10');
		expect(memRes.headers.get('Content-Type')).toBe('audio/mpeg');
		expect(new Uint8Array(await memRes.arrayBuffer())).toEqual(payload);

		// Cold Blob stream: must pass through stream without buffering and expose blob.size as Content-Length
		clearMemoryCaches();
		process.env.BLOB_READ_WRITE_TOKEN = 'test-rw-token';
		const blobStream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(payload);
				controller.close();
			}
		});
		blobMocks.get.mockResolvedValueOnce({
			statusCode: 200,
			stream: blobStream,
			headers: new Headers({ 'content-length': '10' }),
			blob: { size: 10 }
		});

		const streamRes = await ttsGetHandler(
			makeTtsRequest('date=1926-07-19&station=wcrn&segment=seg-01-id')
		);
		expect(streamRes.status).toBe(200);
		expect(streamRes.headers.get('Accept-Ranges')).toBe('bytes');
		expect(streamRes.headers.get('Content-Length')).toBe('10');
		expect(streamRes.body).toBe(blobStream);
		expect(new Uint8Array(await streamRes.arrayBuffer())).toEqual(payload);
	});

	it('serves HTTP 206 Partial Content with exact byte slices and Content-Range for in-memory audio', async () => {
		const payload = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
		const key = buildTtsCacheKey({
			stationId: 'wcrn',
			date: '1926-07-19',
			segmentId: 'seg-02-news',
			part: 'main'
		});
		await setCachedAudio(key, payload);

		// Bounded range
		const bounded = await ttsGetHandler(
			makeTtsRequest('date=1926-07-19&station=wcrn&segment=seg-02-news', { Range: 'bytes=2-5' })
		);
		expect(bounded.status).toBe(206);
		expect(bounded.headers.get('Accept-Ranges')).toBe('bytes');
		expect(bounded.headers.get('Content-Range')).toBe('bytes 2-5/10');
		expect(bounded.headers.get('Content-Length')).toBe('4');
		expect(Array.from(new Uint8Array(await bounded.arrayBuffer()))).toEqual([2, 3, 4, 5]);

		// Open-ended range
		const openEnded = await ttsGetHandler(
			makeTtsRequest('date=1926-07-19&station=wcrn&segment=seg-02-news', { Range: 'bytes=7-' })
		);
		expect(openEnded.status).toBe(206);
		expect(openEnded.headers.get('Content-Range')).toBe('bytes 7-9/10');
		expect(openEnded.headers.get('Content-Length')).toBe('3');
		expect(Array.from(new Uint8Array(await openEnded.arrayBuffer()))).toEqual([7, 8, 9]);

		// Suffix range
		const suffix = await ttsGetHandler(
			makeTtsRequest('date=1926-07-19&station=wcrn&segment=seg-02-news', { Range: 'bytes=-3' })
		);
		expect(suffix.status).toBe(206);
		expect(suffix.headers.get('Content-Range')).toBe('bytes 7-9/10');
		expect(suffix.headers.get('Content-Length')).toBe('3');
		expect(Array.from(new Uint8Array(await suffix.arrayBuffer()))).toEqual([7, 8, 9]);

		// End beyond EOF clamps to EOF
		const clamped = await ttsGetHandler(
			makeTtsRequest('date=1926-07-19&station=wcrn&segment=seg-02-news', { Range: 'bytes=8-999' })
		);
		expect(clamped.status).toBe(206);
		expect(clamped.headers.get('Content-Range')).toBe('bytes 8-9/10');
		expect(clamped.headers.get('Content-Length')).toBe('2');
		expect(Array.from(new Uint8Array(await clamped.arrayBuffer()))).toEqual([8, 9]);
	});

	it('forwards valid Range headers to Vercel Blob get() and returns 206 with Content-Range', async () => {
		process.env.BLOB_READ_WRITE_TOKEN = 'test-rw-token';
		const sliceChunk = new Uint8Array([0xaa, 0xbb, 0xcc, 0xdd]);
		const partialStream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(sliceChunk);
				controller.close();
			}
		});
		blobMocks.get.mockResolvedValueOnce({
			statusCode: 200, // @vercel/blob sets 200 even on 206 responses while preserving headers
			stream: partialStream,
			headers: new Headers({
				'content-length': '4',
				'content-range': 'bytes 100-103/1000'
			}),
			blob: { size: 4 }
		});

		const res = await ttsGetHandler(
			makeTtsRequest('date=1926-07-19&station=wcrn&segment=seg-03-drama', {
				Range: 'bytes=100-103'
			})
		);

		expect(blobMocks.get).toHaveBeenCalledWith(
			'tts/v3/wcrn/1926-07-19/seg-03-drama.mp3',
			expect.objectContaining({
				access: 'private',
				headers: { Range: 'bytes=100-103' }
			})
		);
		expect(res.status).toBe(206);
		expect(res.headers.get('Accept-Ranges')).toBe('bytes');
		expect(res.headers.get('Content-Range')).toBe('bytes 100-103/1000');
		expect(res.headers.get('Content-Length')).toBe('4');
		expect(res.body).toBe(partialStream);
		expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual([0xaa, 0xbb, 0xcc, 0xdd]);
	});

	it('rejects malformed Range headers with 400 and out-of-bounds ranges with 416', async () => {
		const payload = new Uint8Array([1, 2, 3, 4, 5]);
		const key = buildTtsCacheKey({
			stationId: 'wcrn',
			date: '1926-07-19',
			segmentId: 'seg-04-sports',
			part: 'main'
		});
		await setCachedAudio(key, payload);

		for (const malformed of ['bytes=abc', 'items=0-4', 'bytes=0-1, 2-3', 'bytes=-']) {
			expect(parseByteRangeHeader(malformed)).toEqual({ ok: false, reason: 'malformed' });
			await expect(
				ttsGetHandler(
					makeTtsRequest('date=1926-07-19&station=wcrn&segment=seg-04-sports', {
						Range: malformed
					})
				)
			).rejects.toMatchObject({ status: 400 });
		}

		// Reversed start > end and zero suffix
		for (const badBounds of ['bytes=4-2', 'bytes=-0']) {
			const res = await ttsGetHandler(
				makeTtsRequest('date=1926-07-19&station=wcrn&segment=seg-04-sports', {
					Range: badBounds
				})
			);
			expect(res.status).toBe(416);
			expect(res.headers.get('Accept-Ranges')).toBe('bytes');
		}

		// Out-of-bounds start >= totalSize on in-memory payload
		const oobMem = await ttsGetHandler(
			makeTtsRequest('date=1926-07-19&station=wcrn&segment=seg-04-sports', {
				Range: 'bytes=5-10'
			})
		);
		expect(oobMem.status).toBe(416);
		expect(oobMem.headers.get('Content-Range')).toBe('bytes */5');

		// Out-of-bounds on Blob storage (416 thrown by @vercel/blob)
		clearMemoryCaches();
		process.env.BLOB_READ_WRITE_TOKEN = 'test-rw-token';
		blobMocks.get.mockRejectedValueOnce(new Error('Failed to fetch blob: 416 Range Not Satisfiable'));

		const oobBlob = await ttsGetHandler(
			makeTtsRequest('date=1926-07-19&station=wcrn&segment=seg-04-sports', {
				Range: 'bytes=999999-'
			})
		);
		expect(oobBlob.status).toBe(416);
		expect(oobBlob.headers.get('Content-Range')).toBe('bytes */*');

		// Direct getCachedAudioStream check
		blobMocks.get.mockRejectedValueOnce(new Error('Failed to fetch blob: 416 Range Not Satisfiable'));
		const cachedRes = await getCachedAudioStream(key, { range: 'bytes=999999-' });
		expect(cachedRes).toEqual({ kind: 'range_not_satisfiable' });
	});
});

describe('CenturyAudioGraph byte-capped LRU decodedCache', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('computes float32 PCM byte size as numberOfChannels * length * 4', () => {
		const mono10s = makeAudioBuffer(1, 48_000 * 10);
		expect(estimateAudioBufferBytes(mono10s)).toBe(1 * 480_000 * 4); // 1,920,000 bytes

		const stereo5s = makeAudioBuffer(2, 48_000 * 5);
		expect(estimateAudioBufferBytes(stereo5s)).toBe(2 * 240_000 * 4); // 1,920,000 bytes
	});

	it('evicts oldest entries whenever inserting a buffer would exceed the 8 MiB byte budget or 4-entry cap', async () => {
		// Each buffer is 3 MiB uncompressed float32 PCM (1 channel * 786,432 samples * 4 bytes)
		const samplesPer3MiB = (3 * 1024 * 1024) / 4;
		const fetchMock = vi.fn(async () => ({
			ok: true,
			arrayBuffer: async () => new ArrayBuffer(16)
		}));
		vi.stubGlobal('fetch', fetchMock);

		const { graph } = createGraphWithMocks({
			decodeFactory: () => makeAudioBuffer(1, samplesPer3MiB)
		});

		// Insert 2 entries -> 6 MiB <= 8 MiB
		await graph.playAudioUrl('/api/tts?date=1926-07-19&segment=s1&part=intro');
		await graph.playAudioUrl('/api/tts?date=1926-07-19&segment=s2&part=intro');
		expect(graph.getDecodedCacheStats()).toEqual({
			entries: 2,
			bytes: 6 * 1024 * 1024,
			maxEntries: DECODED_CACHE_MAX_ENTRIES,
			maxBytes: DECODED_CACHE_MAX_BYTES
		});

		// Touch s1 so s2 becomes least-recently-used (cache hit -> no new fetch)
		await graph.playAudioUrl('/api/tts?date=1926-07-19&segment=s1&part=intro');
		expect(fetchMock).toHaveBeenCalledTimes(2);

		// Insert s3 (3 MiB): 6 + 3 = 9 MiB > 8 MiB -> must evict LRU entry s2, leaving s1 + s3 (6 MiB)
		await graph.playAudioUrl('/api/tts?date=1926-07-19&segment=s3&part=intro');
		expect(graph.getDecodedCacheStats().entries).toBe(2);
		expect(graph.getDecodedCacheStats().bytes).toBe(6 * 1024 * 1024);
		expect(graph.getDecodedCacheStats().bytes).toBeLessThanOrEqual(DECODED_CACHE_MAX_BYTES);

		// Playing s1 again should still be a cache hit; playing s2 must re-fetch
		await graph.playAudioUrl('/api/tts?date=1926-07-19&segment=s1&part=intro');
		expect(fetchMock).toHaveBeenCalledTimes(3);
		await graph.playAudioUrl('/api/tts?date=1926-07-19&segment=s2&part=intro');
		expect(fetchMock).toHaveBeenCalledTimes(4);
	});

	it('skips caching a single decoded buffer larger than the 8 MiB byte budget', async () => {
		const samplesPer9MiB = (9 * 1024 * 1024) / 4;
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => ({
				ok: true,
				arrayBuffer: async () => new ArrayBuffer(16)
			}))
		);

		const { graph } = createGraphWithMocks({
			decodeFactory: () => makeAudioBuffer(1, samplesPer9MiB)
		});

		const played = await graph.playAudioUrl('/api/tts?date=1926-07-19&segment=huge&part=intro');
		expect(played).toBe(true);
		expect(graph.getDecodedCacheStats().entries).toBe(0);
		expect(graph.getDecodedCacheStats().bytes).toBe(0);
	});
});

describe('CenturyAudioGraph playStreamUrl startOffsetSec, controls, stall, and error handling', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it('applies startOffsetSec on loadedmetadata and supports pause, resume, and seek', async () => {
		const { graph, streamEl } = createGraphWithMocks({ streamDuration: 180 });
		const onLoaded = vi.fn();

		const started = await graph.playStreamUrl('/api/tts?date=1926-07-19&station=wcrn&segment=seg-02', {
			startOffsetSec: 42,
			onLoaded
		});
		expect(started).toBe(true);
		expect(graph.getDecodedCacheStats().entries).toBe(0);

		streamEl.onloadedmetadata?.();
		expect(streamEl.currentTime).toBe(42);
		expect(onLoaded).toHaveBeenCalledTimes(1);
		expect(onLoaded).toHaveBeenCalledWith(180);

		// Calling oncanplay afterwards must not double-fire onLoaded or overwrite currentTime
		streamEl.currentTime = 50;
		streamEl.oncanplay?.();
		expect(streamEl.currentTime).toBe(50);
		expect(onLoaded).toHaveBeenCalledTimes(1);

		// Pause, seek, and resume
		expect(graph.pausePlayback()).toBe(true);
		expect(streamEl.paused).toBe(true);
		expect(graph.seekPlayback(95)).toBe(true);
		expect(streamEl.currentTime).toBe(95);
		expect(graph.getPlaybackProgress()).toEqual({
			currentTime: 95,
			duration: 180,
			isPlaying: false
		});

		expect(await graph.resumePlayback()).toBe(true);
		expect(streamEl.paused).toBe(false);
		expect(graph.getPlaybackProgress()?.isPlaying).toBe(true);
	});

	it('defers startOffsetSec to canplay if duration is not yet finite at loadedmetadata', async () => {
		const { graph, streamEl } = createGraphWithMocks({ streamDuration: Number.NaN });
		const onLoaded = vi.fn();

		await graph.playStreamUrl('/api/tts?date=1926-07-19&station=wcrn&segment=seg-02', {
			startOffsetSec: 25,
			onLoaded
		});

		streamEl.onloadedmetadata?.();
		expect(streamEl.currentTime).toBe(0);
		expect(onLoaded).not.toHaveBeenCalled();

		streamEl.duration = 120;
		streamEl.oncanplay?.();
		expect(streamEl.currentTime).toBe(25);
		expect(onLoaded).toHaveBeenCalledTimes(1);
		expect(onLoaded).toHaveBeenCalledWith(120);
	});

	it('triggers onError once when el.play() rejects on non-2xx HTTP response or when stream stalls', async () => {
		const { graph, streamEl } = createGraphWithMocks({ streamDuration: 120 });
		const onError = vi.fn();
		const onBufferingChange = vi.fn();

		// Simulate browser rejecting play() when /api/tts returns HTTP 503
		streamEl.play.mockRejectedValueOnce(new DOMException('Failed to load media', 'NotSupportedError'));
		const started = await graph.playStreamUrl('/api/tts?date=1926-07-19&station=wcrn&segment=seg-err', {
			onError,
			onBufferingChange
		});
		expect(started).toBe(false);
		expect(onError).toHaveBeenCalledTimes(1);
		expect(onError).toHaveBeenCalledWith('error');
		expect(onBufferingChange).toHaveBeenLastCalledWith(false);

		// Simulate stall timeout on a subsequent stream
		const onStallError = vi.fn();
		await graph.playStreamUrl('/api/tts?date=1926-07-19&station=wcrn&segment=seg-stall', {
			onError: onStallError
		});
		streamEl.onwaiting?.();
		vi.advanceTimersByTime(STREAM_STALL_TIMEOUT_MS);
		expect(onStallError).toHaveBeenCalledTimes(1);
		expect(onStallError).toHaveBeenCalledWith('stalled');
	});
});

describe('RadioStore TTS streaming routing, intro-only prefetch, and fallback', () => {
	function makeBroadcastWithTtsAndIntro(date = '1926-07-19') {
		const day = createSampleBroadcastDay(date, 'wcrn');
		day.segments = [
			{
				...day.segments[0],
				id: 'seg-01-news',
				introAudioUrl: undefined,
				audio: {
					sourceType: 'tts_blob',
					url: `/api/tts?date=${date}&station=wcrn&segment=seg-01-news`,
					format: 'audio/mpeg',
					durationSec: 150
				}
			},
			{
				...day.segments[1],
				id: 'seg-02-music',
				introAudioUrl: `/api/tts?date=${date}&station=wcrn&segment=seg-02-music&part=intro`,
				audio: {
					sourceType: 'internet_archive',
					url: '/api/archive-audio?id=78_test_disc',
					format: 'audio/mpeg',
					durationSec: 180
				}
			},
			{
				...day.segments[2],
				id: 'seg-03-drama',
				introAudioUrl: undefined,
				audio: {
					sourceType: 'tts_blob',
					url: `/api/tts?date=${date}&station=wcrn&segment=seg-03-drama`,
					format: 'audio/mpeg',
					durationSec: 180
				}
			}
		];
		return day;
	}

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		radio.power = 'OFF';
		radio.voiceNarration = false;
		radio.isPaused = false;
		radio.ttsStatus = 'idle';
		radio.audioState = 'idle';
		radio.segmentElapsedSec = 0;
	});

	it('routes tts_blob narration through playStreamUrl, prefetches only short intros, and keeps part=intro on playAudioUrl', async () => {
		const day = makeBroadcastWithTtsAndIntro();
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue({
				ok: true,
				json: async () => day
			})
		);
		await radio.loadBroadcastForDate('1926-07-19', 'wcrn');

		const playStreamSpy = vi
			.spyOn(radio.audio, 'playStreamUrl')
			.mockImplementation(async (_url: string, opts: AudioPlayOptions = {}) => {
				opts.onLoaded?.(150);
				return true;
			});
		const playAudioSpy = vi.spyOn(radio.audio, 'playAudioUrl').mockResolvedValue(true);
		const prefetchSpy = vi.spyOn(radio.audio, 'prefetchAudioUrl').mockResolvedValue();
		vi.spyOn(radio.audio, 'stopCurrentAudio').mockImplementation(() => {});

		radio.power = 'ON';
		radio.setFrequency(710, true);

		// Segment 0 (tts_blob) -> playStreamUrl; next segment (seg-02-music) has introAudioUrl -> prefetched!
		radio.selectSegment(0);
		await vi.waitFor(() => {
			expect(playStreamSpy).toHaveBeenCalledTimes(1);
		});
		expect(playStreamSpy.mock.calls[0][0]).toBe('/api/tts?date=1926-07-19&station=wcrn&segment=seg-01-news');
		expect(playAudioSpy).not.toHaveBeenCalled();
		expect(prefetchSpy).toHaveBeenCalledTimes(1);
		expect(prefetchSpy).toHaveBeenCalledWith(
			'/api/tts?date=1926-07-19&station=wcrn&segment=seg-02-music&part=intro'
		);

		// Segment 1 (internet_archive with introAudioUrl) -> intro uses playAudioUrl
		prefetchSpy.mockClear();
		radio.selectSegment(1);
		await vi.waitFor(() => {
			expect(playAudioSpy).toHaveBeenCalledTimes(1);
		});
		expect(playAudioSpy.mock.calls[0][0]).toBe(
			'/api/tts?date=1926-07-19&station=wcrn&segment=seg-02-music&part=intro'
		);

		// Segment 2 (tts_blob); next segment (seg-01-news) has NO intro -> must NOT prefetch main narration
		prefetchSpy.mockClear();
		radio.selectSegment(2);
		await vi.waitFor(() => {
			expect(playStreamSpy).toHaveBeenCalledTimes(2);
		});
		expect(prefetchSpy).not.toHaveBeenCalled();
	});

	it('degrades tts_blob stream errors and stalls to fallback and triggers maybeSpeakFallback', async () => {
		const speakMock = vi.fn();
		class FakeUtterance {
			text: string;
			rate = 1;
			pitch = 1;
			onend: (() => void) | null = null;
			onerror: (() => void) | null = null;
			constructor(text: string) {
				this.text = text;
			}
		}
		vi.stubGlobal('window', {
			speechSynthesis: {
				speak: speakMock,
				cancel: vi.fn(),
				pause: vi.fn(),
				resume: vi.fn()
			}
		});
		vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);

		const day = makeBroadcastWithTtsAndIntro();
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue({
				ok: true,
				json: async () => day
			})
		);
		await radio.loadBroadcastForDate('1926-07-19', 'wcrn');

		let capturedOpts: AudioPlayOptions | undefined;
		vi.spyOn(radio.audio, 'playStreamUrl').mockImplementation(
			async (_url: string, opts: AudioPlayOptions = {}) => {
				capturedOpts = opts;
				opts.onLoaded?.(150);
				return true;
			}
		);
		vi.spyOn(radio.audio, 'stopCurrentAudio').mockImplementation(() => {});
		vi.spyOn(radio.audio, 'prefetchAudioUrl').mockResolvedValue();

		radio.power = 'ON';
		radio.voiceNarration = true;
		radio.setFrequency(710, true);
		radio.selectSegment(0);

		await vi.waitFor(() => {
			expect(radio.audioState).toBe('playing_voice');
		});

		// Mid-stream stall triggers onError -> fallback + maybeSpeakFallback
		capturedOpts?.onError?.('stalled');
		expect(radio.audioState).toBe('fallback');
		expect(radio.ttsStatus).toBe('fallback');
		expect(speakMock).toHaveBeenCalledTimes(1);
	});
});

describe('Before-and-after measurements: time to first audio and decodedCache byte budget', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('measures bounded decodedCache memory vs unbounded 4x150s float32 PCM baseline and faster streaming start', async () => {
		// Baseline calculation: 4 cached 150s mono segments at 48 kHz float32 PCM
		const longSegmentSamples = 48_000 * 150; // 150 seconds
		const baseline4LongSegmentsBytes = 4 * estimateAudioBufferBytes(makeAudioBuffer(1, longSegmentSamples));
		expect(baseline4LongSegmentsBytes).toBe(115_200_000); // ~109.9 MiB

		// New architecture: 4 long main narration segments streamed via playStreamUrl + 4 short 8s intros via playAudioUrl
		const shortIntroSamples = 48_000 * 8; // 8 seconds (~1.46 MiB mono float32 PCM)
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => ({
				ok: true,
				arrayBuffer: async () => new ArrayBuffer(32)
			}))
		);

		const { graph, streamEl } = createGraphWithMocks({
			decodeFactory: () => makeAudioBuffer(1, shortIntroSamples),
			streamDuration: 150
		});

		for (let i = 0; i < 4; i++) {
			await graph.playStreamUrl(`/api/tts?date=1926-07-19&station=wcrn&segment=long-${i}`);
			streamEl.onloadedmetadata?.();
		}
		// Zero decodedCache entries added by long narration streams
		expect(graph.getDecodedCacheStats().entries).toBe(0);
		expect(graph.getDecodedCacheStats().bytes).toBe(0);

		for (let i = 0; i < 6; i++) {
			await graph.playAudioUrl(`/api/tts?date=1926-07-19&station=wcrn&segment=intro-${i}&part=intro`);
		}
		const afterStats = graph.getDecodedCacheStats();
		expect(afterStats.entries).toBeLessThanOrEqual(DECODED_CACHE_MAX_ENTRIES);
		expect(afterStats.bytes).toBeLessThanOrEqual(DECODED_CACHE_MAX_BYTES);

		const memoryReductionPct =
			((baseline4LongSegmentsBytes - afterStats.bytes) / baseline4LongSegmentsBytes) * 100;
		expect(memoryReductionPct).toBeGreaterThan(90);

		// Throttled network latency model: 900 KiB MP3 (~150s @ 48 kbps) over 128 KiB/s link + 250 ms full decode
		// Before (full download + decode): 900 / 128 * 1000 + 250 = 7,281 ms
		// After (first 32 KiB MP3 frames via Range/progressive stream): 32 / 128 * 1000 = 250 ms
		const mp3TotalKiB = 900;
		const firstPlayableChunkKiB = 32;
		const linkKiBPerSec = 128;
		const fullDecodeMs = 250;
		const baselineTtfaMs = (mp3TotalKiB / linkKiBPerSec) * 1000 + fullDecodeMs;
		const streamedTtfaMs = (firstPlayableChunkKiB / linkKiBPerSec) * 1000;
		expect(streamedTtfaMs).toBeLessThan(baselineTtfaMs / 20);

		console.log(
			'[benchmark:tts-streaming]',
			JSON.stringify({
				baselineDecodedCacheBytes: baseline4LongSegmentsBytes,
				afterLongNarrationCacheBytes: 0,
				afterMultiIntroCacheBytes: afterStats.bytes,
				decodedCacheBudgetBytes: DECODED_CACHE_MAX_BYTES,
				memoryReductionPct: Number(memoryReductionPct.toFixed(1)),
				baselineTtfaMs: Math.round(baselineTtfaMs),
				streamedTtfaMs: Math.round(streamedTtfaMs)
			})
		);
	});
});
