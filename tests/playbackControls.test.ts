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

	it('defers Morse symbol encoding until Morse mode is active', () => {
		const graph = new CenturyAudioGraph();
		const internal = graph as unknown as {
			morseEvents: unknown[] | null;
			activeMode: string | null;
		};

		expect(internal.morseEvents).toBeNull();

		graph.setMorseText('STANDBY WIRE DISPATCH');
		expect(internal.morseEvents).toBeNull();

		internal.activeMode = 'morse_code';
		graph.setMorseText('ACTIVE CW DISPATCH');
		expect(Array.isArray(internal.morseEvents)).toBe(true);
		expect(internal.morseEvents?.length).toBeGreaterThan(0);
	});
});

describe('RadioStore reliability and controls', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		radio.power = 'OFF';
		radio.isMuted = false;
		radio.isPaused = false;
		radio.volume = 0.8;
		radio.activeBroadcastStation = 'wcrn';
		radio.setFrequency(710, true);
	});

	it('leaves audio uninitialized before togglePower and safely handles standby controls and reads', () => {
		expect(radio.audio).toBeNull();
		expect(radio.broadcastDay.id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		expect(radio.currentSegment).toBeDefined();
		expect(radio.currentSegment.id).toBe('seg-standby');

		expect(() => {
			radio.setVolume(0.6);
			radio.toggleMute();
			radio.toggleMute();
			radio.setFrequency(640, true);
			radio.setFrequency(710, true);
			radio.togglePause();
			radio.seekTo(10);
		}).not.toThrow();

		expect(radio.audio).toBeNull();
	});

	it('loads createSampleBroadcastDay only for the active station on broadcast fetch failure or empty segments', async () => {
		radio.liveMode = false;
		radio.setFrequency(710, true);
		expect(radio.activeBroadcastStation).toBe('wcrn');

		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network offline')));

		// Failure for an inactive station must not hydrate full sampleBroadcast data
		await radio.loadBroadcastForDate('1926-11-15', 'wgn');
		radio.activeBroadcastStation = 'wgn';
		expect(radio.broadcastDay.segments).toHaveLength(1);
		expect(radio.broadcastDay.segments[0].id).toBe('seg-standby');

		// Failure for the active station lazily loads sampleBroadcast
		radio.activeBroadcastStation = 'wcrn';
		await radio.loadBroadcastForDate('1926-11-15', 'wcrn');
		expect(radio.broadcastDay.id).toBe('1926-11-15');
		expect(radio.broadcastDay.segments.length).toBeGreaterThanOrEqual(10);

		// Empty segments response for active station also falls back to sampleBroadcast
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue({
				ok: true,
				json: async () => ({ ...radio.broadcastDay, id: '1926-11-17', segments: [] })
			})
		);
		await radio.loadBroadcastForDate('1926-11-17', 'wcrn');
		expect(radio.broadcastDay.id).toBe('1926-11-17');
		expect(radio.broadcastDay.segments.length).toBeGreaterThanOrEqual(10);
	});

	it('cancels power-on cleanly if powered off while ensureAudioGraph is pending', async () => {
		let resolveGraph!: (graph: CenturyAudioGraph) => void;
		const setPowerSpy = vi.fn().mockResolvedValue(undefined);
		const updateTuningSpy = vi.fn();
		const fakeGraph = {
			setPower: setPowerSpy,
			updateTuning: updateTuningSpy,
			stopCurrentAudio: vi.fn()
		} as unknown as CenturyAudioGraph;

		vi.spyOn(radio, 'ensureAudioGraph').mockImplementation(
			() =>
				new Promise<CenturyAudioGraph>((resolve) => {
					resolveGraph = resolve;
				})
		);

		const powerOnPromise = radio.togglePower();
		expect(radio.power).toBe('WARMING_UP');

		// User clicks power off before dynamic import resolves
		await radio.togglePower();
		expect(radio.power).toBe('OFF');

		resolveGraph(fakeGraph);
		await powerOnPromise;

		expect(radio.power).toBe('OFF');
		expect(setPowerSpy).not.toHaveBeenCalled();
		expect(updateTuningSpy).not.toHaveBeenCalled();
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

describe('RadioStore voice recovery and browser speech lifecycle', () => {
	interface FakeUtterance {
		text: string;
		rate: number;
		pitch: number;
		onend: (() => void) | null;
		onerror: (() => void) | null;
	}

	let spokenUtterances: FakeUtterance[];
	let speakMock: ReturnType<typeof vi.fn>;
	let cancelMock: ReturnType<typeof vi.fn>;
	let pauseMock: ReturnType<typeof vi.fn>;
	let resumeMock: ReturnType<typeof vi.fn>;

	function stubSpeechSynthesis() {
		spokenUtterances = [];
		speakMock = vi.fn((u: FakeUtterance) => {
			spokenUtterances.push(u);
		});
		cancelMock = vi.fn();
		pauseMock = vi.fn();
		resumeMock = vi.fn();

		class FakeSpeechSynthesisUtterance {
			text: string;
			rate = 1;
			pitch = 1;
			onend: (() => void) | null = null;
			onerror: (() => void) | null = null;
			constructor(text: string) {
				this.text = text;
			}
		}

		vi.stubGlobal('window', {
			speechSynthesis: {
				speak: speakMock,
				cancel: cancelMock,
				pause: pauseMock,
				resume: resumeMock
			}
		});
		vi.stubGlobal('SpeechSynthesisUtterance', FakeSpeechSynthesisUtterance);
	}

	function createTtsBroadcastDay(date = '1926-12-23') {
		const day = createSampleBroadcastDay(date, 'wcrn');
		day.segments = day.segments.map((seg) => ({
			...seg,
			audio: {
				sourceType: 'tts_blob',
				url: `/api/tts?date=${date}&station=wcrn&segment=${seg.id}`,
				format: 'audio/mpeg',
				durationSec: seg.durationSec
			}
		}));
		return day;
	}

	function setupOnAirWcrn() {
		const internal = radio as unknown as {
			stationBroadcasts: Record<string, ReturnType<typeof createSampleBroadcastDay>>;
			lastTriggeredKey: string | null;
			activeSpeechKey: string | null;
			activeUtterance: unknown;
		};
		internal.stationBroadcasts.wcrn = createTtsBroadcastDay();
		radio.power = 'ON';
		radio.voiceNarration = false;
		radio.isPaused = false;
		radio.ttsStatus = 'idle';
		radio.audioState = 'idle';
		radio.setFrequency(710, true);
		internal.lastTriggeredKey = null;
		internal.activeSpeechKey = null;
		internal.activeUtterance = null;
		radio.selectSegment(0);
	}

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		radio.power = 'OFF';
		radio.voiceNarration = false;
		radio.isPaused = false;
		radio.ttsStatus = 'idle';
		radio.audioState = 'idle';
		radio.segmentElapsedSec = 0;
		const internal = radio as unknown as {
			lastTriggeredKey: string | null;
			activeSpeechKey: string | null;
			activeUtterance: unknown;
		};
		internal.lastTriggeredKey = null;
		internal.activeSpeechKey = null;
		internal.activeUtterance = null;
	});

	it('retries /api/tts from the current segment offset and transitions to buffering', async () => {
		stubSpeechSynthesis();
		const audio = await radio.ensureAudioGraph();
		let resolveRetry!: (played: boolean) => void;
		const playSpy = vi
			.spyOn(audio, 'playAudioUrl')
			.mockResolvedValueOnce(false)
			.mockImplementationOnce(
				() =>
					new Promise<boolean>((resolve) => {
						resolveRetry = resolve;
					})
			);
		vi.spyOn(audio, 'stopCurrentAudio').mockImplementation(() => {});
		vi.spyOn(audio, 'prefetchAudioUrl').mockResolvedValue();

		setupOnAirWcrn();
		await vi.waitFor(() => {
			expect(radio.ttsStatus).toBe('fallback');
			expect(radio.audioState).toBe('fallback');
		});

		radio.segmentElapsedSec = 17;
		radio.retryCurrentVoice();

		expect(radio.audioState).toBe('buffering');
		expect(radio.ttsStatus).toBe('streaming');
		expect(playSpy).toHaveBeenCalledTimes(2);
		expect(playSpy.mock.calls[1][0]).toContain('/api/tts');
		expect(playSpy.mock.calls[1][1]?.startOffsetSec).toBe(17);

		resolveRetry(true);
		await vi.waitFor(() => {
			expect(radio.audioState).toBe('playing_voice');
		});
	});

	it('ignores aborted /api/tts results after power-off, segment skip, or station switch', async () => {
		stubSpeechSynthesis();
		const audio = await radio.ensureAudioGraph();
		let resolvePending!: (played: boolean) => void;
		vi.spyOn(audio, 'playAudioUrl').mockImplementationOnce(
			() =>
				new Promise<boolean>((resolve) => {
					resolvePending = resolve;
				})
		);
		vi.spyOn(audio, 'stopCurrentAudio').mockImplementation(() => {});
		vi.spyOn(audio, 'setPower').mockResolvedValue();

		const internal = radio as unknown as {
			stationBroadcasts: Record<string, ReturnType<typeof createSampleBroadcastDay>>;
			triggerCurrentModeAudio: (offset?: number) => Promise<void>;
			lastTriggeredKey: string | null;
		};
		internal.stationBroadcasts.wcrn = createTtsBroadcastDay();
		radio.power = 'ON';
		radio.voiceNarration = true;
		radio.setFrequency(710, true);
		internal.lastTriggeredKey = null;
		const pending = internal.triggerCurrentModeAudio(0);

		expect(radio.audioState).toBe('buffering');

		// Power off while request is in flight
		await radio.togglePower();
		resolvePending(false);
		await pending;

		expect(radio.power).toBe('OFF');
		expect(radio.ttsStatus).toBe('idle');
		expect(radio.audioState).toBe('idle');
		expect(speakMock).not.toHaveBeenCalled();

		// Station switch to NAA-TIME while request is in flight
		let resolveSecond!: (played: boolean) => void;
		vi.spyOn(audio, 'playAudioUrl').mockImplementationOnce(
			() =>
				new Promise<boolean>((resolve) => {
					resolveSecond = resolve;
				})
		);
		radio.power = 'ON';
		radio.voiceNarration = true;
		radio.setFrequency(710, true);
		internal.lastTriggeredKey = null;
		const pendingSwitch = internal.triggerCurrentModeAudio(0);

		const naaStation = radio.stations.find((s) => s.programMode === 'time_signal')!;
		radio.tuneToStation(naaStation);
		resolveSecond(false);
		await pendingSwitch;

		expect(radio.ttsStatus).toBe('idle');
		expect(radio.audioState).toBe('idle');
		expect(speakMock).not.toHaveBeenCalled();
	});

	it('starts browser speech immediately on toggle, pauses fallback timer while speaking, and advances on onend', async () => {
		stubSpeechSynthesis();
		const audio = await radio.ensureAudioGraph();
		const playSpy = vi.spyOn(audio, 'playAudioUrl').mockResolvedValue(false);
		vi.spyOn(audio, 'stopCurrentAudio').mockImplementation(() => {});
		vi.spyOn(audio, 'playStationChime').mockImplementation(() => {});

		setupOnAirWcrn();
		await vi.waitFor(() => {
			expect(radio.ttsStatus).toBe('fallback');
		});
		expect(speakMock).not.toHaveBeenCalled();
		const initialCalls = playSpy.mock.calls.length;

		// Enable browser voice: speaks immediately without re-requesting /api/tts
		radio.toggleVoiceNarration();
		expect(radio.voiceNarration).toBe(true);
		expect(playSpy).toHaveBeenCalledTimes(initialCalls);
		expect(speakMock).toHaveBeenCalledTimes(1);

		const firstIdx = radio.currentSegmentIndex;
		const firstDuration = radio.currentSegment.durationSec;

		// Estimated fallback timer must stay paused while browser speech is active
		const internal = radio as unknown as { advanceSchedule: (dtSec: number) => void };
		internal.advanceSchedule(firstDuration + 10);
		expect(radio.currentSegmentIndex).toBe(firstIdx);
		expect(radio.segmentElapsedSec).toBe(0);

		// Utterance onend advances to the next segment
		spokenUtterances[0].onend?.();
		expect(radio.currentSegmentIndex).toBe((firstIdx + 1) % radio.broadcastDay.segments.length);

		// Wait for next segment fallback to start speaking, then verify onerror unblocks timer
		await vi.waitFor(() => {
			expect(spokenUtterances).toHaveLength(2);
		});
		const secondIdx = radio.currentSegmentIndex;
		spokenUtterances[1].onerror?.();
		internal.advanceSchedule(5);
		expect(radio.segmentElapsedSec).toBe(5);
		expect(radio.currentSegmentIndex).toBe(secondIdx);

		// Toggling browser voice off cancels speech
		radio.toggleVoiceNarration();
		expect(radio.voiceNarration).toBe(false);
		expect(cancelMock).toHaveBeenCalled();
	});
});
