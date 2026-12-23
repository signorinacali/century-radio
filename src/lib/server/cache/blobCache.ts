import { env } from '$env/dynamic/private';
import { get, put } from '@vercel/blob';

const memoryJsonCache = new Map<string, string>();
const memoryBinaryCache = new Map<string, Uint8Array>();

/** Last blob-store error message, for diagnostics (Hobby plan retains no runtime logs). */
export let lastBlobError: string | null = null;
export function getLastBlobError(): string | null {
	return lastBlobError;
}

export function hasBlobToken(): boolean {
	return Boolean(env.BLOB_READ_WRITE_TOKEN?.trim() || process.env.BLOB_READ_WRITE_TOKEN?.trim());
}

const UNSAFE_BLOB_KEY_CHARS_RE = /[\\?#%\s\x00-\x1f\x7f]/;

/**
 * Ensures a Blob cache key is a clean relative path without traversal,
 * URL query/fragment/encoding characters, whitespace, or control characters.
 */
export function assertSafeBlobKey(key: string): void {
	if (typeof key !== 'string' || key.length === 0) {
		throw new Error('Blob cache key must be a non-empty string');
	}
	if (key.startsWith('/') || key.endsWith('/')) {
		throw new Error('Blob cache key must not start or end with a slash');
	}
	if (UNSAFE_BLOB_KEY_CHARS_RE.test(key)) {
		throw new Error('Blob cache key contains disallowed characters');
	}
	for (const segment of key.split('/')) {
		if (segment.length === 0 || segment === '.' || segment === '..') {
			throw new Error('Blob cache key contains invalid path segment');
		}
	}
}

export async function getCachedJson<T>(key: string): Promise<T | null> {
	assertSafeBlobKey(key);
	const mem = memoryJsonCache.get(key);
	if (mem) {
		return JSON.parse(mem) as T;
	}
	if (!hasBlobToken()) return null;

	try {
		// Private store: get() attaches the read-write token, head()+plain fetch gets 403.
		const result = await get(key, {
			access: 'private',
			token: env.BLOB_READ_WRITE_TOKEN,
			abortSignal: AbortSignal.timeout(30000)
		});
		if (!result) return null;
		const text = await new Response(result.stream).text();
		memoryJsonCache.set(key, text);
		return JSON.parse(text) as T;
	} catch (err) {
		lastBlobError = err instanceof Error ? err.message : String(err);
		return null;
	}
}

export async function setCachedJson<T>(key: string, value: T): Promise<void> {
	assertSafeBlobKey(key);
	const text = JSON.stringify(value);
	memoryJsonCache.set(key, text);
	if (!hasBlobToken()) return;

	try {
		await put(key, text, {
			access: 'private',
			contentType: 'application/json',
			addRandomSuffix: false,
			allowOverwrite: true,
			token: env.BLOB_READ_WRITE_TOKEN
		});
	} catch (err) {
		lastBlobError = err instanceof Error ? err.message : String(err);
		// Non-fatal: in-memory cache still holds the payload for this instance
	}
}

export async function getCachedAudio(key: string): Promise<Uint8Array | null> {
	assertSafeBlobKey(key);
	const mem = memoryBinaryCache.get(key);
	if (mem) return mem;
	if (!hasBlobToken()) return null;

	try {
		// Private store: get() attaches the read-write token, head()+plain fetch gets 403.
		const result = await get(key, {
			access: 'private',
			token: env.BLOB_READ_WRITE_TOKEN,
			abortSignal: AbortSignal.timeout(30000)
		});
		if (!result) return null;
		const bytes = new Uint8Array(await new Response(result.stream).arrayBuffer());
		memoryBinaryCache.set(key, bytes);
		return bytes;
	} catch (err) {
		lastBlobError = err instanceof Error ? err.message : String(err);
		return null;
	}
}

export async function setCachedAudio(key: string, bytes: Uint8Array, contentType = 'audio/mpeg'): Promise<void> {
	assertSafeBlobKey(key);
	memoryBinaryCache.set(key, bytes);
	if (!hasBlobToken()) return;

	try {
		await put(key, Buffer.from(bytes), {
			access: 'private',
			contentType,
			addRandomSuffix: false,
			allowOverwrite: true,
			token: env.BLOB_READ_WRITE_TOKEN
		});
	} catch (err) {
		lastBlobError = err instanceof Error ? err.message : String(err);
		// Non-fatal
	}
}
