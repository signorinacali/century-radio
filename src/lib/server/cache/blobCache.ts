import { env } from '$env/dynamic/private';
import { head, put } from '@vercel/blob';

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

export async function getCachedJson<T>(key: string): Promise<T | null> {
	const mem = memoryJsonCache.get(key);
	if (mem) {
		return JSON.parse(mem) as T;
	}
	if (!hasBlobToken()) return null;

	try {
		const meta = await head(key, { token: env.BLOB_READ_WRITE_TOKEN });
		// Private stores: only the signed downloadUrl is fetchable without auth headers.
		const res = await fetch(meta.downloadUrl ?? meta.url, { signal: AbortSignal.timeout(30000) });
		if (!res.ok) { lastBlobError = `blob fetch HTTP ${res.status} for ${key}`; return null; }
		const text = await res.text();
		memoryJsonCache.set(key, text);
		return JSON.parse(text) as T;
	} catch (err) {
		lastBlobError = err instanceof Error ? err.message : String(err);
		return null;
	}
}

export async function setCachedJson<T>(key: string, value: T): Promise<void> {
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
	const mem = memoryBinaryCache.get(key);
	if (mem) return mem;
	if (!hasBlobToken()) return null;

	try {
		const meta = await head(key, { token: env.BLOB_READ_WRITE_TOKEN });
		// Private stores: only the signed downloadUrl is fetchable without auth headers.
		const res = await fetch(meta.downloadUrl ?? meta.url, { signal: AbortSignal.timeout(30000) });
		if (!res.ok) { lastBlobError = `blob fetch HTTP ${res.status} for ${key}`; return null; }
		const bytes = new Uint8Array(await res.arrayBuffer());
		memoryBinaryCache.set(key, bytes);
		return bytes;
	} catch (err) {
		lastBlobError = err instanceof Error ? err.message : String(err);
		return null;
	}
}

export async function setCachedAudio(key: string, bytes: Uint8Array, contentType = 'audio/mpeg'): Promise<void> {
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
