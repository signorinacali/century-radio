import { env } from '$env/dynamic/private';
import { BlobNotFoundError, get, head, list, put } from '@vercel/blob';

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
	| {
			kind: 'bytes';
			bytes: Uint8Array;
			status?: 200 | 206;
			contentLength?: number;
			totalSize?: number;
			contentRange?: string;
	  }
	| {
			kind: 'stream';
			stream: ReadableStream<Uint8Array>;
			status?: 200 | 206;
			contentLength?: number;
			totalSize?: number;
			contentRange?: string;
	  }
	| {
			kind: 'range_not_satisfiable';
			totalSize?: number;
	  };

const VALID_RANGE_RE = /^bytes=(\d+-\d*|-\d+)$/;
const VALID_CONTENT_LENGTH_RE = /^\d+$/;
const VALID_CONTENT_RANGE_RE = /^bytes (\d+)-(\d+)\/(\d+|\*)$/;

export type ParsedByteRange =
	| { ok: true; kind: 'range'; start: number; end: number | null; normalized: string }
	| { ok: true; kind: 'suffix'; suffixLength: number; normalized: string }
	| { ok: false; reason: 'malformed' | 'unsatisfiable' };

/**
 * Validates and parses a single HTTP Range header (`bytes=start-end`, `bytes=start-`, or `bytes=-suffix`).
 * Multi-range and non-byte specs are rejected as malformed.
 */
export function parseByteRangeHeader(rawRange: string): ParsedByteRange {
	const trimmed = rawRange.trim();
	const match = VALID_RANGE_RE.exec(trimmed);
	if (!match) {
		return { ok: false, reason: 'malformed' };
	}
	const spec = match[1];
	if (spec.startsWith('-')) {
		const suffixLength = Number(spec.slice(1));
		if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
			return { ok: false, reason: 'unsatisfiable' };
		}
		return { ok: true, kind: 'suffix', suffixLength, normalized: `bytes=-${suffixLength}` };
	}
	const [startStr, endStr] = spec.split('-');
	const start = Number(startStr);
	if (!Number.isSafeInteger(start) || start < 0) {
		return { ok: false, reason: 'malformed' };
	}
	if (!endStr) {
		return { ok: true, kind: 'range', start, end: null, normalized: `bytes=${start}-` };
	}
	const end = Number(endStr);
	if (!Number.isSafeInteger(end) || end < 0) {
		return { ok: false, reason: 'malformed' };
	}
	if (start > end) {
		return { ok: false, reason: 'unsatisfiable' };
	}
	return { ok: true, kind: 'range', start, end, normalized: `bytes=${start}-${end}` };
}

export type ByteSliceResult =
	| { ok: true; bytes: Uint8Array; start: number; end: number; totalSize: number; contentRange: string }
	| { ok: false; totalSize: number };

/**
 * Slices a Uint8Array using a validated ParsedByteRange (zero-copy via subarray).
 */
export function sliceBytesForRange(
	bytes: Uint8Array,
	parsed: Extract<ParsedByteRange, { ok: true }>
): ByteSliceResult {
	const totalSize = bytes.byteLength;
	if (totalSize <= 0) {
		return { ok: false, totalSize: 0 };
	}
	if (parsed.kind === 'suffix') {
		const start = Math.max(0, totalSize - parsed.suffixLength);
		const end = totalSize - 1;
		return {
			ok: true,
			bytes: bytes.subarray(start, end + 1),
			start,
			end,
			totalSize,
			contentRange: `bytes ${start}-${end}/${totalSize}`
		};
	}
	if (parsed.start >= totalSize) {
		return { ok: false, totalSize };
	}
	const end = parsed.end === null ? totalSize - 1 : Math.min(parsed.end, totalSize - 1);
	if (parsed.start > end) {
		return { ok: false, totalSize };
	}
	return {
		ok: true,
		bytes: bytes.subarray(parsed.start, end + 1),
		start: parsed.start,
		end,
		totalSize,
		contentRange: `bytes ${parsed.start}-${end}/${totalSize}`
	};
}

