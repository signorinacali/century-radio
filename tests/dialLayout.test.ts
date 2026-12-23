import { describe, expect, it } from 'vitest';
import { DEFAULT_STATIONS } from '../src/lib/physics/dialPhysics';
import {
	computeDialStationMarkers,
	frequencyToPercent,
	STAGGER_THRESHOLD_PERCENT
} from '../src/lib/utils/dialLayout';

describe('Vernier dial station layout', () => {
	it('maps 830 kHz and 870 kHz to 26.67% and 30.48% across the 550-1600 kHz band', () => {
		expect(frequencyToPercent(830)).toBeCloseTo(26.67, 2);
		expect(frequencyToPercent(870)).toBeCloseTo(30.48, 2);
		expect(frequencyToPercent(870) - frequencyToPercent(830)).toBeLessThan(
			STAGGER_THRESHOLD_PERCENT
		);
	});

	it('staggers 870 kHz onto the lower sub-row while keeping well-separated stations on the upper row', () => {
		const markers = computeDialStationMarkers(DEFAULT_STATIONS);
		const byFreq = new Map(markers.map((m) => [m.station.frequencyKHz, m]));

		expect(byFreq.get(640)?.staggered).toBe(false);
		expect(byFreq.get(710)?.staggered).toBe(false);
		expect(byFreq.get(830)?.staggered).toBe(false);
		expect(byFreq.get(870)?.staggered).toBe(true);
		expect(byFreq.get(980)?.staggered).toBe(false);
		expect(byFreq.get(1240)?.staggered).toBe(false);
	});

	it('handles unsorted station arrays deterministically', () => {
		const reversed = [...DEFAULT_STATIONS].reverse();
		const markers = computeDialStationMarkers(reversed);
		expect(markers.map((m) => m.station.frequencyKHz)).toEqual([640, 710, 830, 870, 980, 1240]);
		expect(markers.filter((m) => m.staggered).map((m) => m.station.frequencyKHz)).toEqual([870]);
	});
});
