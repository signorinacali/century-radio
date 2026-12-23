import { env } from '$env/dynamic/private';
import type { Config } from '@sveltejs/adapter-vercel';
import { json } from '@sveltejs/kit';
import { computeCenturyDate } from '$lib/data/sampleBroadcast';
import { getOrCreateBroadcastDay } from '$lib/server/broadcastService';
import { getLastBlobError } from '$lib/server/cache/blobCache';
import { prewarmTtsForStations } from '$lib/server/tts/prewarm';
import type { StationId } from '$lib/types/broadcast';
import type { RequestHandler } from './$types';

export const config: Config = {
	maxDuration: 60
};

/** Leave 8s of safety headroom inside Vercel's 60s maxDuration. */
const INVOCATION_DEADLINE_MS = 52000;
/** Skip TTS prewarm if less than 3s remain after broadcast generation. */
const MIN_PREWARM_BUDGET_MS = 3000;

export const GET: RequestHandler = async ({ request, url }) => {
	const invocationStart = Date.now();
	const invocationDeadlineAt = invocationStart + INVOCATION_DEADLINE_MS;

	const secret = env.CRON_SECRET?.trim();
	if (secret) {
		const auth = request.headers.get('authorization');
		if (auth !== `Bearer ${secret}`) {
			return json({ error: 'Unauthorized' }, { status: 401 });
		}
	}

	const dates = [computeCenturyDate(0, 100), computeCenturyDate(1, 100)];
	const stations: StationId[] = ['wcrn', 'wgn', '2lo'];

	// Generate today's + tomorrow's broadcasts first so cold days receive the full
	// invocation window instead of being starved behind TTS prewarming.
	// allSettled ensures one slow cold day does not fail the whole run.
	const generated = await Promise.allSettled(
		dates.flatMap((date) => stations.map((station) => getOrCreateBroadcastDay(date, station)))
	);
	const prewarmed = generated.map((r, i) => {
		const date = dates[Math.floor(i / stations.length)];
		const station = stations[i % stations.length];
		return r.status === 'fulfilled' ? `${r.value.stationId}:${r.value.id}` : `${station}:${date}(failed)`;
	});

	// Pre-warm TTS with whatever wall-clock budget remains before the shared deadline.
	const remainingBudgetMs = invocationDeadlineAt - Date.now();
	const skippedPrewarm = remainingBudgetMs < MIN_PREWARM_BUDGET_MS;
	const ttsResults = skippedPrewarm
		? {}
		: await prewarmTtsForStations(dates, stations, remainingBudgetMs);
	const blobErrorAfterPrewarm = getLastBlobError();

	const ttsSummary = {
		synthesized: 0,
		cached: 0,
		failed: 0,
		incomplete: skippedPrewarm,
		reasons: [] as string[]
	};
	for (const key of Object.keys(ttsResults)) {
		const r = ttsResults[key];
		ttsSummary.synthesized += r.synthesized;
		ttsSummary.cached += r.cached;
		ttsSummary.failed += r.failed;
		if (r.incomplete) ttsSummary.incomplete = true;
		if (r.reason && !ttsSummary.reasons.includes(r.reason)) ttsSummary.reasons.push(r.reason);
	}

	return json({
		ok: true,
		prewarmed,
		tts: ttsSummary,
		ttsDetail: url.searchParams.has('debug')
			? { results: ttsResults, blobErrorAfterPrewarm, lastBlobError: getLastBlobError() }
			: undefined
	});
};
