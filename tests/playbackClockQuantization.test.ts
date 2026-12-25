import { afterEach, describe, expect, it, vi } from 'vitest';
import { CenturyAudioGraph, type PlaybackProgress } from '../src/lib/audio/dspGraph';
import { createSampleBroadcastDay } from '../src/lib/data/sampleBroadcast';
import { radio, type KfoxStreamTrack } from '../src/lib/state/radioStore.svelte';

function createFakeAudioContext() {
	let currentTime = 10;
	const ctx = {
		get currentTime() {
			return currentTime;
		},
		advanceTime(sec: number) {
			currentTime += sec;
		},
		createBufferSource() {
			return {
				buffer: null as unknown,
				onended: null as (() => void) | null,
				connect() {
					return this;
				},
				start() {},
				stop() {},
				disconnect() {}
			};
		},
		async decodeAudioData() {
			return { duration: 100 } as AudioBuffer;
		}
	};
	return ctx;
}

function makeKfoxTrack(id: string, durationSec: number, offset = 0): KfoxStreamTrack {
	return {
		identifier: id,
		title: `Track ${id}`,
		creator: 'Test Orchestra',
		year: 1926,
		durationSec,
		category: 'jazz',
		moodTags: [],
		mp3File: `${id}.mp3`,
		scheduledOffsetSec: offset,
		audioUrl: `https://example.invalid/${id}.mp3`,
		archiveUrl: `https://archive.org/details/${id}`
	};
}

describe('CenturyAudioGraph.getPlaybackProgress scratch reuse', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('returns the exact same PlaybackProgress object reference across consecutive calls', async () => {
		const graph = new CenturyAudioGraph();
		const ctx = createFakeAudioContext();
		const internal = graph as unknown as Record<string, unknown>;
		internal.ctx = ctx;
		internal.isInitialized = true;
		internal.programBus = {};

		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue({
				ok: true,
				arrayBuffer: async () => new ArrayBuffer(8)
			})
		);

		await graph.playAudioUrl('/api/tts?date=1926-11-15&segment=1');

		const first = graph.getPlaybackProgress();
		expect(first).not.toBeNull();
		expect(first?.currentTime).toBe(0);
		expect(first?.isPlaying).toBe(true);

		ctx.advanceTime(1.25);
		const second = graph.getPlaybackProgress();
		expect(second).toBe(first);
		expect(second?.currentTime).toBeCloseTo(1.25, 5);

		// Paused branch also reuses the same scratch object
		expect(graph.pausePlayback()).toBe(true);
		const paused = graph.getPlaybackProgress();
		expect(paused).toBe(first);
		expect(paused?.isPlaying).toBe(false);

		// Streaming branch also reuses the same scratch object
		internal.isStreamActive = true;
		internal.streamElement = {
			currentTime: 42.5,
			duration: 180,
			paused: false,
			ended: false
		};
		const streaming = graph.getPlaybackProgress();
		expect(streaming).toBe(first);
		expect(streaming).toEqual({ currentTime: 42.5, duration: 180, isPlaying: true });
	});
});

