import {
	buildBroadcastCacheKey,
	getOrCreateBroadcastDay,
	isValidIsoDate,
	normalizeStationId
} from '$lib/server/broadcastService';
import {
	getCachedAudioStream,
	getCachedJson,
	hasBlobToken,
	listCachedAudioKeys,
	parseByteRangeHeader,
	setCachedAudio,
	sliceBytesForRange,
	type ParsedByteRange
} from '$lib/server/cache/blobCache';
import {
	synthesizeBroadcastScript,
	synthesizeDeepgramSpeech,
	VOICE_APOLLO
} from '$lib/server/tts/deepgram';
import type { BroadcastDay, StationId } from '$lib/types/broadcast';

export type TtsPart = 'main' | 'intro';

/**
 * Default number of concurrent TTS segment syntheses during prewarm.
 * Bounded to 4 so combined chunk concurrency inside deepgram.ts does not trigger Deepgram 429s.
 */
export const DEFAULT_PREWARM_CONCURRENCY = 4;

export interface TtsRequest {
	date: string;
	stationId: StationId;
	segmentId: string;
	part: TtsPart;
}

const SEGMENT_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

export function isValidSegmentId(value: string): boolean {
	return SEGMENT_ID_RE.test(value);
}

/**
 * Prefix matching every cached TTS MP3 for a given station-day.
 */
export function buildTtsCachePrefix(stationId: string, isoDate: string): string {
	return `tts/v3/${normalizeStationId(stationId)}/${isoDate}/`;
}

/**
 * Single source of truth for TTS blob cache keys. Must stay byte-identical to the
 * key format consumed by /api/tts, otherwise live requests and cron pre-warm
 * silently miss each other's cache entries.
 */
export function buildTtsCacheKey(req: {
	stationId: string;
	date: string;
	segmentId: string;
	part: TtsPart;
}): string {
	if (!isValidIsoDate(req.date)) {
		throw new Error('Invalid date parameter for TTS cache key');
	}
	if (!isValidSegmentId(req.segmentId)) {
		throw new Error('Invalid segment parameter for TTS cache key');
	}
	const suffix = req.part === 'intro' ? '-intro' : '';
	return `${buildTtsCachePrefix(req.stationId, req.date)}${req.segmentId}${suffix}.mp3`;
}

export type ResolveTtsAudioResult =
	| {
			ok: true;
			stream: ReadableStream<Uint8Array>;
			bytes?: never;
			cacheKey: string;
			fromCache: true;
			status?: 200 | 206;
			contentLength?: number;
			totalSize?: number;
			contentRange?: string;
	  }
	| {
			ok: true;
			bytes: Uint8Array;
			stream?: never;
			cacheKey: string;
			fromCache: boolean;
			status?: 200 | 206;
			contentLength?: number;
			totalSize?: number;
			contentRange?: string;
	  }
	| { ok: false; status: number; error: string; totalSize?: number };

export interface ResolveTtsAudioOptions {
	/** Preloaded BroadcastDay to avoid re-fetching via getOrCreateBroadcastDay. */
	day?: BroadcastDay;
	/** Skip getCachedAudio lookup when caller already verified a cache miss via prefix listing. */
	skipCacheRead?: boolean;
	/** Optional wall-clock deadline (epoch ms) forwarded to Deepgram synthesis. */
	deadlineAt?: number;
	/** Optional HTTP Range header (e.g. `bytes=0-1023`) to forward to Blob or slice cached/synthesized audio. */
	range?: string;
}

/**
 * Shared TTS resolution pipeline used by both /api/tts (live) and the cron
 * pre-warm: cache lookup -> broadcast day -> segment text -> Deepgram synth -> cache store.
 * Synthesis failures are wrapped as { ok: false, status: 503 } instead of throwing.
 */
