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

export const GET: RequestHandler = async ({ request }) => {
	const secret = env.CRON_SECRET?.trim();
	if (secret) {
		const auth = request.headers.get('authorization');
		if (auth !== `Bearer ${secret}`) {
			return json({ error: 'Unauthorized' }, { status: 401 });
		}
	}

	const dates = [computeCenturyDate(0, 100), computeCenturyDate(1, 100)];
	const stations: StationId[] = ['wcrn', 'wgn'];

	const [todayWcrn, todayWgn, tomorrowWcrn, tomorrowWgn] = await Promise.all([
		getOrCreateBroadcastDay(dates[0], stations[0]),
		getOrCreateBroadcastDay(dates[0], stations[1]),
		getOrCreateBroadcastDay(dates[1], stations[0]),
		getOrCreateBroadcastDay(dates[1], stations[1])
	]);

	// Pre-synthesize TTS narration into the Blob cache so first tune-in is instant.
	const ttsResults = await prewarmTtsForStations(dates, stations);

	const ttsSummary = {
		synthesized: 0,
		cached: 0,
		failed: 0,
		incomplete: false,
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
		prewarmed: [
			`${todayWcrn.stationId}:${todayWcrn.id}`,
			`${todayWgn.stationId}:${todayWgn.id}`,
			`${tomorrowWcrn.stationId}:${tomorrowWcrn.id}`,
			`${tomorrowWgn.stationId}:${tomorrowWgn.id}`
		],
		tts: ttsSummary
	});
};