describe('RadioStore 1Hz playback quantization and fallback accumulation', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		radio.power = 'OFF';
		radio.isPaused = false;
		radio.audioState = 'idle';
		radio.kfoxPlaylist = [];
		radio.kfoxIndex = 0;
		radio.kfoxElapsedSec = 0;
		radio.segmentElapsedSec = 0;
		radio.activeTrackDurationSec = 0;
		radio.setFrequency(710, true);
	});

	it('quantizes segmentElapsedSec and kfoxElapsedSec across 600 frames (10s at 60fps) to at most 10 updates', async () => {
		const internal = radio as unknown as {
			advanceSchedule: (dtSec: number) => void;
		};
		const audio = await radio.ensureAudioGraph();

		// Broadcast station (WCRN-AM, 710 kHz)
		radio.setFrequency(710, true);
		radio.selectSegment(0);
		radio.power = 'ON';
		radio.isPaused = false;
		radio.audioState = 'playing_voice';

		const scratch: PlaybackProgress = { currentTime: 0, duration: 120, isPlaying: true };
		const progressSpy = vi.spyOn(audio, 'getPlaybackProgress').mockImplementation(() => scratch);

		let broadcastChanges = 0;
		let lastBroadcastVal = radio.segmentElapsedSec;

		for (let frame = 1; frame <= 600; frame++) {
			scratch.currentTime = frame / 60;
			internal.advanceSchedule(1 / 60);
			expect(Number.isInteger(radio.segmentElapsedSec)).toBe(true);
			if (radio.segmentElapsedSec !== lastBroadcastVal) {
				broadcastChanges++;
				lastBroadcastVal = radio.segmentElapsedSec;
			}
		}

		expect(broadcastChanges).toBeLessThanOrEqual(10);
		expect(broadcastChanges).toBe(10);
		expect(radio.segmentElapsedSec).toBe(10);

		// KFOX-78 station (1240 kHz)
		radio.power = 'OFF';
		radio.setFrequency(1240, true);
		radio.kfoxPlaylist = [makeKfoxTrack('disc-1', 180, 0), makeKfoxTrack('disc-2', 180, 180)];
		radio.selectKfoxTrack(0);
		radio.power = 'ON';
		radio.audioState = 'playing_78rpm';

		let kfoxChanges = 0;
		let lastKfoxVal = radio.kfoxElapsedSec;

		for (let frame = 1; frame <= 600; frame++) {
			scratch.currentTime = frame / 60;
			internal.advanceSchedule(1 / 60);
			expect(Number.isInteger(radio.kfoxElapsedSec)).toBe(true);
			if (radio.kfoxElapsedSec !== lastKfoxVal) {
				kfoxChanges++;
				lastKfoxVal = radio.kfoxElapsedSec;
			}
		}

		expect(kfoxChanges).toBeLessThanOrEqual(10);
		expect(kfoxChanges).toBe(10);
		expect(radio.kfoxElapsedSec).toBe(10);
		expect(progressSpy).toHaveBeenCalledTimes(1200);
	});

	it('accumulates sub-second dtSec in fallback mode and advances broadcast segments and KFOX tracks at durationSec', async () => {
		const internal = radio as unknown as {
			advanceSchedule: (dtSec: number) => void;
		};

		const audio = await radio.ensureAudioGraph();
		vi.spyOn(audio, 'getPlaybackProgress').mockReturnValue(null);
		vi.spyOn(audio, 'playStationChime').mockImplementation(() => {});

		// Load a broadcast day whose first segment has durationSec = 3
		const day = createSampleBroadcastDay('1926-11-15', 'wcrn');
		day.segments[0] = { ...day.segments[0], durationSec: 3 };
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue({
				ok: true,
				json: async () => day
			})
		);

		radio.setFrequency(710, true);
		radio.liveMode = false;
		await radio.loadBroadcastForDate('1926-11-15', 'wcrn');
		radio.selectSegment(0);
		radio.power = 'ON';
		radio.audioState = 'fallback';

		// 179 frames at 1/60s (~2.9833s) -> still on segment 0, quantized elapsed = 2
		for (let i = 0; i < 179; i++) {
			internal.advanceSchedule(1 / 60);
		}
		expect(radio.currentSegmentIndex).toBe(0);
		expect(radio.segmentElapsedSec).toBe(2);

		// Crossing 3.0s advances to segment 1 and resets elapsed to 0
		internal.advanceSchedule(1 / 60);
		internal.advanceSchedule(1 / 60);
		expect(radio.currentSegmentIndex).toBe(1);
		expect(radio.segmentElapsedSec).toBe(0);

		// Immediate seekTo in fallback mode updates elapsed and syncs fallback accumulator
		radio.audioState = 'fallback';
		radio.seekTo(2);
		expect(radio.segmentElapsedSec).toBe(2);

		// KFOX-78 fallback test with a 2-second track
		radio.power = 'OFF';
		radio.setFrequency(1240, true);
		radio.kfoxPlaylist = [makeKfoxTrack('short-1', 2, 0), makeKfoxTrack('short-2', 180, 2)];
		radio.selectKfoxTrack(0);
		radio.power = 'ON';
		radio.audioState = 'fallback';

		for (let i = 0; i < 119; i++) {
			internal.advanceSchedule(1 / 60);
		}
		expect(radio.kfoxIndex).toBe(0);
		expect(radio.kfoxElapsedSec).toBe(1);

		internal.advanceSchedule(1 / 60);
		internal.advanceSchedule(1 / 60);
		expect(radio.kfoxIndex).toBe(1);
		expect(radio.kfoxElapsedSec).toBe(0);
	});
});