export async function resolveTtsAudio(
	req: {
		date: string;
		stationId: StationId;
		segmentId: string;
		part: TtsPart;
	},
	options: ResolveTtsAudioOptions = {}
): Promise<ResolveTtsAudioResult> {
	if (!isValidIsoDate(req.date) || !isValidSegmentId(req.segmentId)) {
		return { ok: false, status: 400, error: 'Invalid date or segment parameter' };
	}

	let parsedRange: Extract<ParsedByteRange, { ok: true }> | null = null;
	if (options.range !== undefined && options.range.trim().length > 0) {
		const parsed = parseByteRangeHeader(options.range);
		if (!parsed.ok) {
			return parsed.reason === 'unsatisfiable'
				? { ok: false, status: 416, error: 'Range Not Satisfiable' }
				: { ok: false, status: 400, error: 'Invalid Range header' };
		}
		parsedRange = parsed;
	}

	const stationId = normalizeStationId(req.stationId);
	const cacheKey = buildTtsCacheKey({ ...req, stationId });

	if (!options.skipCacheRead) {
		const cached = await getCachedAudioStream(
			cacheKey,
			parsedRange ? { range: parsedRange.normalized } : undefined
		);
		if (cached) {
			if (cached.kind === 'range_not_satisfiable') {
				return {
					ok: false,
					status: 416,
					error: 'Range Not Satisfiable',
					...(cached.totalSize !== undefined ? { totalSize: cached.totalSize } : {})
				};
			}
			if (cached.kind === 'stream') {
				return {
					ok: true,
					stream: cached.stream,
					cacheKey,
					fromCache: true,
					status: cached.status ?? 200,
					...(cached.contentLength !== undefined ? { contentLength: cached.contentLength } : {}),
					...(cached.totalSize !== undefined ? { totalSize: cached.totalSize } : {}),
					...(cached.contentRange ? { contentRange: cached.contentRange } : {})
				};
			}
			return {
				ok: true,
				bytes: cached.bytes,
				cacheKey,
				fromCache: true,
				status: cached.status ?? 200,
				contentLength: cached.contentLength ?? cached.bytes.byteLength,
				totalSize: cached.totalSize ?? cached.bytes.byteLength,
				...(cached.contentRange ? { contentRange: cached.contentRange } : {})
			};
		}
	}

	const day = options.day ?? (await getOrCreateBroadcastDay(req.date, stationId));
	const segment = day.segments.find((s) => s.id === req.segmentId);
	if (!segment) {
		return { ok: false, status: 404, error: 'Broadcast segment not found' };
	}

	const textToSpeak = req.part === 'intro' ? segment.introText : segment.scriptText;
	if (!textToSpeak || !textToSpeak.trim()) {
		return {
			ok: false,
			status: 404,
			error: 'No spoken text found for requested broadcast segment part'
		};
	}

	try {
		const audioBytes =
			req.part === 'intro'
				? await synthesizeDeepgramSpeech(textToSpeak, VOICE_APOLLO, options.deadlineAt)
				: await synthesizeBroadcastScript(
						textToSpeak,
						segment.audio.voiceModel ?? VOICE_APOLLO,
						options.deadlineAt
					);

		await setCachedAudio(cacheKey, audioBytes, 'audio/mpeg');

		if (parsedRange) {
			const sliced = sliceBytesForRange(audioBytes, parsedRange);
			if (!sliced.ok) {
				return {
					ok: false,
					status: 416,
					error: 'Range Not Satisfiable',
					totalSize: sliced.totalSize
				};
			}
			return {
				ok: true,
				bytes: sliced.bytes,
				cacheKey,
				fromCache: false,
				status: 206,
				contentLength: sliced.bytes.byteLength,
				totalSize: sliced.totalSize,
				contentRange: sliced.contentRange
			};
		}

		return {
			ok: true,
			bytes: audioBytes,
			cacheKey,
			fromCache: false,
			status: 200,
			contentLength: audioBytes.byteLength,
			totalSize: audioBytes.byteLength
		};
	} catch (err) {
		return {
			ok: false,
			status: 503,
			error: err instanceof Error ? err.message : 'TTS synthesis unavailable'
		};
	}
}

function segmentIdFromTtsUrl(url: string, fallback: string): string {
	try {
		return new URL(url, 'https://prewarm.local').searchParams.get('segment') ?? fallback;
	} catch {
		return fallback;
	}
}

/**
 * Enumerates every TTS request a broadcast day will need: a main narration for each
 * tts_blob segment and an intro for each segment whose introAudioUrl points at /api/tts.
 * Returns one entry per segment:part pair, in segment order, without duplicates.
 */
export function listTtsRequestsForDay(day: BroadcastDay): TtsRequest[] {
	const requests: TtsRequest[] = [];
	const seen = new Set<string>();

	for (const segment of day.segments) {
		if (segment.audio.sourceType === 'tts_blob' && segment.audio.url.startsWith('/api/tts')) {
			const key = `${segment.id}:main`;
			if (!seen.has(key)) {
				seen.add(key);
				requests.push({
					date: day.id,
					stationId: day.stationId,
					segmentId: segmentIdFromTtsUrl(segment.audio.url, segment.id),
					part: 'main'
				});
			}
		}
		if (
			segment.introAudioUrl &&
			segment.introAudioUrl.startsWith('/api/tts') &&
			segment.introAudioUrl.includes('part=intro')
		) {
			const key = `${segment.id}:intro`;
			if (!seen.has(key)) {
				seen.add(key);
				requests.push({
					date: day.id,
					stationId: day.stationId,
					segmentId: segmentIdFromTtsUrl(segment.introAudioUrl, segment.id),
					part: 'intro'
				});
			}
		}
	}

	return requests;
}

