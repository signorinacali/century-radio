import { afterEach, describe, expect, it, vi } from 'vitest';

const { mockEnv, mocked } = vi.hoisted(() => ({
	mockEnv: {} as Record<string, string | undefined>,
	mocked: {
		getCachedAudio: null as null | ReturnType<typeof vi.fn>,
		getCachedAudioStream: null as null | ReturnType<typeof vi.fn>,
		getCachedJson: null as null | ReturnType<typeof vi.fn>,
		listCachedAudioKeys: null as null | ReturnType<typeof vi.fn>,
		setCachedAudio: null as null | ReturnType<typeof vi.fn>,
		getOrCreateBroadcastDay: null as null | ReturnType<typeof vi.fn>,
		synthesizeDeepgramSpeech: null as null | ReturnType<typeof vi.fn>,
		synthesizeBroadcastScript: null as null | ReturnType<typeof vi.fn>,
		real: {} as Record<string, (...args: unknown[]) => unknown>
	}
}));

vi.mock('$env/dynamic/private', () => ({
	env: mockEnv
}));

vi.mock('../src/lib/server/cache/blobCache', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../src/lib/server/cache/blobCache')>();
	mocked.real.getCachedAudio = actual.getCachedAudio as (...args: unknown[]) => unknown;
	mocked.real.getCachedAudioStream = actual.getCachedAudioStream as (...args: unknown[]) => unknown;
	mocked.real.getCachedJson = actual.getCachedJson as (...args: unknown[]) => unknown;
	mocked.real.listCachedAudioKeys = actual.listCachedAudioKeys as (...args: unknown[]) => unknown;
	mocked.real.setCachedAudio = actual.setCachedAudio as (...args: unknown[]) => unknown;
	mocked.getCachedAudio = vi.fn(actual.getCachedAudio);
	mocked.getCachedAudioStream = vi.fn(actual.getCachedAudioStream);
	mocked.getCachedJson = vi.fn(actual.getCachedJson);
	mocked.listCachedAudioKeys = vi.fn(actual.listCachedAudioKeys);
	mocked.setCachedAudio = vi.fn(actual.setCachedAudio);
	return {
		...actual,
		getCachedAudio: mocked.getCachedAudio,
		getCachedAudioStream: mocked.getCachedAudioStream,
		getCachedJson: mocked.getCachedJson,
		listCachedAudioKeys: mocked.listCachedAudioKeys,
		setCachedAudio: mocked.setCachedAudio
	};
});

vi.mock('../src/lib/server/broadcastService', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../src/lib/server/broadcastService')>();
	mocked.real.getOrCreateBroadcastDay = actual.getOrCreateBroadcastDay as (...args: unknown[]) => unknown;
	mocked.getOrCreateBroadcastDay = vi.fn(actual.getOrCreateBroadcastDay);
	return {
		...actual,
		getOrCreateBroadcastDay: mocked.getOrCreateBroadcastDay
	};
});

vi.mock('../src/lib/server/tts/deepgram', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../src/lib/server/tts/deepgram')>();
	mocked.real.synthesizeDeepgramSpeech = actual.synthesizeDeepgramSpeech as (...args: unknown[]) => unknown;
	mocked.real.synthesizeBroadcastScript = actual.synthesizeBroadcastScript as (...args: unknown[]) => unknown;
	mocked.synthesizeDeepgramSpeech = vi.fn(actual.synthesizeDeepgramSpeech);
	mocked.synthesizeBroadcastScript = vi.fn(actual.synthesizeBroadcastScript);
	return {
		...actual,
		synthesizeDeepgramSpeech: mocked.synthesizeDeepgramSpeech,
		synthesizeBroadcastScript: mocked.synthesizeBroadcastScript
	};
});