describe('RadioStore chronometer gating and 160ms pulse precision', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		radio.power = 'OFF';
		radio.setFrequency(710, true);
		radio.chronometerUtc = '';
		radio.chronometerEst = '';
		radio.naaPulseActive = false;
		(radio as unknown as { lastChronometerEpochSec: number }).lastChronometerEpochSec = -1;
	});

	it('performs 0 formatting updates on WCRN-AM and KFOX-78, and updates once per second on NAA-TIME with 160ms pulse', () => {
		const internal = radio as unknown as {
			updateChronometer: () => void;
			lastChronometerEpochSec: number;
		};

		radio.chronometerUtc = '';
		radio.chronometerEst = '';
		radio.naaPulseActive = false;
		internal.lastChronometerEpochSec = -1;

		const padStartSpy = vi.spyOn(String.prototype, 'padStart');

		// Tuned to WCRN-AM (710 kHz): 0 formatting updates
		radio.setFrequency(710, true);
		for (let i = 0; i < 60; i++) {
			internal.updateChronometer();
		}
		expect(padStartSpy).not.toHaveBeenCalled();
		expect(radio.chronometerUtc).toBe('');
		expect(radio.chronometerEst).toBe('');

		// Tuned to KFOX-78 (1240 kHz): 0 formatting updates
		radio.setFrequency(1240, true);
		for (let i = 0; i < 60; i++) {
			internal.updateChronometer();
		}
		expect(padStartSpy).not.toHaveBeenCalled();
		expect(radio.chronometerUtc).toBe('');

		// Tune to NAA-TIME (980 kHz) at 2026-05-04T02:30:10.050Z (EST = 21:30:10)
		const baseMs = Date.UTC(2026, 4, 4, 2, 30, 10, 50);
		let fakeNow = baseMs;
		vi.spyOn(Date, 'now').mockImplementation(() => fakeNow);

		// Tuning onto NAA-TIME triggers an immediate sync inside syncFrequency
		radio.setFrequency(980, true);
		expect(radio.chronometerUtc).toBe('02:30:10');
		expect(radio.chronometerEst).toBe('21:30:10');
		expect(radio.naaPulseActive).toBe(true);

		const formatCallsAfterInitial = padStartSpy.mock.calls.length;
		expect(formatCallsAfterInitial).toBeGreaterThan(0);

		// Same second, 159ms -> still pulsing, 0 additional string formatting
		fakeNow = Date.UTC(2026, 4, 4, 2, 30, 10, 159);
		internal.updateChronometer();
		expect(radio.naaPulseActive).toBe(true);
		expect(padStartSpy.mock.calls.length).toBe(formatCallsAfterInitial);

		// Same second, 160ms -> pulse turns off, 0 additional string formatting
		fakeNow = Date.UTC(2026, 4, 4, 2, 30, 10, 160);
		internal.updateChronometer();
		expect(radio.naaPulseActive).toBe(false);
		expect(padStartSpy.mock.calls.length).toBe(formatCallsAfterInitial);

		// Next second (02:30:11.000Z) -> formats once, pulse turns back on
		fakeNow = Date.UTC(2026, 4, 4, 2, 30, 11, 0);
		internal.updateChronometer();
		expect(radio.chronometerUtc).toBe('02:30:11');
		expect(radio.chronometerEst).toBe('21:30:11');
		expect(radio.naaPulseActive).toBe(true);
		expect(padStartSpy.mock.calls.length).toBe(formatCallsAfterInitial * 2);

		// Silent second 29 -> pulse stays false even at 50ms
		fakeNow = Date.UTC(2026, 4, 4, 2, 30, 29, 50);
		internal.updateChronometer();
		expect(radio.chronometerUtc).toBe('02:30:29');
		expect(radio.naaPulseActive).toBe(false);

		// Silent seconds 55..59 -> pulse stays false even at 50ms
		fakeNow = Date.UTC(2026, 4, 4, 2, 30, 55, 50);
		internal.updateChronometer();
		expect(radio.chronometerUtc).toBe('02:30:55');
		expect(radio.naaPulseActive).toBe(false);
	});
});
