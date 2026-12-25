import { render } from 'svelte/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSampleBroadcastDay } from '$lib/data/sampleBroadcast';
import {
	DEFAULT_DEDUPE_WINDOW_MS,
	DEFAULT_TUNING_DEBOUNCE_MS,
	LiveAnnouncerStore,
	liveAnnouncer
} from '$lib/state/liveAnnouncer.svelte';
import { radio } from '$lib/state/radioStore.svelte';
import Page from '../src/routes/+page.svelte';

describe('LiveAnnouncerStore', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('emits immediate polite announcements and ignores empty strings', () => {
		const store = new LiveAnnouncerStore();
		expect(store.message).toBe('');

		store.announce('   ');
		expect(store.message).toBe('');

		store.announce('  Audio muted.  ');
		expect(store.message).toBe('Audio muted.');
	});

	it('deduplicates rapid identical updates within the deduplication window', () => {
		const store = new LiveAnnouncerStore();
		store.announce('Buffering broadcast audio.');
		expect(store.message).toBe('Buffering broadcast audio.');

		vi.advanceTimersByTime(DEFAULT_DEDUPE_WINDOW_MS - 50);
		store.announce('Buffering broadcast audio.');
		expect(store.message).toBe('Buffering broadcast audio.');
	});

	it('alternates a trailing non-breaking space when repeating the exact same message after the dedupe window', () => {
		const store = new LiveAnnouncerStore();
		store.announce('Audio muted.');
		expect(store.message).toBe('Audio muted.');

		vi.advanceTimersByTime(DEFAULT_DEDUPE_WINDOW_MS + 10);
		store.announce('Audio muted.');
		expect(store.message).toBe('Audio muted.\u00A0');

		vi.advanceTimersByTime(DEFAULT_DEDUPE_WINDOW_MS + 10);
		store.announce('Audio muted.');
		expect(store.message).toBe('Audio muted.');
	});

	it('debounces continuous updates and emits only the settled message after 350 ms', () => {
		const store = new LiveAnnouncerStore();

		store.announceDebounced('Static at 720 kilohertz');
		vi.advanceTimersByTime(100);
		expect(store.message).toBe('');

		store.announceDebounced('Static at 780 kilohertz');
		vi.advanceTimersByTime(200);
		expect(store.message).toBe('');

		store.announceDebounced('Tuned to 2LO at 830 kilohertz, 1926-11-15');
		vi.advanceTimersByTime(DEFAULT_TUNING_DEBOUNCE_MS - 1);
		expect(store.message).toBe('');

		vi.advanceTimersByTime(1);
		expect(store.message).toBe('Tuned to 2LO at 830 kilohertz, 1926-11-15');
	});

	it('cancels a pending debounced update when an immediate announcement fires', () => {
		const store = new LiveAnnouncerStore();
		store.announceDebounced('Static at 760 kilohertz');
		vi.advanceTimersByTime(150);

		store.announce('Tuned to WCRN-AM at 710 kilohertz, 1926-11-15');
		expect(store.message).toBe('Tuned to WCRN-AM at 710 kilohertz, 1926-11-15');

		vi.advanceTimersByTime(DEFAULT_TUNING_DEBOUNCE_MS + 100);
		expect(store.message).toBe('Tuned to WCRN-AM at 710 kilohertz, 1926-11-15');
	});

	it('clears pending debounce timers on destroy', () => {
		const store = new LiveAnnouncerStore();
		store.announceDebounced('Static at 900 kilohertz');
		store.destroy();

		vi.advanceTimersByTime(DEFAULT_TUNING_DEBOUNCE_MS + 100);
		expect(store.message).toBe('');
	});
});

