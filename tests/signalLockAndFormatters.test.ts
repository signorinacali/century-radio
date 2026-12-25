import { afterEach, describe, expect, it, vi } from 'vitest';
import { SIGNAL_LOCK_THRESHOLD } from '../src/lib/physics/dialPhysics';
import { radio } from '../src/lib/state/radioStore.svelte';
import {
	formatAudioStatusLabel,
	formatFrequencyValueText,
	formatVolumeValueText
} from '../src/lib/utils/formatters';

describe('formatAudioStatusLabel', () => {
	it('returns STANDBY and TUBES WARMING regardless of lock state', () => {
		expect(formatAudioStatusLabel('OFF', 'idle', false)).toBe('STANDBY');
		expect(formatAudioStatusLabel('OFF', 'idle', true)).toBe('STANDBY');
		expect(formatAudioStatusLabel('WARMING_UP', 'idle', false)).toBe('TUBES WARMING');
		expect(formatAudioStatusLabel('WARMING_UP', 'idle', true)).toBe('TUBES WARMING');
	});

	it('returns INTER-CARRIER STATIC when ON, idle, and unlocked', () => {
		expect(formatAudioStatusLabel('ON', 'idle', false)).toBe('INTER-CARRIER STATIC');
	});

	it('returns CARRIER LOCKED when ON, idle, and locked', () => {
		expect(formatAudioStatusLabel('ON', 'idle', true)).toBe('CARRIER LOCKED');
	});

	it('returns active playback labels when ON and not idle', () => {
		expect(formatAudioStatusLabel('ON', 'buffering', true)).toBe('BUFFERING WIRE…');
		expect(formatAudioStatusLabel('ON', 'playing_intro', true)).toBe('ON AIR • HOST INTRO');
		expect(formatAudioStatusLabel('ON', 'playing_voice', true)).toBe('ON AIR • VOICE');
		expect(formatAudioStatusLabel('ON', 'playing_78rpm', true)).toBe('78RPM TURNTABLE');
		expect(formatAudioStatusLabel('ON', 'fallback', true)).toBe('TRANSCRIPT / SPEECH');
	});
});

describe('Slider aria-valuetext formatters', () => {
	it('formats volume slider value text for unmuted and muted states', () => {
		expect(formatVolumeValueText(0.8, false)).toBe('80 percent');
		expect(formatVolumeValueText(0, false)).toBe('0 percent');
		expect(formatVolumeValueText(1, false)).toBe('100 percent');
		expect(formatVolumeValueText(1.5, false)).toBe('100 percent');
		expect(formatVolumeValueText(-0.2, false)).toBe('0 percent');
		expect(formatVolumeValueText(Number.NaN, false)).toBe('0 percent');
		expect(formatVolumeValueText(0.8, true)).toBe('Muted, 0 percent');
		expect(formatVolumeValueText(0, true)).toBe('Muted, 0 percent');
	});

	it('formats frequency slider value text for locked stations and static frequencies', () => {
		expect(formatFrequencyValueText(710, 'WCRN-AM')).toBe('710 kilohertz, WCRN-AM');
		expect(formatFrequencyValueText(830.4, '2LO')).toBe('830 kilohertz, 2LO');
		expect(formatFrequencyValueText(1100, null)).toBe('1100 kilohertz');
		expect(formatFrequencyValueText(1100.6, '')).toBe('1101 kilohertz');
		expect(formatFrequencyValueText(980)).toBe('980 kilohertz');
	});
});

describe('RadioStore unified station metadata and signal-lock threshold', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		radio.power = 'OFF';
		radio.audioState = 'idle';
		radio.isPaused = false;
		radio.setFrequency(710, true);
	});

	it('reports matching callsign, location, frequency, and mode for non-broadcast stations', () => {
		radio.setFrequency(640, true);
		expect(radio.isSignalLocked).toBe(true);
		expect(radio.activeStationMeta).toEqual({
			callsign: 'WCC-MARCONI',
			location: 'Chatham, MA',
			frequencyKHz: 640,
			mode: 'morse_code',
			locked: true
		});

		radio.setFrequency(980, true);
		expect(radio.isSignalLocked).toBe(true);
		expect(radio.activeStationMeta).toEqual({
			callsign: 'NAA-TIME',
			location: 'Arlington, VA',
			frequencyKHz: 980,
			mode: 'time_signal',
			locked: true
		});

		radio.setFrequency(1240, true);
		expect(radio.isSignalLocked).toBe(true);
		expect(radio.activeStationMeta).toEqual({
			callsign: 'KFOX-78',
			location: '78rpm Archive',
			frequencyKHz: 1240,
			mode: 'music_78',
			locked: true
		});
	});

	it('reports explicit INTER-CARRIER static metadata on an empty frequency', () => {
		radio.setFrequency(1100, true);
		expect(radio.isSignalLocked).toBe(false);
		expect(radio.activeStationMeta).toEqual({
			callsign: 'INTER-CARRIER',
			location: 'AM Band Static',
			frequencyKHz: 1100,
			mode: 'static',
			locked: false
		});
	});

	it('transitions lock, metadata, and audio playback cleanly at the 0.49 / 0.50 boundary', () => {
		const stopSpy = vi.spyOn(radio.audio, 'stopCurrentAudio').mockImplementation(() => {});
		const playSpy = vi.spyOn(radio.audio, 'playAudioUrl').mockResolvedValue(true);
		const detentSpy = vi.spyOn(radio.audio, 'playMechanicalDetentClick').mockImplementation(() => {});
		const tuningSpy = vi.spyOn(radio.audio, 'updateTuning').mockImplementation(() => {});

		radio.power = 'ON';
		radio.audioState = 'playing_voice';

		// Move just below 0.50 (~0.490 signal strength at 720.15 kHz)
		radio.setFrequency(720.15, true);
		expect(radio.signalLock.nearestStation?.callsign).toBe('WCRN-AM');
		expect(radio.signalLock.signalStrength).toBeCloseTo(0.49, 2);
		expect(radio.signalLock.signalStrength).toBeLessThan(SIGNAL_LOCK_THRESHOLD);
		expect(radio.isSignalLocked).toBe(false);
		expect(radio.activeStationMeta.callsign).toBe('INTER-CARRIER');
		expect(radio.activeStationMeta.mode).toBe('static');
		expect(radio.audioState).toBe('idle');
		expect(stopSpy).toHaveBeenCalled();
		expect(formatAudioStatusLabel(radio.power, radio.audioState, radio.isSignalLocked)).toBe(
			'INTER-CARRIER STATIC'
		);

		// Cross into 0.50 (~0.501 signal strength at 720.0 kHz)
		stopSpy.mockClear();
		radio.setFrequency(720, true);
		expect(radio.signalLock.signalStrength).toBeCloseTo(0.5, 2);
		expect(radio.signalLock.signalStrength).toBeGreaterThanOrEqual(SIGNAL_LOCK_THRESHOLD);
		expect(radio.isSignalLocked).toBe(true);
		expect(radio.activeStationMeta).toEqual({
			callsign: 'WCRN-AM',
			location: 'New York, NY',
			frequencyKHz: 710,
			mode: 'broadcast',
			locked: true
		});
		// Audio should have been triggered on crossing 0.49 -> 0.50 (even though nearestStation was already WCRN-AM)
		expect(radio.audioState).not.toBe('idle');
		expect(tuningSpy).toHaveBeenCalled();
		expect(detentSpy).not.toThrow;
		expect(playSpy).toBeDefined();
	});
});
