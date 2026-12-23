import { env } from '$env/dynamic/private';
import { get, put } from '@vercel/blob';

export const MAX_MEMORY_JSON_ENTRIES = 200;
export const MAX_MEMORY_BINARY_ENTRIES = 50;

const memoryJsonCache = new Map<string, string>();
const memoryBinaryCache = new Map<string, Uint8Array>();

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

export function isValidCacheKey(key: string): boolean {
	if (!key || key.length > 512) return false;
	if (key.startsWith('/') || key.endsWith('/')) return false;
	if (key.includes('\\') || key.includes('..')) return false;
	if (CONTROL_CHAR_RE.test(key)) return false;
	const segments = key.split('/');
	if (segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')) {
		return false;
	}
	return true;
}

function assertValidCacheKey(key: string): void {
	if (!isValidCacheKey(key)) {
		throw new Error('Invalid cache key');
	}
}

function setBoundedEntry<V>(cache: Map<string, V>, key: string, value: V, maxEntries: number): void {
	if (cache.has(key)) {
		cache.delete(key);
	}
	cache.set(key, value);
	while (cache.size > maxEntries) {
		const oldestKey = cache.keys().next().value;
		if (oldestKey === undefined) break;
		cache.delete(oldestKey);
	}
}

/** Last blob-store error message, for diagnostics (Hobby plan retains no runtime logs). */
export let lastBlobError: string | null = null;
export function getLastBlobError(): string | null {
	return lastBlobError;
}

export function hasBlobToken(): boolean {
	return Boolean(env.BLOB_READ_WRITE_TOKEN?.trim() || process.env.BLOB_READ_WRITE_TOKEN?.trim());
}

export async function getCachedJson<T>(key: string): Promise<T | null> {
	assertValidCacheKey(key);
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
		setBoundedEntry(memoryJsonCache, key, text, MAX_MEMORY_JSON_ENTRIES);
		return JSON.parse(text) as T;
	} catch (err) {
		lastBlobError = err instanceof Error ? err.message : String(err);
		return null;
	}
}

export async function setCachedJson<T>(key: string, value: T): Promise<void> {
	assertValidCacheKey(key);
	const text = JSON.stringify(value);
	setBoundedEntry(memoryJsonCache, key, text, MAX_MEMORY_JSON_ENTRIES);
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
	assertValidCacheKey(key);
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
		setBoundedEntry(memoryBinaryCache, key, bytes, MAX_MEMORY_BINARY_ENTRIES);
		return bytes;
	} catch (err) {
		lastBlobError = err instanceof Error ? err.message : String(err);
		return null;
	}
}

export async function setCachedAudio(key: string, bytes: Uint8Array, contentType = 'audio/mpeg'): Promise<void> {
	assertValidCacheKey(key);
	setBoundedEntry(memoryBinaryCache, key, bytes, MAX_MEMORY_BINARY_ENTRIES);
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