import { buildBroadcastCacheKey } from '../src/lib/server/broadcastService';
import { buildDeterministicBroadcast } from '../src/lib/server/llm/scriptGenerator';
import {
	buildTtsCacheKey,
	buildTtsCachePrefix,
	listTtsRequestsForDay,
	prewarmBroadcastDayTts,
	prewarmTtsForStations,
	resolveTtsAudio
} from '../src/lib/server/tts/prewarm';
import { GET as dailyCronGet } from '../src/routes/api/cron/daily/+server';
import type { BroadcastDay, StationId } from '../src/lib/types/broadcast';

function resetSpiesToReal(): void {
	mocked.getCachedAudio!.mockReset().mockImplementation(mocked.real.getCachedAudio);
	mocked.getCachedAudioStream!.mockReset().mockImplementation(mocked.real.getCachedAudioStream);
	mocked.getCachedJson!.mockReset().mockImplementation(mocked.real.getCachedJson);
	mocked.listCachedAudioKeys!.mockReset().mockImplementation(mocked.real.listCachedAudioKeys);
	mocked.setCachedAudio!.mockReset().mockImplementation(mocked.real.setCachedAudio);
	mocked.getOrCreateBroadcastDay!.mockReset().mockImplementation(mocked.real.getOrCreateBroadcastDay);
	mocked.synthesizeDeepgramSpeech!.mockReset().mockImplementation(mocked.real.synthesizeDeepgramSpeech);
	mocked.synthesizeBroadcastScript!.mockReset().mockImplementation(mocked.real.synthesizeBroadcastScript);
}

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
	afterEach(() => {
		// Restore in case a test mutated the environment or timers
		vi.useRealTimers();
		resetSpiesToReal();
		process.env.BLOB_READ_WRITE_TOKEN = '';
		delete process.env.CRON_SECRET;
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

	it('uses listCachedAudioKeys once on a fully cached day with 0 getCachedAudio and 0 getOrCreateBroadcastDay calls', async () => {
		process.env.BLOB_READ_WRITE_TOKEN = 'test-blob-token';
		const day = buildDeterministicBroadcast('1926-07-19', sampleFacts, 'wcrn');
		const requests = listTtsRequestsForDay(day);
		const allCachedKeys = new Set(requests.map((r) => buildTtsCacheKey(r)));

		mocked.getCachedJson!.mockResolvedValue(day);
		mocked.listCachedAudioKeys!.mockResolvedValue(allCachedKeys);

		const result = await prewarmBroadcastDayTts('1926-07-19', 'wcrn');

		expect(result.ok).toBe(true);
		expect(result.incomplete).toBe(false);
		expect(result.cached).toBe(requests.length);
		expect(result.synthesized).toBe(0);
		expect(result.failed).toBe(0);
		expect(mocked.listCachedAudioKeys).toHaveBeenCalledTimes(1);
		expect(mocked.listCachedAudioKeys).toHaveBeenCalledWith(buildTtsCachePrefix('wcrn', '1926-07-19'));
		expect(mocked.getCachedAudio).toHaveBeenCalledTimes(0);
		expect(mocked.getOrCreateBroadcastDay).toHaveBeenCalledTimes(0);
		expect(mocked.synthesizeDeepgramSpeech).toHaveBeenCalledTimes(0);
		expect(mocked.synthesizeBroadcastScript).toHaveBeenCalledTimes(0);
	});

	it('skips duplicate getCachedAudio/getOrCreateBroadcastDay calls and forwards deadlineAt to Deepgram on uncached items', async () => {
		process.env.BLOB_READ_WRITE_TOKEN = 'test-blob-token';
		const day = buildDeterministicBroadcast('1926-07-19', sampleFacts, 'wcrn');
		const requests = listTtsRequestsForDay(day);
		const deadlineAt = Date.now() + 30000;

		mocked.getCachedJson!.mockResolvedValue(day);
		mocked.listCachedAudioKeys!.mockResolvedValue(new Set<string>());
		mocked.setCachedAudio!.mockResolvedValue(undefined);
		mocked.synthesizeDeepgramSpeech!.mockResolvedValue(new Uint8Array([1, 2, 3]));
		mocked.synthesizeBroadcastScript!.mockResolvedValue(new Uint8Array([4, 5, 6]));

		const result = await prewarmBroadcastDayTts('1926-07-19', 'wcrn', deadlineAt);

		expect(result.ok).toBe(true);
		expect(result.incomplete).toBe(false);
		expect(result.synthesized).toBe(requests.length);
		expect(result.cached).toBe(0);
		expect(result.failed).toBe(0);
		expect(mocked.getCachedAudio).toHaveBeenCalledTimes(0);
		expect(mocked.getOrCreateBroadcastDay).toHaveBeenCalledTimes(0);

		const introCount = requests.filter((r) => r.part === 'intro').length;
		const mainCount = requests.filter((r) => r.part === 'main').length;
		expect(mocked.synthesizeDeepgramSpeech).toHaveBeenCalledTimes(introCount);
		expect(mocked.synthesizeBroadcastScript).toHaveBeenCalledTimes(mainCount);

		for (const call of mocked.synthesizeDeepgramSpeech!.mock.calls) {
			expect(call[2]).toBe(deadlineAt);
		}
		for (const call of mocked.synthesizeBroadcastScript!.mock.calls) {
			expect(call[2]).toBe(deadlineAt);
		}
	});

	it('propagates deadlineAt and aborts cleanly with incomplete: true when deadline expires', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-07-19T00:05:00.000Z'));
		process.env.BLOB_READ_WRITE_TOKEN = 'test-blob-token';

		const day = buildDeterministicBroadcast('1926-07-19', sampleFacts, 'wcrn');
		const requests = listTtsRequestsForDay(day);
		const deadlineAt = Date.now() + 1200;

		mocked.getCachedJson!.mockResolvedValue(day);
		mocked.listCachedAudioKeys!.mockResolvedValue(new Set<string>());
		mocked.setCachedAudio!.mockResolvedValue(undefined);

		const fakeSynth = (_text: string, _voice: string, receivedDeadline?: number) =>
			new Promise<Uint8Array>((resolve, reject) => {
				const remaining = (receivedDeadline ?? Date.now() + 50000) - Date.now();
				if (remaining <= 0) {
					reject(new Error('TTS synthesis deadline exceeded before chunk request'));
					return;
				}
				const duration = 500;
				if (duration > remaining) {
					setTimeout(() => reject(new Error('TTS synthesis deadline exceeded')), remaining);
				} else {
					setTimeout(() => resolve(new Uint8Array([7, 8, 9])), duration);
				}
			});

		mocked.synthesizeDeepgramSpeech!.mockImplementation(fakeSynth);
		mocked.synthesizeBroadcastScript!.mockImplementation(fakeSynth);

		const promise = prewarmBroadcastDayTts('1926-07-19', 'wcrn', deadlineAt, 2);
		await vi.advanceTimersByTimeAsync(2000);
		const result = await promise;

		expect(result.ok).toBe(true);
		expect(result.incomplete).toBe(true);
		// With concurrency 2 and 500ms latency in a 1200ms window:
		// t=0..500ms: 2 complete; t=500..1000ms: 2 complete; t=1000..1200ms: 2 abort at deadline
		expect(result.synthesized).toBe(4);
		expect(result.failed).toBe(2);
		expect(result.synthesized + result.failed).toBeLessThan(requests.length);
		expect(mocked.setCachedAudio).toHaveBeenCalledTimes(4);
	});

	it('runs multiple uncached segments concurrently without exceeding the configured worker limit', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-07-19T00:05:00.000Z'));
		process.env.BLOB_READ_WRITE_TOKEN = 'test-blob-token';

		const day = buildDeterministicBroadcast('1926-07-19', sampleFacts, 'wcrn');
		const requests = listTtsRequestsForDay(day);
		const concurrencyLimit = 3;

		let active = 0;
		let maxActive = 0;

		mocked.getCachedJson!.mockResolvedValue(day);
		mocked.listCachedAudioKeys!.mockResolvedValue(new Set<string>());
		mocked.setCachedAudio!.mockResolvedValue(undefined);

		const trackConcurrency = () =>
			new Promise<Uint8Array>((resolve) => {
				active++;
				maxActive = Math.max(maxActive, active);
				setTimeout(() => {
					active--;
					resolve(new Uint8Array([1, 2]));
				}, 100);
			});

		mocked.synthesizeDeepgramSpeech!.mockImplementation(trackConcurrency);
		mocked.synthesizeBroadcastScript!.mockImplementation(trackConcurrency);

		const promise = prewarmBroadcastDayTts(
			'1926-07-19',
			'wcrn',
			Date.now() + 60000,
			concurrencyLimit
		);
		await vi.advanceTimersByTimeAsync(5000);
		const result = await promise;

		expect(result.synthesized).toBe(requests.length);
		expect(result.incomplete).toBe(false);
		expect(maxActive).toBe(concurrencyLimit);
	});

	it('prioritizes today stations before tomorrow stations and bounds global concurrency in prewarmTtsForStations', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-07-19T00:05:00.000Z'));
		process.env.BLOB_READ_WRITE_TOKEN = 'test-blob-token';

		const dates = ['1926-07-19', '1926-07-20'];
		const stations: StationId[] = ['wcrn', 'wgn', '2lo'];
		const daysByKey = new Map<string, BroadcastDay>();
		for (const date of dates) {
			for (const station of stations) {
				daysByKey.set(buildBroadcastCacheKey(date, station), buildDeterministicBroadcast(date, sampleFacts, station));
			}
		}

		mocked.getCachedJson!.mockImplementation(async (key: string) => daysByKey.get(key) ?? null);
		mocked.listCachedAudioKeys!.mockResolvedValue(new Set<string>());
		mocked.setCachedAudio!.mockResolvedValue(undefined);

		const startedDates: string[] = [];
		let active = 0;
		let maxActive = 0;

		const synthWithTracking = () =>
			new Promise<Uint8Array>((resolve) => {
				active++;
				maxActive = Math.max(maxActive, active);
				setTimeout(() => {
					active--;
					resolve(new Uint8Array([1]));
				}, 100);
			});

		mocked.synthesizeDeepgramSpeech!.mockImplementation(synthWithTracking);
		mocked.synthesizeBroadcastScript!.mockImplementation(synthWithTracking);
		mocked.listCachedAudioKeys!.mockImplementation(async (prefix: string) => {
			startedDates.push(prefix);
			return new Set<string>();
		});

		const promise = prewarmTtsForStations(dates, stations, 60000, 4);
		await vi.advanceTimersByTimeAsync(20000);
		const results = await promise;

		expect(Object.keys(results)).toHaveLength(6);
		expect(maxActive).toBe(4);
		// Today's 3 stations must be listed before tomorrow's 3 stations
		expect(startedDates.slice(0, 3).every((p) => p.includes('1926-07-19'))).toBe(true);
		expect(startedDates.slice(3, 6).every((p) => p.includes('1926-07-20'))).toBe(true);
	});

	it('preserves live resolveTtsAudio cache-first and getOrCreateBroadcastDay fallback behavior', async () => {
		const day = buildDeterministicBroadcast('1926-07-19', sampleFacts, 'wcrn');
		const firstMain = listTtsRequestsForDay(day).find((r) => r.part === 'main')!;

		// Cache hit path
		const cachedBytes = new Uint8Array([42, 43]);
		mocked.getCachedAudioStream!.mockResolvedValueOnce({ kind: 'bytes', bytes: cachedBytes });
		const hit = await resolveTtsAudio(firstMain);
		expect(hit.ok).toBe(true);
		if (hit.ok) {
			expect(hit.fromCache).toBe(true);
			expect(hit.bytes).toBe(cachedBytes);
		}
		expect(mocked.getOrCreateBroadcastDay).not.toHaveBeenCalled();

		// Cache miss path
		mocked.getCachedAudioStream!.mockResolvedValueOnce(null);
		mocked.getOrCreateBroadcastDay!.mockResolvedValueOnce(day);
		mocked.synthesizeBroadcastScript!.mockResolvedValueOnce(new Uint8Array([99]));
		mocked.setCachedAudio!.mockResolvedValueOnce(undefined);

		const miss = await resolveTtsAudio(firstMain);
		expect(miss.ok).toBe(true);
		if (miss.ok) {
			expect(miss.fromCache).toBe(false);
		}
		expect(mocked.getCachedAudioStream).toHaveBeenCalledTimes(2);
		expect(mocked.getOrCreateBroadcastDay).toHaveBeenCalledTimes(1);
	});

	it('runs broadcast generation before TTS prewarming in /api/cron/daily and skips prewarm when budget is exhausted', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-07-19T00:05:00.000Z'));
		process.env.BLOB_READ_WRITE_TOKEN = 'test-blob-token';

		const events: string[] = [];
		const daysByKey = new Map<string, BroadcastDay>();

		mocked.getOrCreateBroadcastDay!.mockImplementation(async (date: string, station: StationId) => {
			events.push(`broadcast:start:${station}:${date}`);
			await new Promise((r) => setTimeout(r, 1000));
			const day = buildDeterministicBroadcast(date, sampleFacts, station);
			daysByKey.set(buildBroadcastCacheKey(date, station), day);
			events.push(`broadcast:end:${station}:${date}`);
			return day;
		});

		mocked.getCachedJson!.mockImplementation(async (key: string) => daysByKey.get(key) ?? null);
		mocked.listCachedAudioKeys!.mockImplementation(async (prefix: string) => {
			events.push(`tts:list:${prefix}`);
			const parts = prefix.split('/');
			const day = daysByKey.get(buildBroadcastCacheKey(parts[3], parts[2] as StationId));
			return new Set(day ? listTtsRequestsForDay(day).map((r) => buildTtsCacheKey(r)) : []);
		});

		mockEnv.CRON_SECRET = 'test-cron-secret';
		const runCron = (debug = false) =>
			dailyCronGet({
				request: new Request('https://example.test/api/cron/daily', { headers: { authorization: 'Bearer test-cron-secret' } }),
				url: new URL(`https://example.test/api/cron/daily${debug ? '?debug=1' : ''}`)
			} as Parameters<typeof dailyCronGet>[0]);

		// Case 1: Normal run — broadcast generation completes before any TTS list/synthesis starts
		const normalPromise = runCron(true);
		await vi.advanceTimersByTimeAsync(5000);
		const normalResponse = await normalPromise;
		const normalBody = await normalResponse.json();

		expect(normalBody.ok).toBe(true);
		expect(normalBody.prewarmed).toHaveLength(6);
		expect(normalBody.tts.incomplete).toBe(false);
		expect(normalBody.tts.cached).toBeGreaterThan(0);
		expect(normalBody.ttsDetail).toBeUndefined();
		expect(normalBody).not.toHaveProperty('blobErrorAfterPrewarm');
		expect(normalBody).not.toHaveProperty('lastBlobError');

		const lastBroadcastEnd = events.reduce(
			(maxIdx, ev, idx) => (ev.startsWith('broadcast:end:') ? idx : maxIdx),
			-1
		);
		const firstTtsList = events.findIndex((ev) => ev.startsWith('tts:list:'));
		expect(lastBroadcastEnd).toBeGreaterThanOrEqual(5);
		expect(firstTtsList).toBeGreaterThan(lastBroadcastEnd);

		// Case 2: Slow broadcast generation (>50s) leaves <3s before 52s deadline -> skips TTS prewarm
		mocked.listCachedAudioKeys!.mockClear();
		mocked.getOrCreateBroadcastDay!.mockImplementation(async (date: string, station: StationId) => {
			await new Promise((r) => setTimeout(r, 50000));
			return buildDeterministicBroadcast(date, sampleFacts, station);
		});

		const slowPromise = runCron(false);
		await vi.advanceTimersByTimeAsync(51000);
		const slowResponse = await slowPromise;
		const slowBody = await slowResponse.json();

		expect(slowBody.ok).toBe(true);
		expect(slowBody.prewarmed).toHaveLength(6);
		expect(slowBody.tts.incomplete).toBe(true);
		expect(slowBody.tts.synthesized).toBe(0);
		expect(slowBody.ttsDetail).toBeUndefined();
		expect(mocked.listCachedAudioKeys).not.toHaveBeenCalled();
	});

	it('benchmarks 108 segments (before sequential baseline vs after optimized prefix-list + parallel pool)', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-07-19T00:05:00.000Z'));
		process.env.BLOB_READ_WRITE_TOKEN = 'test-blob-token';

		const dates = ['1926-07-19', '1926-07-20'];
		const stations: StationId[] = ['wcrn', 'wgn', '2lo'];
		const BLOB_LATENCY_MS = 100;
		const TTS_LATENCY_MS = 5000;
		const BUDGET_MS = 40000;
		const SIMULATED_MP3_BYTES = 342_000; // ~36.9 MB across 108 segments

		// Build 6 station-days with exactly 18 TTS items each (108 total)
		const daysByKey = new Map<string, BroadcastDay>();
		const allKeysByPrefix = new Map<string, Set<string>>();
		let totalSegments = 0;

		for (const date of dates) {
			for (const station of stations) {
				const day = buildDeterministicBroadcast(date, sampleFacts, station);
				const reqs = listTtsRequestsForDay(day);
				expect(reqs.length).toBe(18);
				totalSegments += reqs.length;
				daysByKey.set(buildBroadcastCacheKey(date, station), day);
				allKeysByPrefix.set(
					buildTtsCachePrefix(station, date),
					new Set(reqs.map((r) => buildTtsCacheKey(r)))
				);
			}
		}
		expect(totalSegments).toBe(108);

		// --- 1. CACHED RUN: Baseline sequential GETs vs Optimized prefix list() ---
		const baselineCached = {
			blobRpcs: totalSegments,
			bytesDownloaded: totalSegments * SIMULATED_MP3_BYTES,
			wallMs: totalSegments * BLOB_LATENCY_MS
		};

		let optimizedCachedListRpcs = 0;
		let optimizedCachedGetRpcs = 0;
		let optimizedCachedBytes = 0;

		mocked.getCachedJson!.mockImplementation(async (key: string) => daysByKey.get(key) ?? null);
		mocked.getCachedAudio!.mockImplementation(async () => {
			optimizedCachedGetRpcs++;
			optimizedCachedBytes += SIMULATED_MP3_BYTES;
			await new Promise((r) => setTimeout(r, BLOB_LATENCY_MS));
			return new Uint8Array(SIMULATED_MP3_BYTES);
		});
		mocked.listCachedAudioKeys!.mockImplementation(async (prefix: string) => {
			optimizedCachedListRpcs++;
			await new Promise((r) => setTimeout(r, BLOB_LATENCY_MS));
			return allKeysByPrefix.get(prefix) ?? new Set<string>();
		});

		const cachedStart = Date.now();
		let optimizedCachedWallMs = 0;
		const cachedPromise = prewarmTtsForStations(dates, stations, BUDGET_MS).then((res) => {
			optimizedCachedWallMs = Date.now() - cachedStart;
			return res;
		});
		await vi.advanceTimersByTimeAsync(1000);
		const cachedResults = await cachedPromise;

		const totalCachedReported = Object.values(cachedResults).reduce((sum, r) => sum + r.cached, 0);
		expect(totalCachedReported).toBe(108);
		expect(optimizedCachedListRpcs).toBe(6);
		expect(optimizedCachedGetRpcs).toBe(0);
		expect(optimizedCachedBytes).toBe(0);
		expect(optimizedCachedWallMs).toBe(200);

		// --- 2. UNCACHED RUN (40s budget): Baseline sequential vs Optimized bounded parallel ---
		// Baseline sequential per item: 100ms getCachedAudio + 100ms duplicate getCachedAudio + 5000ms TTS = 5200ms
		const baselineUncachedCompleted = Math.floor(BUDGET_MS / (BLOB_LATENCY_MS * 2 + TTS_LATENCY_MS));

		let optimizedUncachedGetRpcs = 0;
		let optimizedUncachedListRpcs = 0;

		mocked.getCachedAudio!.mockImplementation(async () => {
			optimizedUncachedGetRpcs++;
			await new Promise((r) => setTimeout(r, BLOB_LATENCY_MS));
			return null;
		});
		mocked.listCachedAudioKeys!.mockImplementation(async () => {
			optimizedUncachedListRpcs++;
			await new Promise((r) => setTimeout(r, BLOB_LATENCY_MS));
			return new Set<string>();
		});
		mocked.setCachedAudio!.mockResolvedValue(undefined);

		const timedTts = (_text: string, _voice: string, receivedDeadline?: number) =>
			new Promise<Uint8Array>((resolve, reject) => {
				const remaining = (receivedDeadline ?? Date.now() + 50000) - Date.now();
				if (remaining <= 0) {
					reject(new Error('TTS synthesis deadline exceeded before chunk request'));
					return;
				}
				if (TTS_LATENCY_MS > remaining) {
					setTimeout(() => reject(new Error('TTS synthesis deadline exceeded')), remaining);
				} else {
					setTimeout(() => resolve(new Uint8Array(1024)), TTS_LATENCY_MS);
				}
			});

		mocked.synthesizeDeepgramSpeech!.mockImplementation(timedTts);
		mocked.synthesizeBroadcastScript!.mockImplementation(timedTts);

		const uncachedStart = Date.now();
		let optimizedUncachedWallMs = 0;
		const uncachedPromise = prewarmTtsForStations(dates, stations, BUDGET_MS).then((res) => {
			optimizedUncachedWallMs = Date.now() - uncachedStart;
			return res;
		});
		await vi.advanceTimersByTimeAsync(BUDGET_MS + 1000);
		const uncachedResults = await uncachedPromise;

		const optimizedUncachedCompleted = Object.values(uncachedResults).reduce(
			(sum, r) => sum + r.synthesized,
			0
		);
		const anyIncomplete = Object.values(uncachedResults).some((r) => r.incomplete);

		expect(optimizedUncachedGetRpcs).toBe(0);
		expect(optimizedUncachedListRpcs).toBe(3); // Today's 3 stations only; tomorrow skipped on deadline
		expect(anyIncomplete).toBe(true);
		expect(optimizedUncachedWallMs).toBeLessThanOrEqual(BUDGET_MS);
		expect(optimizedUncachedCompleted).toBeGreaterThanOrEqual(baselineUncachedCompleted * 3);

		console.info(
			'[benchmark:108-segments]',
			JSON.stringify({
				cached: {
					baseline: baselineCached,
					optimized: {
						blobRpcs: optimizedCachedListRpcs,
						getCachedAudioCalls: optimizedCachedGetRpcs,
						bytesDownloaded: optimizedCachedBytes,
						wallMs: optimizedCachedWallMs
					}
				},
				uncached40s: {
					baseline: { segmentsCompleted: baselineUncachedCompleted },
					optimized: {
						segmentsCompleted: optimizedUncachedCompleted,
						speedupFactor: Number((optimizedUncachedCompleted / baselineUncachedCompleted).toFixed(2)),
						listRpcs: optimizedUncachedListRpcs,
						getCachedAudioCalls: optimizedUncachedGetRpcs,
						wallMs: optimizedUncachedWallMs
					}
				}
			})
		);
	});
});
