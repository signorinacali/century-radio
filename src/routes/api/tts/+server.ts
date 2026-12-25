import type { Config } from '@sveltejs/adapter-vercel';
import { error } from '@sveltejs/kit';
import { isValidIsoDate, normalizeStationId } from '$lib/server/broadcastService';
import { parseByteRangeHeader } from '$lib/server/cache/blobCache';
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

	const rawRange = request?.headers?.get('range')?.trim() ?? null;
	let validatedRange: string | undefined;
	if (rawRange !== null && rawRange.length > 0) {
		const parsed = parseByteRangeHeader(rawRange);
		if (!parsed.ok) {
			if (parsed.reason === 'unsatisfiable') {
				return new Response(null, {
					status: 416,
					headers: {
						'Accept-Ranges': 'bytes',
						'Content-Range': 'bytes */*'
					}
				});
			}
			throw error(400, 'Invalid Range header');
		}
		validatedRange = parsed.normalized;
	}

	const result = await resolveTtsAudio(
		{ date, stationId, segmentId, part },
		validatedRange ? { range: validatedRange } : undefined
	);
	if (!result.ok) {
		if (result.status === 416) {
			const contentRange =
				result.totalSize !== undefined ? `bytes */${result.totalSize}` : 'bytes */*';
			return new Response(null, {
				status: 416,
				headers: {
					'Accept-Ranges': 'bytes',
					'Content-Range': contentRange
				}
			});
		}
		throw error(result.status, result.error);
	}

	const body: BodyInit = result.stream
		? result.stream
		: Buffer.from(result.bytes.buffer as ArrayBuffer, result.bytes.byteOffset, result.bytes.byteLength);

	const headers = new Headers({
		'Content-Type': 'audio/mpeg',
		'Cache-Control': 'public, max-age=86400, immutable',
		'Accept-Ranges': 'bytes',
		'X-Content-Type-Options': 'nosniff'
	});

	const contentLength =
		result.contentLength ?? (result.bytes ? result.bytes.byteLength : undefined);
	if (contentLength !== undefined) {
		headers.set('Content-Length', String(contentLength));
	}
	if (result.contentRange) {
		headers.set('Content-Range', result.contentRange);
	}

	const status = result.status ?? (result.contentRange ? 206 : 200);

	return new Response(body, {
		status,
		headers
	});
};
