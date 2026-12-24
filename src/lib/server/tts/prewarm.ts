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
	hasCachedBlob,
	setCachedAudio
} from '$lib/server/cache/blobCache';
import {
	synthesizeBroadcastScript,
	synthesizeDeepgramSpeech,
	VOICE_APOLLO
} from '$lib/server/tts/deepgram';
import type { BroadcastDay, StationId } from '$lib/types/broadcast';

export type TtsPart = 'main' | 'intro';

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
	return `tts/v3/${normalizeStationId(req.stationId)}/${req.date}/${req.segmentId}${suffix}.mp3`;
}

export type ResolveTtsAudioResult =
	| { ok: true; stream: ReadableStream<Uint8Array>; bytes?: never; cacheKey: string; fromCache: true }
	| { ok: true; bytes: Uint8Array; stream?: never; cacheKey: string; fromCache: boolean }
	| { ok: false; status: number; error: string };

/**
 * Shared TTS resolution pipeline used by both /api/tts (live) and the cron
 * pre-warm: cache lookup -> broadcast day -> segment text -> Deepgram synth -> cache store.
 * Synthesis failures are wrapped as { ok: false, status: 503 } instead of throwing.
 */
export async function resolveTtsAudio(req: {
	date: string;
	stationId: StationId;
	segmentId: string;
	part: TtsPart;
}): Promise<ResolveTtsAudioResult> {
	if (!isValidIsoDate(req.date) || !isValidSegmentId(req.segmentId)) {
		return { ok: false, status: 400, error: 'Invalid date or segment parameter' };
	}

	const stationId = normalizeStationId(req.stationId);
	const cacheKey = buildTtsCacheKey({ ...req, stationId });

	const cached = await getCachedAudioStream(cacheKey);
	if (cached) {
		if (cached.kind === 'stream') {
			return { ok: true, stream: cached.stream, cacheKey, fromCache: true };
		}
		return { ok: true, bytes: cached.bytes, cacheKey, fromCache: true };
	}

	const day = await getOrCreateBroadcastDay(req.date, stationId);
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
				? await synthesizeDeepgramSpeech(textToSpeak, VOICE_APOLLO)
				: await synthesizeBroadcastScript(textToSpeak, segment.audio.voiceModel ?? VOICE_APOLLO);

		await setCachedAudio(cacheKey, audioBytes, 'audio/mpeg');
		return { ok: true, bytes: audioBytes, cacheKey, fromCache: false };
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

/**
 * Pre-synthesizes every TTS request for one broadcast day into the Blob cache.
 * Without a Blob token nothing persists beyond this serverless instance, so we skip
 * entirely instead of burning Deepgram credits on audio no listener can reach.
 * Progress is resumable: completed items persist in Blob, and the deadline check
 * runs before each item so a timed-out run simply stops early (incomplete: true).
 */
export async function prewarmBroadcastDayTts(
	isoDate: string,
	stationId: StationId,
	deadlineAt?: number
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

	// Never trigger a cold broadcast generation (ingest + LLM) from the pre-warm:
	// it can exceed the 60s function budget and would starve the TTS work behind it.
	// If the day is not cached yet, skip it; a later run picks it up once it exists.
	const station = normalizeStationId(stationId);
	const cachedDay = await getCachedJson<BroadcastDay>(buildBroadcastCacheKey(isoDate, station));
	if (!cachedDay) {
		return {
			ok: true,
			reason: 'no_broadcast',
			incomplete: false,
			items: [],
			synthesized: 0,
			cached: 0,
			failed: 0
		};
	}

	const day = cachedDay;
	const requests = listTtsRequestsForDay(day);

	const items: PrewarmItemResult[] = [];
	let synthesized = 0;
	let cached = 0;
	let failed = 0;
	let incomplete = false;

	for (const request of requests) {
		if (deadlineAt !== undefined && Date.now() >= deadlineAt) {
			incomplete = true;
			break;
		}

		const cacheKey = buildTtsCacheKey(request);
		const alreadyCached = await hasCachedBlob(cacheKey);
		if (alreadyCached) {
			cached++;
			items.push({ request, cacheKey, status: 'cached' });
			continue;
		}

		// resolveTtsAudio never throws: one broken segment must not abort the batch
		const result = await resolveTtsAudio(request);
		if (result.ok) {
			if (result.stream) {
				void result.stream.cancel().catch(() => {});
			}
			if (result.fromCache) {
				cached++;
				items.push({ request, cacheKey, status: 'cached' });
			} else {
				synthesized++;
				items.push({ request, cacheKey, status: 'synthesized' });
			}
		} else {
			failed++;
			items.push({ request, cacheKey, status: 'failed', error: result.error });
		}
	}

	return { ok: true, incomplete, items, synthesized, cached, failed };
}

/**
 * Pre-warms TTS for every (date, station) pair within a shared time budget.
 * Dates run first (today before tomorrow); iteration stops entirely as soon as
 * any day comes back incomplete so the next cron run resumes where we left off.
 */
export async function prewarmTtsForStations(
	dates: string[],
	stations: StationId[] = ['wcrn', 'wgn'],
	budgetMs = 45000
): Promise<Record<string, PrewarmDayResult>> {
	const deadlineAt = Date.now() + budgetMs;
	const results: Record<string, PrewarmDayResult> = {};

	outer: for (const date of dates) {
		for (const stationId of stations) {
			if (Date.now() >= deadlineAt) {
				break outer;
			}
			const key = `${stationId}:${date}`;
			const result = await prewarmBroadcastDayTts(date, stationId, deadlineAt);
			results[key] = result;
			if (result.incomplete) {
				break outer;
			}
		}
	}

	return results;
}
