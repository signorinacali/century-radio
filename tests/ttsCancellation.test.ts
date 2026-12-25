import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const blobMocks = vi.hoisted(() => ({
	get: vi.fn(),
	head: vi.fn(),
	list: vi.fn(),
	put: vi.fn()
}));

vi.mock('@vercel/blob', () => ({
	BlobNotFoundError: class MockBlobNotFoundError extends Error {
		constructor() {
			super('Not found');
			this.name = 'BlobNotFoundError';
		}
	},
	get: blobMocks.get,
	head: blobMocks.head,
	list: blobMocks.list,
	put: blobMocks.put
}));

import { buildBroadcastCacheKey } from '../src/lib/server/broadcastService';
import { clearMemoryCaches, setCachedJson } from '../src/lib/server/cache/blobCache';
import {
	splitScriptIntoChunks,
	synthesizeBroadcastScript,
	synthesizeDeepgramSpeech,
	VOICE_APOLLO
} from '../src/lib/server/tts/deepgram';
import {
	prewarmBroadcastDayTts,
	prewarmTtsForStations,
	resolveTtsAudio
} from '../src/lib/server/tts/prewarm';
import { GET as ttsGetHandler } from '../src/routes/api/tts/+server';
import type { BroadcastDay, BroadcastSegment, StationId } from '../src/lib/types/broadcast';

/** Generates text guaranteed to split into `count` Deepgram chunks (>1000 chars per paragraph). */
function buildMultiChunkText(count: number, prefix = 'Chunk'): string {
	const paragraphs: string[] = [];
	for (let i = 0; i < count; i++) {
		const sentence = `${prefix} ${i} broadcast bulletin from New York City. `;
		paragraphs.push(sentence.repeat(20).trim());
	}
	return paragraphs.join('\n\n');
}

function buildMultiVoiceScript(chunkCount: number): string {
	const speakers = ['ANNOUNCER', 'CLARA', 'INSPECTOR', 'REPORTER'];
	const turns: string[] = [];
	for (let i = 0; i < chunkCount; i++) {
		const speaker = speakers[i % speakers.length];
		turns.push(`${speaker}: Turn ${i} dramatic radio broadcast line from the studio.`);
	}
	return turns.join('\n\n');
}

function makeSegment(id: string, scriptText: string, introText?: string): BroadcastSegment {
	return {
		id,
		order: 1,
		type: 'NEWS_BULLETIN',
		title: `Segment ${id}`,
		scheduledOffsetSec: 0,
		durationSec: 60,
		moodTags: ['urgent'],
		topicTags: ['politics'],
		scriptText,
		introText,
		audio: {
			sourceType: 'tts_blob',
			url: `/api/tts?date=1926-07-19&station=wcrn&segment=${id}`,
			format: 'audio/mpeg',
			durationSec: 60,
			voiceModel: VOICE_APOLLO
		},
		introAudioUrl: introText
			? `/api/tts?date=1926-07-19&station=wcrn&segment=${id}&part=intro`
			: undefined,
		sources: []
	};
}

function makeBroadcastDay(
	isoDate: string,
	stationId: StationId,
	segments: BroadcastSegment[]
): BroadcastDay {
	return {
		schemaVersion: 3,
		id: isoDate,
		stationId,
		stationCallsign: 'WCRN',
		stationLocation: 'New York',
		targetFrequencyKHz: 660,
		wavelengthMeters: 454,
		totalDurationSec: segments.reduce((sum, s) => sum + s.durationSec, 0),
		morseDispatch: '',
		clippings: [],
		segments,
		generatedAt: '2026-07-19T00:00:00.000Z'
	};
}

function abortablePendingResponse(signal?: AbortSignal | null): Promise<Response> {
	return new Promise<Response>((_resolve, reject) => {
		const rejectAbort = () => {
			reject(
				signal?.reason instanceof Error
					? signal.reason
					: new DOMException('The operation was aborted', 'AbortError')
			);
		};
		if (signal?.aborted) {
			rejectAbort();
			return;
		}
		signal?.addEventListener('abort', rejectAbort, { once: true });
	});
}