function parseContentLengthValue(value: string | null | undefined): number | undefined {
	const trimmed = value?.trim();
	if (!trimmed || !VALID_CONTENT_LENGTH_RE.test(trimmed)) return undefined;
	const n = Number(trimmed);
	return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

function parseTotalSizeFromContentRange(contentRange: string): number | undefined {
	const match = VALID_CONTENT_RANGE_RE.exec(contentRange);
	if (!match || match[3] === '*') return undefined;
	const n = Number(match[3]);
	return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

function isRangeNotSatisfiableError(err: unknown): boolean {
	if (!err || typeof err !== 'object') return false;
	const msg = err instanceof Error ? err.message : String(err);
	return /\b416\b/.test(msg);
}

/** Last blob-store error message, for diagnostics (Hobby plan retains no runtime logs). */
export let lastBlobError: string | null = null;
export function getLastBlobError(): string | null {
	return lastBlobError;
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

	try {
		await put(key, text, {
			access: 'private',
			contentType: 'application/json',
			addRandomSuffix: false,
			allowOverwrite: true,
			token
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

export async function getCachedAudioStream(
	key: string,
	options?: { range?: string }
): Promise<CachedAudioStream | null> {
	assertSafeBlobKey(key);
	const rawRange = options?.range?.trim();
	let parsedRange: Extract<ParsedByteRange, { ok: true }> | null = null;
	if (rawRange) {
		const parsed = parseByteRangeHeader(rawRange);
		if (!parsed.ok) {
			return parsed.reason === 'unsatisfiable' ? { kind: 'range_not_satisfiable' } : null;
		}
		parsedRange = parsed;
	}

	const mem = memoryBinaryCache.get(key);
	if (mem) {
		if (!parsedRange) {
			return { kind: 'bytes', bytes: mem };
		}
		const sliced = sliceBytesForRange(mem, parsedRange);
		if (!sliced.ok) {
			return { kind: 'range_not_satisfiable', totalSize: sliced.totalSize };
		}
		return {
			kind: 'bytes',
			bytes: sliced.bytes,
			status: 206,
			contentLength: sliced.bytes.byteLength,
			totalSize: sliced.totalSize,
			contentRange: sliced.contentRange
		};
	}
	const token = getBlobToken();
	if (!token) return null;

	try {
		const result = await get(key, {
			access: 'private',
			token,
			abortSignal: AbortSignal.timeout(30000),
			...(parsedRange ? { headers: { Range: parsedRange.normalized } } : {})
		});
		if (!result || !result.stream) return null;

		const rawContentRange = result.headers?.get('content-range')?.trim();
		const contentRange =
			rawContentRange && VALID_CONTENT_RANGE_RE.test(rawContentRange) ? rawContentRange : undefined;

		const blobSize =
			typeof result.blob?.size === 'number' && Number.isSafeInteger(result.blob.size) && result.blob.size >= 0
				? result.blob.size
				: undefined;
		const headerContentLength = parseContentLengthValue(result.headers?.get('content-length'));
		const contentLength = headerContentLength ?? blobSize;
		const totalSize = contentRange ? parseTotalSizeFromContentRange(contentRange) : contentLength;
		const status: 200 | 206 = contentRange ? 206 : 200;

		return {
			kind: 'stream',
			stream: result.stream,
			status,
			...(contentLength !== undefined ? { contentLength } : {}),
			...(totalSize !== undefined ? { totalSize } : {}),
			...(contentRange ? { contentRange } : {})
		};
	} catch (err) {
		if (parsedRange && isRangeNotSatisfiableError(err)) {
			return { kind: 'range_not_satisfiable' };
		}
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

	try {
		await put(key, toZeroCopyBuffer(bytes), {
			access: 'private',
			contentType,
			addRandomSuffix: false,
			allowOverwrite: true,
			token
		});
	} catch (err) {
		lastBlobError = err instanceof Error ? err.message : String(err);
		// Non-fatal
	}
}