describe('RadioStore polite status announcements', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		liveAnnouncer.clear();
		radio.power = 'OFF';
		radio.isMuted = false;
		radio.isPaused = false;
		radio.volume = 0.8;
		radio.audioState = 'idle';
		radio.ttsStatus = 'idle';
		radio.setFrequency(710, true);
		liveAnnouncer.clear();
	});

	afterEach(() => {
		liveAnnouncer.clear();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.useRealTimers();
		radio.power = 'OFF';
		radio.isMuted = false;
		radio.isPaused = false;
		radio.volume = 0.8;
		radio.audioState = 'idle';
		radio.ttsStatus = 'idle';
		radio.setFrequency(710, true);
		liveAnnouncer.clear();
	});

	it('announces power warmup, on-air readiness, and power-off standby', async () => {
		vi.spyOn(radio.audio, 'setPower').mockResolvedValue();
		vi.spyOn(radio.audio, 'updateTuning').mockImplementation(() => {});
		vi.spyOn(radio.audio, 'stopCurrentAudio').mockImplementation(() => {});
		vi.spyOn(radio.audio, 'playAudioUrl').mockResolvedValue(true);
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue({
				ok: true,
				json: async () => ({})
			})
		);
		vi.stubGlobal('window', {
			setTimeout: globalThis.setTimeout,
			clearTimeout: globalThis.clearTimeout
		});

		await radio.togglePower();
		expect(radio.power).toBe('WARMING_UP');
		expect(liveAnnouncer.message).toBe('Receiver powering on. Tubes warming up.');

		vi.advanceTimersByTime(2500);
		expect(radio.power).toBe('ON');
		expect(liveAnnouncer.message).toContain('Receiver on air.');
		expect(liveAnnouncer.message).toContain('WCRN-AM');

		await radio.togglePower();
		expect(radio.power).toBe('OFF');
		expect(liveAnnouncer.message).toBe('Receiver powered off. Standby.');
	});

	it('announces mute and pause toggles', () => {
		radio.toggleMute();
		expect(liveAnnouncer.message).toBe('Audio muted.');

		radio.toggleMute();
		expect(liveAnnouncer.message).toBe('Audio unmuted, 80 percent.');

		vi.spyOn(radio.audio, 'pausePlayback').mockReturnValue(true);
		vi.spyOn(radio.audio, 'resumePlayback').mockResolvedValue(true);
		radio.power = 'ON';

		radio.togglePause();
		expect(liveAnnouncer.message).toBe('Playback paused.');

		radio.togglePause();
		expect(liveAnnouncer.message).toBe('Playback resumed.');
	});

	it('announces broadcast wire and KFOX archive loading transitions', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue({
				ok: false,
				status: 503
			})
		);

		const broadcastPromise = radio.loadBroadcastForDate('1926-11-15', 'wcrn');
		expect(liveAnnouncer.message).toBe('Loading broadcast wire for 1926-11-15.');
		await broadcastPromise;

		const kfoxPromise = radio.loadKfoxStream('1926-11-15', true);
		expect(liveAnnouncer.message).toBe('Loading KFOX-78 archive playlist.');
		await kfoxPromise;
	});

	it('announces entering buffering when audio playback begins buffering', async () => {
		const day = createSampleBroadcastDay('1926-11-15', 'wcrn');
		day.segments = day.segments.map((seg) => ({
			...seg,
			audio: {
				sourceType: 'tts_blob',
				url: `/api/tts?date=1926-11-15&station=wcrn&segment=${seg.id}`,
				format: 'audio/mpeg',
				durationSec: seg.durationSec
			}
		}));
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue({
				ok: true,
				json: async () => day
			})
		);
		await radio.loadBroadcastForDate('1926-11-15', 'wcrn', { announce: false });

		let resolvePlay!: (played: boolean) => void;
		vi.spyOn(radio.audio, 'playAudioUrl').mockImplementationOnce(
			() =>
				new Promise<boolean>((resolve) => {
					resolvePlay = resolve;
				})
		);
		vi.spyOn(radio.audio, 'stopCurrentAudio').mockImplementation(() => {});

		radio.power = 'ON';
		liveAnnouncer.clear();
		radio.selectSegment(0);

		expect(radio.audioState).toBe('buffering');
		expect(liveAnnouncer.message).toBe('Buffering broadcast audio.');

		resolvePlay(true);
	});

	it('announces preset station selection immediately while debouncing continuous tuning for 350 ms', () => {
		const station2lo = radio.stations.find((s) => s.id === 'bbc-2lo')!;

		// Continuous scrubbing stays silent until 350 ms after the last move
		radio.setFrequency(720, true);
		radio.setFrequency(760, true);
		radio.setFrequency(810, true);
		radio.setFrequency(830, true);
		expect(liveAnnouncer.message).toBe('');

		vi.advanceTimersByTime(DEFAULT_TUNING_DEBOUNCE_MS - 1);
		expect(liveAnnouncer.message).toBe('');

		vi.advanceTimersByTime(1);
		expect(liveAnnouncer.message).toContain('Tuned to 2LO at 830 kilohertz');

		// Settling on static announces static once
		liveAnnouncer.clear();
		radio.setFrequency(1100, true);
		expect(liveAnnouncer.message).toBe('');
		vi.advanceTimersByTime(DEFAULT_TUNING_DEBOUNCE_MS);
		expect(liveAnnouncer.message).toBe('Static at 1100 kilohertz');

		// Pressing a preset button announces immediately
		radio.tuneToStation(station2lo);
		expect(liveAnnouncer.message).toContain('Tuned to 2LO at 830 kilohertz');
	});

	it('cancels pending tuning debounce timers when radio.destroy() is called', () => {
		vi.spyOn(radio.audio, 'destroy').mockImplementation(() => {});
		radio.setFrequency(1100, true);
		expect(liveAnnouncer.message).toBe('');

		radio.destroy();
		vi.advanceTimersByTime(DEFAULT_TUNING_DEBOUNCE_MS + 100);
		expect(liveAnnouncer.message).toBe('');
	});
});

describe('+page.svelte persistent role=status live region', () => {
	afterEach(() => {
		liveAnnouncer.clear();
		radio.power = 'OFF';
		radio.setFrequency(710, true);
		liveAnnouncer.clear();
	});

	it('mounts one persistent role="status" live region regardless of radio.power', () => {
		radio.power = 'OFF';
		liveAnnouncer.clear();
		const offHtml = render(Page).body;
		expect(offHtml).toContain('role="status"');
		expect(offHtml).toContain('aria-live="polite"');
		expect(offHtml).toContain('aria-atomic="true"');

		liveAnnouncer.announce('Receiver powering on. Tubes warming up.');
		radio.power = 'WARMING_UP';
		const warmingHtml = render(Page).body;
		expect(warmingHtml).toContain('role="status"');
		expect(warmingHtml).toContain('Receiver powering on. Tubes warming up.');

		radio.power = 'ON';
		liveAnnouncer.clear();
		const onQuietHtml = render(Page).body;
		expect(onQuietHtml).toContain('role="status"');
		expect(onQuietHtml).not.toContain('Tuned to WCRN-AM at 710 kilohertz');
	});
});
