import { afterEach, describe, expect, it, vi } from 'vitest';
import { CenturyAudioGraph } from '../src/lib/audio/dspGraph';
import { createSampleBroadcastDay } from '../src/lib/data/sampleBroadcast';
import { radio } from '../src/lib/state/radioStore.svelte';

function createFakeAudioContext() {
	let currentTime = 10;
	const startedSources: Array<{
		offset: number;
		stopped: boolean;
		disconnected: boolean;
		onended: (() => void) | null;
	}> = [];

	const ctx = {
		get currentTime() {
			return currentTime;
		},
		advanceTime(sec: number) {
			currentTime += sec;
		},
		createBufferSource() {
			const record = {
				buffer: null as unknown,
				offset: 0,
				stopped: false,
				disconnected: false,
				onended: null as (() => void) | null,
				connect() {
					return this;
				},
				start(_when: number, offset = 0) {
					this.offset = offset;
					startedSources.push(this);
				},
				stop() {
					this.stopped = true;
				},
				disconnect() {
					this.disconnected = true;
				}
			};
			return record;
		},
		async decodeAudioData() {
			return { duration: 100 } as AudioBuffer;
		}
	};

	return { ctx, startedSources };
}

describe('CenturyAudioGraph pause, resume, and seek', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('pauses, seeks while paused, and resumes decoded AudioBuffer playback at the new offset', async () => {
		const graph = new CenturyAudioGraph();
		const { ctx, startedSources } = createFakeAudioContext();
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

		const onEnded = vi.fn();
		const played = await graph.playAudioUrl('/api/tts?date=1926-11-15&segment=1', { onEnded });
		expect(played).toBe(true);
		expect(startedSources).toHaveLength(1);
		expect(startedSources[0].offset).toBe(0);

		ctx.advanceTime(12);
		expect(graph.pausePlayback()).toBe(true);
		expect(startedSources[0].stopped).toBe(true);
		expect(onEnded).not.toHaveBeenCalled();

		const pausedProgress = graph.getPlaybackProgress();
		expect(pausedProgress).toEqual({ currentTime: 12, duration: 100, isPlaying: false });

		expect(graph.seekPlayback(45)).toBe(true);
		expect(graph.getPlaybackProgress()).toEqual({ currentTime: 45, duration: 100, isPlaying: false });

		expect(await graph.resumePlayback()).toBe(true);
		expect(startedSources).toHaveLength(2);
		expect(startedSources[1].offset).toBe(45);
		expect(graph.getPlaybackProgress()?.isPlaying).toBe(true);
	});

	it('clamps seek targets within bounds when playing', async () => {
		const graph = new CenturyAudioGraph();
		const { ctx, startedSources } = createFakeAudioContext();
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

		await graph.playAudioUrl('/api/tts?date=1926-11-15&segment=2');
		expect(graph.seekPlayback(999)).toBe(true);
		expect(startedSources[1].offset).toBeCloseTo(99.75, 2);

		expect(graph.seekPlayback(-20)).toBe(true);
		expect(startedSources[2].offset).toBe(0);
	});
});

describe('RadioStore reliability and controls', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		radio.isMuted = false;
		radio.isPaused = false;
		radio.volume = 0.8;
	});

	it('discards stale broadcast fetch responses when a newer date request starts', async () => {
		const dayOld = createSampleBroadcastDay('1926-11-15', 'wcrn');
		const dayNew = createSampleBroadcastDay('1926-11-16', 'wcrn');

		let resolveOld!: (value: unknown) => void;
		let oldSignal: AbortSignal | undefined;

		const fetchMock = vi.fn((url: string, init?: RequestInit) => {
			if (url.includes('1926-11-15')) {
				oldSignal = init?.signal ?? undefined;
				return new Promise((resolve) => {
					resolveOld = resolve;
				});
			}
			return Promise.resolve({
				ok: true,
				json: async () => dayNew
			});
		});

		vi.stubGlobal('fetch', fetchMock);

		const oldReq = radio.loadBroadcastForDate('1926-11-15', 'wcrn');
		const newReq = radio.loadBroadcastForDate('1926-11-16', 'wcrn');

		expect(oldSignal?.aborted).toBe(true);

		await newReq;
		expect(radio.broadcastDay.id).toBe('1926-11-16');

		// Even if the older request resolves late, it must not overwrite the newer broadcast
		resolveOld({ ok: true, json: async () => dayOld });
		await oldReq;
		expect(radio.broadcastDay.id).toBe('1926-11-16');
	});

	it('toggles mute and unmutes when volume is raised above zero', () => {
		radio.setVolume(0.7);
		expect(radio.isMuted).toBe(false);

		radio.toggleMute();
		expect(radio.isMuted).toBe(true);

		radio.setVolume(0.5);
		expect(radio.isMuted).toBe(false);
		expect(radio.volume).toBe(0.5);
	});
});
