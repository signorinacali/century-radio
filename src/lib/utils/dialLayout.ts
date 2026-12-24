import { AM_MAX_KHZ, AM_MIN_KHZ } from '../physics/dialPhysics';
import type { StationPreset } from '../types/broadcast';

export const VERNIER_SCALE_TICKS = [550, 700, 850, 1000, 1150, 1300, 1450, 1600] as const;
export const VERNIER_ANCHOR_TICKS = new Set<number>([550, 1000, 1600]);
export const STAGGER_THRESHOLD_PERCENT = 6;

export interface DialStationMarker {
	station: StationPreset;
	positionPercent: number;
	staggered: boolean;
}

export function frequencyToPercent(frequencyKHz: number): number {
	return ((frequencyKHz - AM_MIN_KHZ) / (AM_MAX_KHZ - AM_MIN_KHZ)) * 100;
}

/**
 * Computes horizontal dial positions across the AM band and staggers any adjacent
 * station label within `thresholdPercent` of the previous primary-row label onto a
 * lower sub-row so labels never collide on wide Vernier dials.
 */
export function computeDialStationMarkers(
	stations: StationPreset[],
	thresholdPercent = STAGGER_THRESHOLD_PERCENT
): DialStationMarker[] {
	const sorted = [...stations].sort((a, b) => a.frequencyKHz - b.frequencyKHz);
	let lastUpperPercent = -Infinity;

	return sorted.map((station) => {
		const positionPercent = frequencyToPercent(station.frequencyKHz);
		const staggered = positionPercent - lastUpperPercent < thresholdPercent;
		if (!staggered) {
			lastUpperPercent = positionPercent;
		}
		return { station, positionPercent, staggered };
	});
}
