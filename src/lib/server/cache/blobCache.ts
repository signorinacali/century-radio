import { env } from '$env/dynamic/private';
import { BlobNotFoundError, get, head, list, put } from '@vercel/blob';
import { waitUntil } from '@vercel/functions';

interface LruEntry<V> {
	value: V;
	bytes: number;
}

/**
 * Lightweight LRU cache bounded by both entry count and total byte budget.
 * Relies on JS Map insertion order (oldest = first key, newest = last key).
 */
export class BoundedLruCache<V> {
	private readonly map = new Map<string, LruEntry<V>>();
	private totalBytes = 0;

	constructor(
		readonly maxEntries: number,
		readonly maxBytes: number
	) {}

	get size(): number {
		return this.map.size;
	}

	get byteLength(): number {
		return this.totalBytes;
	}

	has(key: string): boolean {
		return this.map.has(key);
	}

	get(key: string): V | undefined {
		const entry = this.map.get(key);
		if (!entry) return undefined;
		// Refresh recency by moving key to the end of the Map
		this.map.delete(key);
		this.map.set(key, entry);
		return entry.value;
	}

	set(key: string, value: V, bytes: number): boolean {
		const entryBytes = Math.max(0, bytes);
		const existing = this.map.get(key);
		if (existing) {
			this.totalBytes -= existing.bytes;
			this.map.delete(key);
		}

		if (this.maxEntries <= 0 || entryBytes > this.maxBytes) {
			return false;
		}

		while (
			this.map.size >= this.maxEntries ||
			(this.totalBytes + entryBytes > this.maxBytes && this.map.size > 0)
		) {
			const oldestKey = this.map.keys().next().value;
			if (oldestKey === undefined) break;
			const oldest = this.map.get(oldestKey);
			if (oldest) {
				this.totalBytes -= oldest.bytes;
			}
			this.map.delete(oldestKey);
		}

		this.map.set(key, { value, bytes: entryBytes });
		this.totalBytes += entryBytes;
		return true;
	}

	delete(key: string): boolean {
		const existing = this.map.get(key);
		if (!existing) return false;
		this.totalBytes -= existing.bytes;
		this.map.delete(key);
		return true;
	}

	clear(): void {
		this.map.clear();
		this.totalBytes = 0;
	}

	keys(): IterableIterator<string> {
		return this.map.keys();
	}
}

export const MEMORY_JSON_MAX_ENTRIES = 100;
export const MEMORY_JSON_MAX_BYTES = 8 * 1024 * 1024; // 8 MiB
export const MEMORY_BINARY_MAX_ENTRIES = 24;
export const MEMORY_BINARY_MAX_BYTES = 16 * 1024 * 1024; // 16 MiB

const memoryJsonCache = new BoundedLruCache<unknown>(MEMORY_JSON_MAX_ENTRIES, MEMORY_JSON_MAX_BYTES);
const memoryBinaryCache = new BoundedLruCache<Uint8Array>(
	MEMORY_BINARY_MAX_ENTRIES,
	MEMORY_BINARY_MAX_BYTES
);

export function clearMemoryCaches(): void {
	memoryJsonCache.clear();
	memoryBinaryCache.clear();
}

export type CachedAudioStream =
	| { kind: 'bytes'; bytes: Uint8Array }
	| { kind: 'stream'; stream: ReadableStream<Uint8Array> };

export const BLOB_PUT_TIMEOUT_MS = 15000;

/** Last blob-store error message, for diagnostics (Hobby plan retains no runtime logs). */
export let lastBlobError: string | null = null;
export function getLastBlobError(): string | null {
	return lastBlobError;
}

const pendingBlobWrites = new Set<Promise<void>>();

/**
 * Schedules a remote Vercel Blob write off the live response path, registers it
 * with Vercel's `waitUntil` lifecycle hook (with safe fallback outside Vercel),
 * and records any rejection in `lastBlobError` without unhandled rejections.
 */
function scheduleBlobWrite(operation: () => Promise<unknown>): void {
	let rawPromise: Promise<unknown>;
	try {
		rawPromise = Promise.resolve(operation());
	} catch (err) {
		lastBlobError = err instanceof Error ? err.message : String(err);
		return;
	}

	const tracked: Promise<void> = rawPromise
		.then(
			() => undefined,
			(err) => {
				lastBlobError = err instanceof Error ? err.message : String(err);
				// Non-fatal: in-memory cache still holds the payload for this instance
			}
		)
		.finally(() => {
			pendingBlobWrites.delete(tracked);
		});

	pendingBlobWrites.add(tracked);
	try {
		waitUntil(tracked);
	} catch {
		// Safe fallback when no Vercel request context exists (local dev / Vitest)
	}
}

/**
 * Waits for all currently tracked background Blob uploads to settle.
 * Accepts an optional `timeoutMs` budget so cron handlers can bound flushing
 * against their remaining invocation deadline.
 */
