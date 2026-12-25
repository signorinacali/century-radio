import { getCachedJson, setCachedJson } from '$lib/server/cache/blobCache';
import { ingestHistoricalFacts } from '$lib/server/history/ingest';
import { generateBroadcastDay } from '$lib/server/llm/scriptGenerator';
import type { BroadcastDay, StationId } from '$lib/types/broadcast';

const inFlightBroadcasts = new Map<string, Promise<BroadcastDay>>();

export const MIN_BROADCAST_YEAR = 1900;
export const MAX_BROADCAST_YEAR = 1939;

export function isValidIsoDate(value: string): boolean {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	if (!match) return false;

	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	if (year < MIN_BROADCAST_YEAR || year > MAX_BROADCAST_YEAR) return false;
	if (month < 1 || month > 12 || day < 1 || day > 31) return false;

	const d = new Date(Date.UTC(year, month - 1, day));
	return (
		d.getUTCFullYear() === year &&
		d.getUTCMonth() === month - 1 &&
		d.getUTCDate() === day
	);
}

export function normalizeStationId(value: string | null | undefined): StationId {
	if (value === 'wgn' || value === '2lo') return value;
	return 'wcrn';
}

export function buildBroadcastCacheKey(isoDate: string, stationId: StationId = 'wcrn'): string {
	return `broadcasts/${normalizeStationId(stationId)}/${isoDate}.v3.json`;
}

const DEFAULT_BROADCAST_BUDGET_MS = 48000;

export interface GetOrCreateBroadcastOptions {
	deadlineAt?: number;
}

export async function getOrCreateBroadcastDay(
	isoDate: string,
	stationId: StationId = 'wcrn',
	options?: GetOrCreateBroadcastOptions
): Promise<BroadcastDay> {
	const station = normalizeStationId(stationId);
	const cacheKey = buildBroadcastCacheKey(isoDate, station);
	const cached = await getCachedJson<BroadcastDay>(cacheKey);
	if (cached) {
		return cached;
	}

	const existing = inFlightBroadcasts.get(cacheKey);
	if (existing) {
		return existing;
	}

	const deadlineAt = options?.deadlineAt ?? Date.now() + DEFAULT_BROADCAST_BUDGET_MS;

	const job = (async () => {
		const facts = await ingestHistoricalFacts(isoDate);
		const broadcast = await generateBroadcastDay(isoDate, facts, station, { deadlineAt });
		await setCachedJson(cacheKey, broadcast);
		return broadcast;
	})().finally(() => {
		inFlightBroadcasts.delete(cacheKey);
	});

	inFlightBroadcasts.set(cacheKey, job);
	return job;
}