export interface PrewarmItemResult {
	request: TtsRequest;
	cacheKey: string;
	status: 'synthesized' | 'cached' | 'failed';
	error?: string;
}

export interface PrewarmDayResult {
	ok: boolean;
	reason?: 'no_blob_token' | 'no_broadcast';
	incomplete: boolean;
	items: PrewarmItemResult[];
	synthesized: number;
	cached: number;
	failed: number;
}

interface DayPrewarmState {
	resultKey: string;
	items: Array<PrewarmItemResult | undefined>;
	synthesized: number;
	cached: number;
	failed: number;
	incomplete: boolean;
}

interface PrewarmTask {
	state: DayPrewarmState;
	day: BroadcastDay;
	request: TtsRequest;
	cacheKey: string;
	itemIndex: number;
}

type PreparedDayPrewarm =
	| { kind: 'skipped'; result: PrewarmDayResult }
	| { kind: 'ready'; state: DayPrewarmState; tasks: PrewarmTask[] };

function finalizeDayPrewarmState(state: DayPrewarmState): PrewarmDayResult {
	return {
		ok: true,
		incomplete: state.incomplete,
		items: state.items.filter((item): item is PrewarmItemResult => item !== undefined),
		synthesized: state.synthesized,
		cached: state.cached,
		failed: state.failed
	};
}

async function prepareBroadcastDayPrewarm(
	isoDate: string,
	stationId: StationId,
	deadlineAt?: number
): Promise<PreparedDayPrewarm> {
	// Never trigger a cold broadcast generation (ingest + LLM) from the pre-warm:
	// it can exceed the 60s function budget and would starve the TTS work behind it.
	// If the day is not cached yet, skip it; a later run picks it up once it exists.
	const station = normalizeStationId(stationId);
	const cachedDay = await getCachedJson<BroadcastDay>(buildBroadcastCacheKey(isoDate, station));
	if (!cachedDay) {
		return {
			kind: 'skipped',
			result: {
				ok: true,
				reason: 'no_broadcast',
				incomplete: false,
				items: [],
				synthesized: 0,
				cached: 0,
				failed: 0
			}
		};
	}

	const requests = listTtsRequestsForDay(cachedDay);
	const state: DayPrewarmState = {
		resultKey: `${stationId}:${isoDate}`,
		items: new Array(requests.length),
		synthesized: 0,
		cached: 0,
		failed: 0,
		incomplete: false
	};

	if (requests.length === 0) {
		return { kind: 'ready', state, tasks: [] };
	}

	if (deadlineAt !== undefined && Date.now() >= deadlineAt) {
		state.incomplete = true;
		return { kind: 'ready', state, tasks: [] };
	}

	const cachedKeys = await listCachedAudioKeys(buildTtsCachePrefix(station, isoDate));
	const tasks: PrewarmTask[] = [];

	for (let i = 0; i < requests.length; i++) {
		const request = requests[i];
		const cacheKey = buildTtsCacheKey(request);
		if (cachedKeys.has(cacheKey)) {
			state.cached++;
			state.items[i] = { request, cacheKey, status: 'cached' };
		} else {
			tasks.push({ state, day: cachedDay, request, cacheKey, itemIndex: i });
		}
	}

	return { kind: 'ready', state, tasks };
}