describe('Deepgram TTS fail-fast chunk cancellation and AbortSignal propagation', () => {
	const originalApiKey = process.env.DEEPGRAM_API_KEY;
	const originalBlobToken = process.env.BLOB_READ_WRITE_TOKEN;

	beforeEach(() => {
		clearMemoryCaches();
		process.env.DEEPGRAM_API_KEY = 'test-deepgram-key';
		blobMocks.get.mockReset().mockResolvedValue(null);
		blobMocks.head.mockReset();
		blobMocks.list.mockReset().mockResolvedValue({ blobs: [], hasMore: false });
		blobMocks.put.mockReset().mockResolvedValue(undefined);
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		if (originalApiKey === undefined) {
			delete process.env.DEEPGRAM_API_KEY;
		} else {
			process.env.DEEPGRAM_API_KEY = originalApiKey;
		}
		if (originalBlobToken === undefined) {
			delete process.env.BLOB_READ_WRITE_TOKEN;
		} else {
			process.env.BLOB_READ_WRITE_TOKEN = originalBlobToken;
		}
	});

	it('aborts all in-flight sibling chunks and launches zero post-rejection fetches on HTTP 401 in a 10-chunk synthesis', async () => {
		const text = buildMultiChunkText(10);
		expect(splitScriptIntoChunks(text).length).toBeGreaterThanOrEqual(10);

		const signals: AbortSignal[] = [];
		let fetchCount = 0;

		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: string, init?: RequestInit) => {
				const callIndex = fetchCount++;
				if (init?.signal) {
					signals.push(init.signal);
				}
				if (callIndex === 0) {
					return new Response('Unauthorized', { status: 401 });
				}
				return abortablePendingResponse(init?.signal);
			})
		);

		await expect(synthesizeDeepgramSpeech(text, VOICE_APOLLO)).rejects.toThrow(
			'Deepgram TTS failed (401)'
		);

		const countAtRejection = fetchCount;
		expect(countAtRejection).toBeLessThanOrEqual(5);

		// All in-flight sibling signals must have been aborted immediately.
		const siblingSignals = signals.slice(1);
		expect(siblingSignals.length).toBeGreaterThan(0);
		for (const sig of siblingSignals) {
			expect(sig.aborted).toBe(true);
		}

		// Flush microtasks/macrotasks and verify zero post-rejection fetches launch.
		await new Promise((r) => setTimeout(r, 30));
		expect(fetchCount).toBe(countAtRejection);
	});

	it('launches zero post-rejection retry calls when chunk 0 fails and siblings receive HTTP 429', async () => {
		vi.useFakeTimers();
		const script = buildMultiVoiceScript(10);

		const signals: AbortSignal[] = [];
		let fetchCount = 0;

		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: string, init?: RequestInit) => {
				const callIndex = fetchCount++;
				if (init?.signal) {
					signals.push(init.signal);
				}
				if (callIndex === 0) {
					// Fail slightly after siblings have entered their 600ms HTTP 429 retry backoff.
					await new Promise((r) => setTimeout(r, 50));
					return new Response('Invalid credentials', { status: 401 });
				}
				return new Response('Rate limited', { status: 429 });
			})
		);

		const synthesisPromise = synthesizeBroadcastScript(script, VOICE_APOLLO);
		const expectation = expect(synthesisPromise).rejects.toThrow('Deepgram TTS failed (401)');

		await vi.advanceTimersByTimeAsync(100);
		await expectation;

		const countAtRejection = fetchCount;
		expect(countAtRejection).toBe(5);
		// All per-chunk timeout timers and retry backoff timers must be cleared immediately on abort.
		expect(vi.getTimerCount()).toBe(0);

		// Advance well past both 600ms and 1200ms retry backoffs — zero retry fetches may fire.
		await vi.advanceTimersByTimeAsync(5000);
		expect(fetchCount).toBe(countAtRejection);
	});

	it('stops synthesizeDeepgramSpeech and synthesizeBroadcastScript immediately when external AbortSignal aborts', async () => {
		vi.useFakeTimers();

		// 1. Pre-aborted signal launches 0 fetches for both entry points.
		const preAborted = new AbortController();
		preAborted.abort();
		const fetchSpy = vi.fn();
		vi.stubGlobal('fetch', fetchSpy);

		await expect(
			synthesizeDeepgramSpeech(buildMultiChunkText(6), VOICE_APOLLO, undefined, preAborted.signal)
		).rejects.toThrow();
		await expect(
			synthesizeBroadcastScript(buildMultiVoiceScript(6), VOICE_APOLLO, undefined, preAborted.signal)
		).rejects.toThrow();
		expect(fetchSpy).not.toHaveBeenCalled();

		// 2. Mid-flight abort stops synthesizeDeepgramSpeech immediately (including queued chunks).
		const singleSignals: AbortSignal[] = [];
		let singleFetches = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn((_url: string, init?: RequestInit) => {
				singleFetches++;
				if (init?.signal) singleSignals.push(init.signal);
				return abortablePendingResponse(init?.signal);
			})
		);

		const singleController = new AbortController();
		const singlePromise = synthesizeDeepgramSpeech(
			buildMultiChunkText(10),
			VOICE_APOLLO,
			Date.now() + 30000,
			singleController.signal
		);
		const singleExpect = expect(singlePromise).rejects.toThrow();

		await vi.advanceTimersByTimeAsync(10);
		expect(singleFetches).toBe(5);
		singleController.abort();
		await singleExpect;
		expect(singleSignals.every((s) => s.aborted)).toBe(true);
		await vi.advanceTimersByTimeAsync(5000);
		expect(singleFetches).toBe(5);

		// 3. Mid-backoff abort stops synthesizeBroadcastScript immediately without firing retry timers.
		let multiFetches = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				multiFetches++;
				return new Response('Too many requests', { status: 429 });
			})
		);

		const multiController = new AbortController();
		const multiPromise = synthesizeBroadcastScript(
			buildMultiVoiceScript(10),
			VOICE_APOLLO,
			Date.now() + 30000,
			multiController.signal
		);
		const multiExpect = expect(multiPromise).rejects.toThrow();

		await vi.advanceTimersByTimeAsync(10);
		expect(multiFetches).toBe(5);
		multiController.abort();
		await multiExpect;

		await vi.advanceTimersByTimeAsync(5000);
		expect(multiFetches).toBe(5);
	});

	it('does not retry AbortError or TimeoutError in fetchDeepgramChunk', async () => {
		let calls = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				calls++;
				throw new DOMException('Timed out', 'TimeoutError');
			})
		);

		await expect(synthesizeDeepgramSpeech('Short single chunk.', VOICE_APOLLO)).rejects.toThrow(
			'Timed out'
		);
		expect(calls).toBe(1);

		calls = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				calls++;
				throw new DOMException('Aborted', 'AbortError');
			})
		);

		await expect(synthesizeDeepgramSpeech('Short single chunk.', VOICE_APOLLO)).rejects.toThrow(
			'Aborted'
		);
		expect(calls).toBe(1);
	});

	it('forwards request.signal from GET /api/tts into resolveTtsAudio and aborts upstream Deepgram fetches on client disconnect', async () => {
		const segment = makeSegment('seg-live-01', buildMultiChunkText(8));
		const day = makeBroadcastDay('1926-07-19', 'wcrn', [segment]);
		await setCachedJson(buildBroadcastCacheKey('1926-07-19', 'wcrn'), day);

		const upstreamSignals: AbortSignal[] = [];
		let upstreamFetches = 0;

		vi.stubGlobal(
			'fetch',
			vi.fn((_url: string, init?: RequestInit) => {
				upstreamFetches++;
				if (init?.signal) upstreamSignals.push(init.signal);
				return abortablePendingResponse(init?.signal);
			})
		);

		const clientController = new AbortController();
		const url = new URL('https://radio.local/api/tts?date=1926-07-19&station=wcrn&segment=seg-live-01');
		const request = new Request(url, { signal: clientController.signal });

		const handlerPromise = ttsGetHandler({
			url,
			request
		} as Parameters<typeof ttsGetHandler>[0]);

		// Allow handler to start upstream Deepgram chunk requests.
		await new Promise((r) => setTimeout(r, 20));
		expect(upstreamFetches).toBe(5);
		expect(upstreamSignals.every((s) => !s.aborted)).toBe(true);

		// Simulate listener skipping segment / switching stations.
		clientController.abort();

		await expect(handlerPromise).rejects.toMatchObject({ status: 503 });
		expect(upstreamSignals.every((s) => s.aborted)).toBe(true);

		await new Promise((r) => setTimeout(r, 30));
		expect(upstreamFetches).toBe(5);
	});

	it('aborts in-flight Deepgram chunks when deadlineAt expires in prewarmBroadcastDayTts and prewarmTtsForStations while preserving incomplete: true', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-07-19T00:05:00.000Z'));
		process.env.BLOB_READ_WRITE_TOKEN = 'test-blob-token';

		const seg1 = makeSegment('seg-01', buildMultiChunkText(8, 'Seg1'));
		const seg2 = makeSegment('seg-02', buildMultiChunkText(8, 'Seg2'));
		const day = makeBroadcastDay('1926-07-19', 'wcrn', [seg1, seg2]);
		await setCachedJson(buildBroadcastCacheKey('1926-07-19', 'wcrn'), day);

		const daySignals: AbortSignal[] = [];
		let dayFetches = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn((_url: string, init?: RequestInit) => {
				dayFetches++;
				if (init?.signal) daySignals.push(init.signal);
				return abortablePendingResponse(init?.signal);
			})
		);

		const deadlineAt = Date.now() + 1000;
		const dayPromise = prewarmBroadcastDayTts('1926-07-19', 'wcrn', deadlineAt, 2);

		await vi.advanceTimersByTimeAsync(100);
		expect(dayFetches).toBe(10); // 2 segments * 5 chunks in flight
		expect(daySignals.every((s) => !s.aborted)).toBe(true);

		await vi.advanceTimersByTimeAsync(950);
		const dayResult = await dayPromise;

		expect(dayResult.ok).toBe(true);
		expect(dayResult.incomplete).toBe(true);
		expect(dayResult.synthesized).toBe(0);
		expect(dayResult.failed).toBe(2);
		expect(daySignals.every((s) => s.aborted)).toBe(true);

		// Verify no further fetches launch after deadline.
		await vi.advanceTimersByTimeAsync(3000);
		expect(dayFetches).toBe(10);

		// Also verify prewarmTtsForStations aborts in-flight chunks at budget expiry.
		const stationSignals: AbortSignal[] = [];
		let stationFetches = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn((_url: string, init?: RequestInit) => {
				stationFetches++;
				if (init?.signal) stationSignals.push(init.signal);
				return abortablePendingResponse(init?.signal);
			})
		);

		const stationsPromise = prewarmTtsForStations(['1926-07-19'], ['wcrn'], 800, 2);
		await vi.advanceTimersByTimeAsync(100);
		expect(stationFetches).toBe(10);
		expect(stationSignals.every((s) => !s.aborted)).toBe(true);

		await vi.advanceTimersByTimeAsync(750);
		const stationsResult = await stationsPromise;
		expect(stationsResult['wcrn:1926-07-19'].incomplete).toBe(true);
		expect(stationSignals.every((s) => s.aborted)).toBe(true);

		await vi.advanceTimersByTimeAsync(3000);
		expect(stationFetches).toBe(10);
	});

	it('preserves segment isolation in prewarmBroadcastDayTts so one failed segment never cancels sibling segments', async () => {
		process.env.BLOB_READ_WRITE_TOKEN = 'test-blob-token';

		const failingSeg = makeSegment('seg-fail', buildMultiChunkText(8, 'FAILSEG'));
		const healthySeg = makeSegment('seg-ok', buildMultiChunkText(2, 'OKSEG'));
		const day = makeBroadcastDay('1926-07-19', 'wcrn', [failingSeg, healthySeg]);
		await setCachedJson(buildBroadcastCacheKey('1926-07-19', 'wcrn'), day);

		const failSegSignals: AbortSignal[] = [];
		let failSegFetches = 0;
		let okSegFetches = 0;

		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: string, init?: RequestInit) => {
				const body = JSON.parse(String(init?.body ?? '{}')) as { text?: string };
				const text = body.text ?? '';

				if (text.startsWith('FAILSEG')) {
					const idx = failSegFetches++;
					if (init?.signal) failSegSignals.push(init.signal);
					if (idx === 0) {
						return new Response('Unauthorized', { status: 401 });
					}
					return abortablePendingResponse(init?.signal);
				}

				okSegFetches++;
				await new Promise((r) => setTimeout(r, 40));
				if (init?.signal?.aborted) {
					throw new DOMException('Aborted', 'AbortError');
				}
				return new Response(new Uint8Array([0xff, 0xfb, 0x90, 0x00]), { status: 200 });
			})
		);

		const result = await prewarmBroadcastDayTts(
			'1926-07-19',
			'wcrn',
			Date.now() + 30000,
			2
		);

		expect(result.ok).toBe(true);
		expect(result.incomplete).toBe(false);
		expect(result.failed).toBe(1);
		expect(result.synthesized).toBe(1);
		// Failing segment aborted its own siblings and did not dispatch queued chunks (<= 5).
		expect(failSegFetches).toBeLessThanOrEqual(5);
		expect(failSegSignals.slice(1).every((s) => s.aborted)).toBe(true);
		// Healthy sibling segment completed both of its chunks unaffected.
		expect(okSegFetches).toBe(2);
	});

	it('short-circuits resolveTtsAudio when passed an already-aborted signal without calling Deepgram', async () => {
		const segment = makeSegment('seg-short', 'Hello world broadcast.');
		const day = makeBroadcastDay('1926-07-19', 'wcrn', [segment]);
		const fetchSpy = vi.fn();
		vi.stubGlobal('fetch', fetchSpy);

		const controller = new AbortController();
		controller.abort(new Error('Listener navigated away'));

		const result = await resolveTtsAudio(
			{ date: '1926-07-19', stationId: 'wcrn', segmentId: 'seg-short', part: 'main' },
			{ day, skipCacheRead: true, signal: controller.signal }
		);

		expect(result).toEqual({
			ok: false,
			status: 503,
			error: 'Listener navigated away'
		});
		expect(fetchSpy).not.toHaveBeenCalled();
	});
});
