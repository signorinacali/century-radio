import type { AudioPlaybackState, PowerState } from '$lib/state/radioStore.svelte';
import type { StationPreset } from '$lib/types/broadcast';

export function formatClockSec(totalSec: number): string {
	const safe = Math.max(0, Math.floor(totalSec));
	const mins = Math.floor(safe / 60);
	const secs = safe % 60;
	return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatVolumeValueText(volume: number, isMuted = false): string {
	if (isMuted) return 'Muted, 0 percent';
	const clamped = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 0;
	return `${Math.round(clamped * 100)} percent`;
}

export function formatFrequencyValueText(
	frequencyKHz: number,
	stationCallsign?: string | null
): string {
	const rounded = Math.round(frequencyKHz);
	const callsign = stationCallsign?.trim();
	return callsign ? `${rounded} kilohertz, ${callsign}` : `${rounded} kilohertz`;
}

export function formatAudioStatusLabel(
	power: PowerState,
	audioState: AudioPlaybackState,
	isSignalLocked = true,
	stationMode?: StationPreset['programMode'] | null
): string {
	if (power === 'OFF') return 'STANDBY';
	if (power === 'WARMING_UP') return 'TUBES WARMING';
	const isMusic78 = stationMode === 'music_78';
	switch (audioState) {
		case 'buffering':
			return isMusic78 ? 'BUFFERING ARCHIVE…' : 'BUFFERING WIRE…';
		case 'playing_intro':
			return 'ON AIR • HOST INTRO';
		case 'playing_voice':
			return 'ON AIR • VOICE';
		case 'playing_78rpm':
			return '78RPM TURNTABLE';
		case 'stream_error':
			return 'ARCHIVE UNAVAILABLE';
		case 'fallback':
			return isMusic78 ? 'ARCHIVE UNAVAILABLE' : 'TRANSCRIPT / SPEECH';
		default:
			return isSignalLocked ? 'CARRIER LOCKED' : 'INTER-CARRIER STATIC';
	}
}

export const LANDMARK_DATES = [
	{ iso: '1926-01-26', label: 'Jan 26, 1926 • Baird TV Demo (London)' },
	{ iso: '1926-05-04', label: 'May 4, 1926 • UK General Strike (2LO)' },
	{ iso: '1926-08-06', label: 'Aug 6, 1926 • Ederle Swims Channel' },
	{ iso: '1926-09-23', label: 'Sep 23, 1926 • Tunney vs Dempsey' },
	{ iso: '1926-11-15', label: 'Nov 15, 1926 • NBC Debut' },
	{ iso: '1926-11-19', label: 'Nov 19, 1926 • Paramount & Rail' },
	{ iso: '1927-01-07', label: 'Jan 7, 1927 • NY–London Radiophone' },
	{ iso: '1927-01-10', label: 'Jan 10, 1927 • Metropolis (Berlin)' },
	{ iso: '1927-05-21', label: 'May 21, 1927 • Lindbergh Paris' },
	{ iso: '1927-10-06', label: 'Oct 6, 1927 • The Jazz Singer' }
];
