import { createHash, timingSafeEqual } from 'node:crypto';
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

const BEARER_PREFIX = 'Bearer ';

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

export const GET: RequestHandler = async ({ request, url }) => {
	const secret = env.CRON_SECRET?.trim();
	if (!secret) {
		return json({ error: 'Server configuration error' }, { status: 500 });
	}

	if (!isAuthorizedBearerToken(request.headers.get('authorization'), secret)) {
		return json({ error: 'Unauthorized' }, { status: 401 });
	}

	const dates = [computeCenturyDate(0, 100), computeCenturyDate(1, 100)];
	const stations: StationId[] = ['wcrn', 'wgn', '2lo'];

	// Pre-warm TTS first: cached broadcast days are cheap, and their synthesized
	// audio persists in Blob even if a later cold broadcast generation times out.
	const ttsResults = await prewarmTtsForStations(dates, stations, 40000);
	const blobErrorAfterPrewarm = getLastBlobError();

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

	// Generate today's + tomorrow's broadcasts. allSettled so one slow cold day
	// does not fail the whole run; whatever finished is already persisted in Blob.
	const generated = await Promise.allSettled(
		dates.flatMap((date) => stations.map((station) => getOrCreateBroadcastDay(date, station)))
	);
	const prewarmed = generated.map((r, i) => {
		const date = dates[Math.floor(i / stations.length)];
		const station = stations[i % stations.length];
		return r.status === 'fulfilled' ? `${r.value.stationId}:${r.value.id}` : `${station}:${date}(failed)`;
	});

	return json({
		ok: true,
		prewarmed,
		tts: ttsSummary,
		ttsDetail: url.searchParams.has('debug')
			? { results: ttsResults, blobErrorAfterPrewarm, lastBlobError: getLastBlobError() }
			: undefined
	});
};
