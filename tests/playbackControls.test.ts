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
		let resolveRetry!: (played: boolean) => void;
		const playSpy = vi
			.spyOn(radio.audio, 'playAudioUrl')
			.mockResolvedValueOnce(false)
			.mockImplementationOnce(
				() =>
					new Promise<boolean>((resolve) => {
						resolveRetry = resolve;
					})
			);
		vi.spyOn(radio.audio, 'stopCurrentAudio').mockImplementation(() => {});
		vi.spyOn(radio.audio, 'prefetchAudioUrl').mockResolvedValue();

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
		let resolvePending!: (played: boolean) => void;
		vi.spyOn(radio.audio, 'playAudioUrl').mockImplementationOnce(
			() =>
				new Promise<boolean>((resolve) => {
					resolvePending = resolve;
				})
		);
		vi.spyOn(radio.audio, 'stopCurrentAudio').mockImplementation(() => {});
		vi.spyOn(radio.audio, 'setPower').mockResolvedValue();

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
		vi.spyOn(radio.audio, 'playAudioUrl').mockImplementationOnce(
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
		const playSpy = vi.spyOn(radio.audio, 'playAudioUrl').mockResolvedValue(false);
		vi.spyOn(radio.audio, 'stopCurrentAudio').mockImplementation(() => {});
		vi.spyOn(radio.audio, 'playStationChime').mockImplementation(() => {});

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

describe('CenturyAudioGraph in-flight prefetch join and archive stream preloading', () => {
	interface FakeStreamElement {
		src: string;
		srcAssignments: string[];
		crossOrigin: string;
		preload: string;
		currentTime: number;
		duration: number;
		readyState: number;
		error: unknown;
		paused: boolean;
		ended: boolean;
		onloadedmetadata: (() => void) | null;
		onended: (() => void) | null;
		onerror: (() => void) | null;
		onwaiting: (() => void) | null;
		onstalled: (() => void) | null;
		onplaying: (() => void) | null;
		oncanplay: (() => void) | null;
		play: ReturnType<typeof vi.fn>;
		pause: ReturnType<typeof vi.fn>;
		removeAttribute: ReturnType<typeof vi.fn>;
		load: ReturnType<typeof vi.fn>;
	}

	function createFakeStreamElement(initialReadyState = 0): FakeStreamElement {
		let srcValue = '';
		const srcAssignments: string[] = [];
		const el: FakeStreamElement = {
			get src() {
				return srcValue;
			},
			set src(v: string) {
				srcValue = v;
				srcAssignments.push(v);
			},
			srcAssignments,
			crossOrigin: '',
			preload: '',
			currentTime: 0,
			duration: 180,
			readyState: initialReadyState,
			error: null,
			paused: true,
			ended: false,
			onloadedmetadata: null,
			onended: null,
			onerror: null,
			onwaiting: null,
			onstalled: null,
			onplaying: null,
			oncanplay: null,
			play: vi.fn(async () => {
				el.paused = false;
			}),
			pause: vi.fn(() => {
				el.paused = true;
			}),
			removeAttribute: vi.fn((attr: string) => {
				if (attr === 'src') srcValue = '';
			}),
			load: vi.fn()
		};
		return el;
	}

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it('joins an in-flight prefetchAudioUrl in playAudioUrl with 1 fetch and aborts cleanly on stopCurrentAudio', async () => {
		const graph = new CenturyAudioGraph();
		const { ctx, startedSources } = createFakeAudioContext();
		const internal = graph as unknown as Record<string, unknown>;
		internal.ctx = ctx;
		internal.isInitialized = true;
		internal.programBus = {};

		let resolveFetch!: (value: unknown) => void;
		const fetchMock = vi.fn(
			() =>
				new Promise((resolve) => {
					resolveFetch = resolve;
				})
		);
		vi.stubGlobal('fetch', fetchMock);

		const url = '/api/tts?date=1926-11-15&station=wcrn&segment=seg-01-id';
		const prefetchPromise = graph.prefetchAudioUrl(url);
		const playPromise = graph.playAudioUrl(url);

		expect(fetchMock).toHaveBeenCalledTimes(1);

		resolveFetch({
			ok: true,
			arrayBuffer: async () => new ArrayBuffer(8)
		});

		const [played] = await Promise.all([playPromise, prefetchPromise]);
		expect(played).toBe(true);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(startedSources).toHaveLength(1);

		// Verify stopCurrentAudio() aborts playAudioUrl immediately while awaiting an in-flight prefetch
		let resolveSlowFetch!: (value: unknown) => void;
		const slowFetchMock = vi.fn(
			() =>
				new Promise((resolve) => {
					resolveSlowFetch = resolve;
				})
		);
		vi.stubGlobal('fetch', slowFetchMock);

		const url2 = '/api/tts?date=1926-11-15&station=wcrn&segment=seg-02-news';
		const slowPrefetch = graph.prefetchAudioUrl(url2);
		const abortedPlay = graph.playAudioUrl(url2);

		expect(slowFetchMock).toHaveBeenCalledTimes(1);
		graph.stopCurrentAudio();

		expect(await abortedPlay).toBe(false);
		expect(startedSources).toHaveLength(1);

		// Cleanly settle background prefetch
		resolveSlowFetch({
			ok: true,
			arrayBuffer: async () => new ArrayBuffer(8)
		});
		await slowPrefetch;
	});

	it('preloads archive stream without play(), preserves src on transition, applies readyState >= 1 metadata, and clears on stopCurrentAudio', async () => {
		const graph = new CenturyAudioGraph();
		const { ctx } = createFakeAudioContext();
		const streamEl = createFakeStreamElement(2);
		const internal = graph as unknown as Record<string, unknown>;
		internal.ctx = ctx;
		internal.isInitialized = true;
		internal.programBus = {};
		internal.streamElement = streamEl;

		const archiveUrl = '/api/archive-audio?id=78_preloaded_disc';
		graph.preloadStreamUrl(archiveUrl);

		expect(streamEl.preload).toBe('auto');
		expect(streamEl.src).toBe(archiveUrl);
		expect(streamEl.srcAssignments).toEqual([archiveUrl]);
		expect(streamEl.play).not.toHaveBeenCalled();

		const onLoaded = vi.fn();
		const started = await graph.playStreamUrl(archiveUrl, {
			startOffsetSec: 25,
			onLoaded
		});

		expect(started).toBe(true);
		expect(streamEl.srcAssignments).toEqual([archiveUrl]);
		expect(streamEl.removeAttribute).not.toHaveBeenCalled();
		expect(streamEl.currentTime).toBe(25);
		expect(onLoaded).toHaveBeenCalledWith(180);
		expect(streamEl.play).toHaveBeenCalledTimes(1);

		// Normal stopCurrentAudio clears src so background downloads do not leak
		graph.preloadStreamUrl('/api/archive-audio?id=78_cancelled');
		graph.stopCurrentAudio();
		expect(streamEl.removeAttribute).toHaveBeenCalledWith('src');
		expect(streamEl.src).toBe('');
	});
});

describe('RadioStore warmup overlap, intro archive preload, and lazy KFOX-78', () => {
	function createTtsDayWithArchiveIntro(date = '1926-12-23') {
		const day = createSampleBroadcastDay(date, 'wcrn');
		day.segments = day.segments.map((seg, idx) => ({
			...seg,
			introAudioUrl:
				idx === 1 ? `/api/tts?date=${date}&station=wcrn&segment=${seg.id}-intro` : undefined,
			audio:
				idx === 1
					? {
							sourceType: 'internet_archive' as const,
							url: '/api/archive-audio?id=78_intro_preload_test',
							format: 'audio/mpeg',
							durationSec: 180
						}
					: {
							sourceType: 'tts_blob' as const,
							url: `/api/tts?date=${date}&station=wcrn&segment=${seg.id}`,
							format: 'audio/mpeg',
							durationSec: seg.durationSec
						}
		}));
		return day;
	}

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		const audioInternal = radio.audio as unknown as {
			decodedCache: Map<string, AudioBuffer>;
			prefetchInFlight: Map<string, Promise<void>>;
			preloadedStreamUrl: string | null;
			streamElement: unknown;
			ctx: unknown;
			isInitialized: boolean;
		};
		audioInternal.decodedCache.clear();
		audioInternal.prefetchInFlight.clear();
		audioInternal.preloadedStreamUrl = null;
		audioInternal.streamElement = null;
		audioInternal.ctx = null;
		audioInternal.isInitialized = false;

		radio.power = 'OFF';
		radio.warmupProgress = 0;
		radio.isPaused = false;
		radio.liveMode = true;
		radio.dayOffset = 0;
		radio.yearOffset = 100;
		radio.ttsStatus = 'idle';
		radio.audioState = 'idle';
		radio.kfoxPlaylist = [];
		radio.kfoxIndex = 0;
		radio.kfoxLoading = false;
		radio.kfoxError = null;
		radio.kfoxStreamError = null;
		radio.setFrequency(710, true);
		const internal = radio as unknown as {
			lastTriggeredKey: string | null;
			loadedDates: Record<string, string | null>;
			loadedKfoxKey: string | null;
			warmupTimer: number | null;
		};
		if (internal.warmupTimer !== null) {
			clearTimeout(internal.warmupTimer);
			internal.warmupTimer = null;
		}
		internal.lastTriggeredKey = null;
		internal.loadedDates = { wcrn: null, wgn: null, '2lo': null };
		internal.loadedKfoxKey = null;
	});

	it('overlaps initial TTS prefetch with WARMING_UP and hits decodedCache at 2,400ms with 1 /api/tts fetch', async () => {
		vi.useFakeTimers();
		vi.stubGlobal('window', {
			setTimeout: globalThis.setTimeout.bind(globalThis),
			clearTimeout: globalThis.clearTimeout.bind(globalThis),
			setInterval: globalThis.setInterval.bind(globalThis),
			clearInterval: globalThis.clearInterval.bind(globalThis)
		});

		const { ctx, startedSources } = createFakeAudioContext();
		const audioInternal = radio.audio as unknown as Record<string, unknown>;
		audioInternal.ctx = ctx;
		audioInternal.isInitialized = true;
		audioInternal.programBus = {};

		vi.spyOn(radio.audio, 'setPower').mockResolvedValue();
		vi.spyOn(radio.audio, 'updateTuning').mockImplementation(() => {});
		const prefetchSpy = vi.spyOn(radio.audio, 'prefetchAudioUrl');

		radio.liveMode = false;
		radio.setFrequency(710, true);
		const targetDate = radio.targetCenturyDate;
		const day = createTtsDayWithArchiveIntro(targetDate);
		const firstSegUrl = day.segments[0].audio.url;

		const ttsFetches: string[] = [];
		const fetchMock = vi.fn((url: string) => {
			if (url.startsWith('/api/broadcast')) {
				return new Promise((resolve) => {
					setTimeout(() => {
						resolve({
							ok: true,
							json: async () => day
						});
					}, 200);
				});
			}
			if (url.startsWith('/api/tts')) {
				ttsFetches.push(url);
				return Promise.resolve({
					ok: true,
					arrayBuffer: async () => new ArrayBuffer(8)
				});
			}
			return Promise.resolve({ ok: false, status: 404 });
		});
		vi.stubGlobal('fetch', fetchMock);

		await radio.togglePower();
		expect(radio.power).toBe('WARMING_UP');

		// Advance 200ms so /api/broadcast resolves while still WARMING_UP
		await vi.advanceTimersByTimeAsync(200);
		expect(radio.power).toBe('WARMING_UP');
		expect(prefetchSpy).toHaveBeenCalledWith(firstSegUrl);
		expect(ttsFetches.filter((u) => u === firstSegUrl)).toHaveLength(1);
		expect(startedSources).toHaveLength(0);

		// Advance remaining 2,200ms to complete the 2,400ms tube warmup
		await vi.advanceTimersByTimeAsync(2200);
		expect(radio.power).toBe('ON');
		expect(startedSources).toHaveLength(1);
		// Must have hit decodedCache for the first segment with still only 1 fetch for it
		expect(ttsFetches.filter((u) => u === firstSegUrl)).toHaveLength(1);
	});

	it('preloads 78rpm archive stream during announcer intro and transitions without resetting streamElement.src', async () => {
		const { ctx, startedSources } = createFakeAudioContext();
		let srcValue = '';
		const srcAssignments: string[] = [];
		const fakeStreamEl = {
			get src() {
				return srcValue;
			},
			set src(v: string) {
				srcValue = v;
				srcAssignments.push(v);
			},
			crossOrigin: '',
			preload: '',
			currentTime: 0,
			duration: 180,
			readyState: 2,
			error: null,
			paused: true,
			ended: false,
			onloadedmetadata: null as (() => void) | null,
			onended: null as (() => void) | null,
			onerror: null as (() => void) | null,
			onwaiting: null as (() => void) | null,
			onstalled: null as (() => void) | null,
			onplaying: null as (() => void) | null,
			oncanplay: null as (() => void) | null,
			play: vi.fn(async () => {
				fakeStreamEl.paused = false;
			}),
			pause: vi.fn(() => {
				fakeStreamEl.paused = true;
			}),
			removeAttribute: vi.fn((attr: string) => {
				if (attr === 'src') srcValue = '';
			}),
			load: vi.fn()
		};

		const audioInternal = radio.audio as unknown as Record<string, unknown>;
		audioInternal.ctx = ctx;
		audioInternal.isInitialized = true;
		audioInternal.programBus = {};
		audioInternal.streamElement = fakeStreamEl;

		vi.spyOn(radio.audio, 'updateTuning').mockImplementation(() => {});
		vi.spyOn(radio.audio, 'playVinylNeedleDrop').mockImplementation(() => {});
		vi.spyOn(radio.audio, 'prefetchAudioUrl').mockResolvedValue();
		const preloadSpy = vi.spyOn(radio.audio, 'preloadStreamUrl');
		const playStreamSpy = vi.spyOn(radio.audio, 'playStreamUrl');

		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue({
				ok: true,
				arrayBuffer: async () => new ArrayBuffer(8)
			})
		);

		const day = createTtsDayWithArchiveIntro('1926-12-23');
		const internal = radio as unknown as {
			stationBroadcasts: Record<string, ReturnType<typeof createSampleBroadcastDay>>;
			lastTriggeredKey: string | null;
		};
		internal.stationBroadcasts.wcrn = day;
		radio.power = 'ON';
		radio.setFrequency(710, true);
		internal.lastTriggeredKey = null;

		const archiveSeg = day.segments[1];
		radio.selectSegment(1);

		await vi.waitFor(() => {
			expect(radio.audioState).toBe('playing_intro');
			expect(preloadSpy).toHaveBeenCalledWith(archiveSeg.audio.url);
		});

		expect(srcAssignments).toEqual([archiveSeg.audio.url]);
		expect(fakeStreamEl.play).not.toHaveBeenCalled();

		// End the announcer intro -> transitions to playStreamUrl without resetting streamElement.src
		startedSources[0].onended?.();

		await vi.waitFor(() => {
			expect(playStreamSpy).toHaveBeenCalledWith(archiveSeg.audio.url, expect.any(Object));
			expect(radio.audioState).toBe('playing_78rpm');
		});

		expect(srcAssignments).toEqual([archiveSeg.audio.url]);
		expect(fakeStreamEl.play).toHaveBeenCalledTimes(1);
	});

	it('triggers 0 /api/music-stream fetches on WCRN togglePower and shiftDay, and 1 fetch when tuning to KFOX-78', async () => {
		vi.useFakeTimers();
		vi.stubGlobal('window', {
			setTimeout: globalThis.setTimeout.bind(globalThis),
			clearTimeout: globalThis.clearTimeout.bind(globalThis),
			setInterval: globalThis.setInterval.bind(globalThis),
			clearInterval: globalThis.clearInterval.bind(globalThis)
		});

		vi.spyOn(radio.audio, 'setPower').mockResolvedValue();
		vi.spyOn(radio.audio, 'updateTuning').mockImplementation(() => {});
		vi.spyOn(radio.audio, 'playMechanicalDetentClick').mockImplementation(() => {});
		vi.spyOn(radio.audio, 'stopCurrentAudio').mockImplementation(() => {});
		vi.spyOn(radio.audio, 'playStreamUrl').mockResolvedValue(true);
		vi.spyOn(radio.audio, 'playVinylNeedleDrop').mockImplementation(() => {});

		const fetchedUrls: string[] = [];
		const fetchMock = vi.fn((url: string) => {
			fetchedUrls.push(url);
			if (url.startsWith('/api/broadcast')) {
				return Promise.resolve({
					ok: true,
					json: async () => createSampleBroadcastDay(radio.targetCenturyDate, 'wcrn')
				});
			}
			if (url.startsWith('/api/music-stream')) {
				return Promise.resolve({
					ok: true,
					json: async () => ({
						tracks: [
							{
								identifier: '78_lazy_test',
								title: 'Lazy KFOX Rag',
								creator: 'Test Band',
								year: 1926,
								durationSec: 180,
								mp3File: 'lazy.mp3',
								category: 'jazz',
								moodTags: ['upbeat'],
								scheduledOffsetSec: 0,
								audioUrl: '/api/archive-audio?id=78_lazy_test',
								archiveUrl: 'https://archive.org/details/78_lazy_test'
							}
						],
						totalDurationSec: 180
					})
				});
			}
			return Promise.resolve({ ok: false, status: 404 });
		});
		vi.stubGlobal('fetch', fetchMock);

		radio.setFrequency(710, true);
		await radio.togglePower();
		await vi.advanceTimersByTimeAsync(2400);
		expect(radio.power).toBe('ON');

		radio.shiftDay(-1);
		await Promise.resolve();
		await Promise.resolve();

		const musicFetchesBeforeKfox = fetchedUrls.filter((u) => u.startsWith('/api/music-stream'));
		expect(musicFetchesBeforeKfox).toHaveLength(0);

		const kfoxStation = radio.stations.find((s) => s.programMode === 'music_78')!;
		const expectedDate = radio.targetCenturyDate;
		radio.tuneToStation(kfoxStation);
		await Promise.resolve();
		await Promise.resolve();

		const musicFetchesAfterKfox = fetchedUrls.filter((u) => u.startsWith('/api/music-stream'));
		expect(musicFetchesAfterKfox).toHaveLength(1);
		expect(musicFetchesAfterKfox[0]).toContain(`date=${encodeURIComponent(expectedDate)}`);
	});
});
