import { env } from '$env/dynamic/private';
import { get, list, put } from '@vercel/blob';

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

export async function listCachedAudioKeys(prefix: string): Promise<Set<string>> {
	const keys = new Set<string>();
	for (const key of memoryBinaryCache.keys()) {
		if (key.startsWith(prefix)) {
			keys.add(key);
		}
	}
	if (!hasBlobToken()) return keys;

	const token = env.BLOB_READ_WRITE_TOKEN?.trim() || process.env.BLOB_READ_WRITE_TOKEN?.trim();

	try {
		let cursor: string | undefined;
		do {
			const page = await list({
				prefix,
				cursor,
				token,
				abortSignal: AbortSignal.timeout(30000)
			});
			for (const blob of page.blobs) {
				keys.add(blob.pathname);
			}
			cursor = page.hasMore ? page.cursor : undefined;
		} while (cursor);
	} catch (err) {
		lastBlobError = err instanceof Error ? err.message : String(err);
	}

	return keys;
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
