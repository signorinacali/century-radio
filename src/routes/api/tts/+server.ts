import type { Config } from '@sveltejs/adapter-vercel';
import { error } from '@sveltejs/kit';
import { isValidIsoDate, normalizeStationId } from '$lib/server/broadcastService';
import { isValidSegmentId, resolveTtsAudio, type TtsPart } from '$lib/server/tts/prewarm';
import type { RequestHandler } from './$types';

export const config: Config = {
	maxDuration: 60
};

const PUBLIC_400_MESSAGES = new Set([
	'Missing or invalid date/segment parameter',
	'Invalid date or segment parameter'
]);

const PUBLIC_404_MESSAGES = new Set([
	'Broadcast segment not found',
	'No spoken text found for requested broadcast segment part'
]);

function toPublicTtsError(status: number, message: string): { status: number; message: string } {
	if (status === 400) {
		return {
			status: 400,
			message: PUBLIC_400_MESSAGES.has(message) ? message : 'Missing or invalid date/segment parameter'
		};
	}
	if (status === 404) {
		return {
			status: 404,
			message: PUBLIC_404_MESSAGES.has(message) ? message : 'Broadcast segment not found'
		};
	}
	return {
		status: status >= 500 && status < 600 ? status : 503,
		message: 'TTS synthesis unavailable'
	};
}

export const GET: RequestHandler = async ({ url }) => {
	const date = url.searchParams.get('date') ?? '';
	const segmentId = url.searchParams.get('segment') ?? '';
	const stationId = normalizeStationId(url.searchParams.get('station'));
	const part: TtsPart = url.searchParams.get('part') === 'intro' ? 'intro' : 'main';

	if (!isValidIsoDate(date) || !isValidSegmentId(segmentId)) {
		throw error(400, 'Missing or invalid date/segment parameter');
	}

	const result = await resolveTtsAudio({ date, stationId, segmentId, part });
	if (!result.ok) {
		const publicErr = toPublicTtsError(result.status, result.error);
		throw error(publicErr.status, publicErr.message);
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
