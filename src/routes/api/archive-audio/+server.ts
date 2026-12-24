import { error } from '@sveltejs/kit';
import { resolveArchiveMp3Url } from '$lib/server/archive/great78';
import type { RequestHandler } from './$types';

export const _UPSTREAM_HEADERS_TIMEOUT_MS = 15_000;

const VALID_ID_RE = /^[a-zA-Z0-9_.-]+$/;
const VALID_RANGE_RE = /^bytes=(\d+-\d*|-\d+)$/;
const VALID_CONTENT_LENGTH_RE = /^\d+$/;
const VALID_CONTENT_RANGE_RE = /^bytes (?:\d+-\d+|\*)\/(?:\d+|\*)$/;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;
const MAX_AUDIO_BYTES = 25 * 1024 * 1024; // 25 MiB

const ALLOWED_AUDIO_MIME_TYPES = new Set([
	'audio/mpeg',
	'audio/mp3',
	'audio/ogg',
	'audio/wav',
	'audio/mp4'
]);

function isValidArchiveIdentifier(id: string | undefined): id is string {
	if (!id || !VALID_ID_RE.test(id)) return false;
	if (id === '.' || id === '..' || id.includes('..')) return false;
	return true;
}

function isAllowedArchiveUrl(url: URL): boolean {
	if (url.protocol !== 'https:') return false;
	if (url.username || url.password) return false;
	const host = url.hostname.toLowerCase();
	return host === 'archive.org' || host.endsWith('.archive.org');
}

function parseAllowedAudioContentType(headerValue: string | null): string | null {
	if (!headerValue) return null;
	const mimeType = headerValue.split(';', 1)[0]?.trim().toLowerCase() ?? '';
	return ALLOWED_AUDIO_MIME_TYPES.has(mimeType) ? mimeType : null;
}

function limitStreamBytes(
	body: ReadableStream<Uint8Array>,
	maxBytes: number
): ReadableStream<Uint8Array> {
	let streamedBytes = 0;
	const limiter = new TransformStream<Uint8Array, Uint8Array>({
		transform(chunk, controller) {
			streamedBytes += chunk.byteLength;
			if (streamedBytes > maxBytes) {
				controller.error(new Error('Upstream audio stream exceeded maximum allowed size'));
				return;
			}
			controller.enqueue(chunk);
		}
	});
	return body.pipeThrough(limiter);
}

async function fetchArchiveWithSafeRedirects(
	initialUrl: string,
	headers: Record<string, string>,
	signal: AbortSignal
): Promise<Response> {
	let currentUrl = new URL(initialUrl);
	if (!isAllowedArchiveUrl(currentUrl)) {
		throw error(502, 'Disallowed upstream archive URL');
	}

	for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
		const response = await fetch(currentUrl.toString(), {
			headers,
			redirect: 'manual',
			signal
		});

		if (!REDIRECT_STATUSES.has(response.status)) {
			return response;
		}

		await response.body?.cancel();

		if (redirects === MAX_REDIRECTS) {
			throw error(502, 'Too many redirects from Internet Archive');
		}

		const location = response.headers.get('location');
		if (!location) {
			throw error(502, 'Internet Archive redirect missing Location header');
		}

		let nextUrl: URL;
		try {
			nextUrl = new URL(location, currentUrl);
		} catch {
			throw error(502, 'Invalid redirect URL from Internet Archive');
		}

		if (!isAllowedArchiveUrl(nextUrl)) {
			throw error(502, 'Disallowed redirect target from Internet Archive');
		}

		currentUrl = nextUrl;
	}

	throw error(502, 'Too many redirects from Internet Archive');
}

export const GET: RequestHandler = async ({ url, request }) => {
	const id = url.searchParams.get('id')?.trim();
	if (!isValidArchiveIdentifier(id)) {
		throw error(400, 'Invalid Internet Archive identifier');
	}

	const mp3Url = await resolveArchiveMp3Url(id);
	if (!mp3Url) {
		throw error(404, 'No MP3 derivative found for this Great 78 Project item');
	}

	const headers: Record<string, string> = {
		'User-Agent': 'CenturyRadio/1.0'
	};
	const rawRange = request.headers.get('range')?.trim();
	if (rawRange && VALID_RANGE_RE.test(rawRange)) {
		headers['Range'] = rawRange;
	}

	const controller = new AbortController();
	const onClientAbort = () => controller.abort(request.signal?.reason);

	if (request.signal?.aborted) {
		controller.abort(request.signal.reason);
	} else {
		request.signal?.addEventListener('abort', onClientAbort, { once: true });
	}

	const headerTimer = setTimeout(() => {
		controller.abort(new DOMException('Internet Archive response headers timed out', 'TimeoutError'));
	}, _UPSTREAM_HEADERS_TIMEOUT_MS);

	try {
		const upstream = await fetchArchiveWithSafeRedirects(
			mp3Url,
			headers,
			controller.signal
		);
		clearTimeout(headerTimer);

		if (!upstream.ok && upstream.status !== 206) {
			await upstream.body?.cancel();
			request.signal?.removeEventListener('abort', onClientAbort);
			throw error(502, `Internet Archive returned ${upstream.status}`);
		}

		const validatedContentType = parseAllowedAudioContentType(
			upstream.headers.get('content-type')
		);
		if (!validatedContentType) {
			await upstream.body?.cancel();
			throw error(502, 'Internet Archive returned non-audio content type');
		}

		const contentLengthHeader = upstream.headers.get('content-length')?.trim();
		let validatedContentLength: string | null = null;
		if (contentLengthHeader && VALID_CONTENT_LENGTH_RE.test(contentLengthHeader)) {
			const parsedLength = Number(contentLengthHeader);
			if (!Number.isSafeInteger(parsedLength) || parsedLength > MAX_AUDIO_BYTES) {
				await upstream.body?.cancel();
				throw error(502, 'Internet Archive audio response exceeds size limit');
			}
			validatedContentLength = contentLengthHeader;
		}

		const acceptRangesHeader = upstream.headers.get('accept-ranges')?.trim().toLowerCase();
		const acceptRanges =
			acceptRangesHeader === 'bytes' || acceptRangesHeader === 'none'
				? acceptRangesHeader
				: 'bytes';

		const resHeaders = new Headers({
			'Content-Type': validatedContentType,
			'Cache-Control': 'public, max-age=86400',
			'Accept-Ranges': acceptRanges,
			'X-Content-Type-Options': 'nosniff'
		});
		if (validatedContentLength) {
			resHeaders.set('Content-Length', validatedContentLength);
		}
		const contentRange = upstream.headers.get('content-range')?.trim();
		if (contentRange && VALID_CONTENT_RANGE_RE.test(contentRange)) {
			resHeaders.set('Content-Range', contentRange);
		}

		const body = upstream.body ? limitStreamBytes(upstream.body, MAX_AUDIO_BYTES) : null;

		return new Response(body, {
			status: upstream.status,
			headers: resHeaders
		});
	} catch (err) {
		clearTimeout(headerTimer);
		request.signal?.removeEventListener('abort', onClientAbort);
		if (err && typeof err === 'object' && 'status' in err) throw err;
		throw error(503, 'Internet Archive audio stream unavailable');
	}
};