async function runPrewarmTasks(
	tasks: PrewarmTask[],
	deadlineAt: number | undefined,
	concurrency: number
): Promise<void> {
	if (tasks.length === 0) return;

	const workerLimit = Math.max(1, Math.min(Math.floor(concurrency) || 1, tasks.length));
	let nextIndex = 0;

	const markRemainingIncomplete = () => {
		for (let i = nextIndex; i < tasks.length; i++) {
			tasks[i].state.incomplete = true;
		}
		nextIndex = tasks.length;
	};

	const worker = async () => {
		while (true) {
			if (deadlineAt !== undefined && Date.now() >= deadlineAt) {
				markRemainingIncomplete();
				return;
			}
			if (nextIndex >= tasks.length) return;
			const task = tasks[nextIndex++];

			// resolveTtsAudio never throws: one broken segment must not abort the batch
			const result = await resolveTtsAudio(task.request, {
				day: task.day,
				skipCacheRead: true,
				deadlineAt
			});

			if (result.ok) {
				if (result.stream) {
					void result.stream.cancel().catch(() => {});
				}
				if (result.fromCache) {
					task.state.cached++;
					task.state.items[task.itemIndex] = {
						request: task.request,
						cacheKey: task.cacheKey,
						status: 'cached'
					};
				} else {
					task.state.synthesized++;
					task.state.items[task.itemIndex] = {
						request: task.request,
						cacheKey: task.cacheKey,
						status: 'synthesized'
					};
				}
			} else {
				task.state.failed++;
				task.state.items[task.itemIndex] = {
					request: task.request,
					cacheKey: task.cacheKey,
					status: 'failed',
					error: result.error
				};
				if (deadlineAt !== undefined && Date.now() >= deadlineAt) {
					task.state.incomplete = true;
				}
			}
		}
	};

	await Promise.all(Array.from({ length: workerLimit }, () => worker()));
}

/**
 * Pre-synthesizes every TTS request for one broadcast day into the Blob cache.
 * Without a Blob token nothing persists beyond this serverless instance, so we skip
 * entirely instead of burning Deepgram credits on audio no listener can reach.
 * Progress is resumable: completed items persist in Blob, cached items are skipped
 * via a single Blob prefix listing, and uncached items synthesize with bounded concurrency
 * until the shared deadline is reached.
 */
export async function prewarmBroadcastDayTts(
	isoDate: string,
	stationId: StationId,
	deadlineAt?: number,
	concurrency = DEFAULT_PREWARM_CONCURRENCY
): Promise<PrewarmDayResult> {
	if (!hasBlobToken()) {
		return {
			ok: true,
			reason: 'no_blob_token',
			incomplete: false,
			items: [],
			synthesized: 0,
			cached: 0,
			failed: 0
		};
	}

	const prepared = await prepareBroadcastDayPrewarm(isoDate, stationId, deadlineAt);
	if (prepared.kind === 'skipped') {
		return prepared.result;
	}

	await runPrewarmTasks(prepared.tasks, deadlineAt, concurrency);
	return finalizeDayPrewarmState(prepared.state);
}

/**
 * Pre-warms TTS for every (date, station) pair within a shared time budget.
 * Dates run in priority order (today's stations before tomorrow's stations) using
 * a bounded concurrency worker pool; execution stops before advancing to the next
 * date as soon as any station comes back incomplete or the deadline is reached.
 */
export async function prewarmTtsForStations(
	dates: string[],
	stations: StationId[] = ['wcrn', 'wgn'],
	budgetMs = 45000,
	concurrency = DEFAULT_PREWARM_CONCURRENCY
): Promise<Record<string, PrewarmDayResult>> {
	const deadlineAt = Date.now() + budgetMs;
	const results: Record<string, PrewarmDayResult> = {};

	if (!hasBlobToken()) {
		for (const date of dates) {
			for (const stationId of stations) {
				if (Date.now() >= deadlineAt) {
					return results;
				}
				results[`${stationId}:${date}`] = {
					ok: true,
					reason: 'no_blob_token',
					incomplete: false,
					items: [],
					synthesized: 0,
					cached: 0,
					failed: 0
				};
			}
		}
		return results;
	}

	for (const date of dates) {
		if (Date.now() >= deadlineAt) {
			break;
		}

		// List cached keys for all stations of this date in parallel, then run
		// uncached synthesis in a single bounded worker pool in station priority order.
		const preparedByStation = await Promise.all(
			stations.map(async (stationId) => ({
				stationId,
				prepared: await prepareBroadcastDayPrewarm(date, stationId, deadlineAt)
			}))
		);

		const dateTasks: PrewarmTask[] = [];
		const readyStates: Array<{ key: string; state: DayPrewarmState }> = [];

		for (const { stationId, prepared } of preparedByStation) {
			const key = `${stationId}:${date}`;
			if (prepared.kind === 'skipped') {
				results[key] = prepared.result;
			} else {
				readyStates.push({ key, state: prepared.state });
				dateTasks.push(...prepared.tasks);
			}
		}

		await runPrewarmTasks(dateTasks, deadlineAt, concurrency);

		let dateIncomplete = false;
		for (const { key, state } of readyStates) {
			const dayResult = finalizeDayPrewarmState(state);
			results[key] = dayResult;
			if (dayResult.incomplete) {
				dateIncomplete = true;
			}
		}

		if (dateIncomplete || Date.now() >= deadlineAt) {
			break;
		}
	}

	return results;
}
