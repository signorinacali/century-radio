import type { Config } from '@sveltejs/adapter-vercel';
import { error } from '@sveltejs/kit';
import { isValidIsoDate, normalizeStationId } from '$lib/server/broadcastService';
import { isValidSegmentId, resolveTtsAudio, type TtsPart } from '$lib/server/tts/prewarm';
import type { RequestHandler } from './$types';

export const config: Config = {
	maxDuration: 60
};

export const GET: RequestHandler = async ({ url, request }) => {
	const date = url.searchParams.get('date') ?? '';
	const segmentId = url.searchParams.get('segment') ?? '';
	const stationId = normalizeStationId(url.searchParams.get('station'));
	const part: TtsPart = url.searchParams.get('part') === 'intro' ? 'intro' : 'main';

	if (!isValidIsoDate(date) || !isValidSegmentId(segmentId)) {
		throw error(400, 'Missing or invalid date/segment parameter');
	}

	const result = await resolveTtsAudio(
		{ date, stationId, segmentId, part },
		{ signal: request?.signal }
	);
	if (!result.ok) {
		throw error(result.status, result.error);
	}

	const body: BodyInit = result.stream
		? result.stream
		: Buffer.from(result.bytes.buffer as ArrayBuffer, result.bytes.byteOffset, result.bytes.byteLength);

	return new Response(body, {
		headers: {
			'Content-Type': 'audio/mpeg',
			'Cache-Control': 'public, max-age=86400, immutable'
		}
	});
};