export async function flushPendingBlobWrites(timeoutMs?: number): Promise<void> {
	if (pendingBlobWrites.size === 0) return;
	if (timeoutMs !== undefined && timeoutMs <= 0) return;

	if (timeoutMs === undefined || !Number.isFinite(timeoutMs)) {
		while (pendingBlobWrites.size > 0) {
			await Promise.allSettled(Array.from(pendingBlobWrites));
		}
		return;
	}

	const allSettled = Promise.allSettled(Array.from(pendingBlobWrites)).then(() => undefined);
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		await Promise.race([
			allSettled,
			new Promise<void>((resolve) => {
				timer = setTimeout(resolve, timeoutMs);
			})
		]);
	} finally {
		if (timer !== undefined) {
			clearTimeout(timer);
		}
	}
}

function getBlobToken(): string | undefined {
	return env.BLOB_READ_WRITE_TOKEN?.trim() || process.env.BLOB_READ_WRITE_TOKEN?.trim() || undefined;
}

export function hasBlobToken(): boolean {
	return Boolean(getBlobToken());
}

function toZeroCopyBuffer(bytes: Uint8Array): Buffer {
	return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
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
	if (mem !== undefined) {
		return mem as T;
	}
	const token = getBlobToken();
	if (!token) return null;

	try {
		// Private store: get() attaches the read-write token, head()+plain fetch gets 403.
		const result = await get(key, {
			access: 'private',
			token,
			abortSignal: AbortSignal.timeout(30000)
		});
		if (!result || !result.stream) return null;
		const text = await new Response(result.stream).text();
		const parsed = JSON.parse(text) as T;
		memoryJsonCache.set(key, parsed, Buffer.byteLength(text, 'utf8'));
		return parsed;
	} catch (err) {
		lastBlobError = err instanceof Error ? err.message : String(err);
		return null;
	}
}

export async function setCachedJson<T>(key: string, value: T): Promise<void> {
	assertSafeBlobKey(key);
	const text = JSON.stringify(value);
	if (text === undefined) return;
	memoryJsonCache.set(key, value, Buffer.byteLength(text, 'utf8'));
	const token = getBlobToken();
	if (!token) return;

	scheduleBlobWrite(() =>
		put(key, text, {
			access: 'private',
			contentType: 'application/json',
			addRandomSuffix: false,
			allowOverwrite: true,
			token,
			abortSignal: AbortSignal.timeout(BLOB_PUT_TIMEOUT_MS)
		})
	);
}

export async function getCachedAudio(key: string): Promise<Uint8Array | null> {
	assertSafeBlobKey(key);
	const mem = memoryBinaryCache.get(key);
	if (mem) return mem;
	const token = getBlobToken();
	if (!token) return null;

	try {
		// Private store: get() attaches the read-write token, head()+plain fetch gets 403.
		const result = await get(key, {
			access: 'private',
			token,
			abortSignal: AbortSignal.timeout(30000)
		});
		if (!result || !result.stream) return null;
		const bytes = new Uint8Array(await new Response(result.stream).arrayBuffer());
		memoryBinaryCache.set(key, bytes, bytes.byteLength);
		return bytes;
	} catch (err) {
		lastBlobError = err instanceof Error ? err.message : String(err);
		return null;
	}
}

export async function getCachedAudioStream(key: string): Promise<CachedAudioStream | null> {
	assertSafeBlobKey(key);
	const mem = memoryBinaryCache.get(key);
	if (mem) {
		return { kind: 'bytes', bytes: mem };
	}
	const token = getBlobToken();
	if (!token) return null;

	try {
		const result = await get(key, {
			access: 'private',
			token,
			abortSignal: AbortSignal.timeout(30000)
		});
		if (!result || !result.stream) return null;
		return { kind: 'stream', stream: result.stream };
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
	const token = getBlobToken();
	if (!token) return keys;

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

export async function hasCachedBlob(key: string): Promise<boolean> {
	assertSafeBlobKey(key);
	if (memoryBinaryCache.has(key)) return true;
	const token = getBlobToken();
	if (!token) return false;

	try {
		await head(key, {
			token,
			abortSignal: AbortSignal.timeout(30000)
		});
		return true;
	} catch (err) {
		if (err instanceof BlobNotFoundError || (err instanceof Error && err.name === 'BlobNotFoundError')) {
			return false;
		}
		lastBlobError = err instanceof Error ? err.message : String(err);
		return false;
	}
}

export async function setCachedAudio(key: string, bytes: Uint8Array, contentType = 'audio/mpeg'): Promise<void> {
	assertSafeBlobKey(key);
	memoryBinaryCache.set(key, bytes, bytes.byteLength);
	const token = getBlobToken();
	if (!token) return;

	scheduleBlobWrite(() =>
		put(key, toZeroCopyBuffer(bytes), {
			access: 'private',
			contentType,
			addRandomSuffix: false,
			allowOverwrite: true,
			token,
			abortSignal: AbortSignal.timeout(BLOB_PUT_TIMEOUT_MS)
		})
	);
}
