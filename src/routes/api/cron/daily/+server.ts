import { createHash, timingSafeEqual } from 'node:crypto';
import { env } from '$env/dynamic/private';
import type { Config } from '@sveltejs/adapter-vercel';
import { json } from '@sveltejs/kit';
import { computeCenturyDate } from '$lib/data/sampleBroadcast';
import { getOrCreateBroadcastDay } from '$lib/server/broadcastService';
import { prewarmTtsForStations } from '$lib/server/tts/prewarm';
import type { StationId } from '$lib/types/broadcast';
import type { RequestHandler } from './$types';

export const config: Config = {
	maxDuration: 60
};

const BEARER_PREFIX = 'Bearer ';
/** Leave 8s of safety headroom inside Vercel's 60s maxDuration. */
const INVOCATION_DEADLINE_MS = 52000;
/** Skip TTS prewarm if less than 3s remain after broadcast generation. */
const MIN_PREWARM_BUDGET_MS = 3000;

function isAuthorizedBearerToken(authHeader: string | null, expectedSecret: string): boolean {
	if (!authHeader || !authHeader.startsWith(BEARER_PREFIX)) {
		return false;
	}

	const providedToken = authHeader.slice(BEARER_PREFIX.length);
	if (!providedToken) {
		return false;
	}

	const expectedDigest = createHash('sha256').update(expectedSecret, 'utf8').digest();
	const providedDigest = createHash('sha256').update(providedToken, 'utf8').digest();
	return timingSafeEqual(expectedDigest, providedDigest);
}

export const GET: RequestHandler = async ({ request }) => {
	const invocationStart = Date.now();
	const invocationDeadlineAt = invocationStart + INVOCATION_DEADLINE_MS;

	const secret = env.CRON_SECRET?.trim();
	if (!secret) {
		return json({ error: 'Server configuration error' }, { status: 500 });
	}

	if (!isAuthorizedBearerToken(request.headers.get('authorization'), secret)) {
		return json({ error: 'Unauthorized' }, { status: 401 });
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

	const ttsSummary = {
		synthesized: 0,
		cached: 0,
		failed: 0,
		incomplete: skippedPrewarm,
		reasons: [] as string[]
	};
	const failedDetails: Array<{
		key: string;
		failed: number;
		items: Array<{ segmentId: string; part: string; error?: string }>;
	}> = [];
	for (const key of Object.keys(ttsResults)) {
		const r = ttsResults[key];
		ttsSummary.synthesized += r.synthesized;
		ttsSummary.cached += r.cached;
		ttsSummary.failed += r.failed;
		if (r.incomplete) ttsSummary.incomplete = true;
		if (r.reason && !ttsSummary.reasons.includes(r.reason)) ttsSummary.reasons.push(r.reason);
		if (r.failed > 0) {
			failedDetails.push({
				key,
				failed: r.failed,
				items: (r.items ?? [])
					.filter((item) => item.status === 'failed')
					.map((item) => ({
						segmentId: item.request.segmentId,
						part: item.request.part,
						error: item.error
					}))
			});
		}
	}

	if (failedDetails.length > 0) {
		console.error('[cron/daily] TTS prewarm failures', {
			failedCount: ttsSummary.failed,
			failures: failedDetails
		});
	}

	return json({
		ok: true,
		prewarmed,
		tts: ttsSummary
	});
};
