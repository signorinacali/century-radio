import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSampleBroadcastDay } from '../src/lib/data/sampleBroadcast';
import { DEFAULT_STATIONS } from '../src/lib/physics/dialPhysics';
import { radio, TUNE_SETTLE_DEBOUNCE_MS } from '../src/lib/state/radioStore.svelte';
import type { StationId } from '../src/lib/types/broadcast';

const stationWcrn = DEFAULT_STATIONS.find((s) => s.id === 'wcrn-main')!;
const station2Lo = DEFAULT_STATIONS.find((s) => s.id === 'bbc-2lo')!;
const stationWgn = DEFAULT_STATIONS.find((s) => s.id === 'wgn-midwest')!;
const stationKfox = DEFAULT_STATIONS.find((s) => s.id === 'kfox-78')!;

interface TrackedRequest {
	url: string;
	station: string | null;
	signal?: AbortSignal;
	resolve: (response: { ok: boolean; json: () => Promise<unknown> }) => void;
	reject: (err: unknown) => void;
	settled: boolean;
}

function createTrackedFetch() {
	const requests: TrackedRequest[] = [];
	let broadcastCalls = 0;
	let ttsCalls = 0;
	let activeBroadcastRequests = 0;
	let peakConcurrentBroadcastRequests = 0;

	const fetchMock = vi.fn((input: string | URL, init?: RequestInit) => {
		const url = String(input);
		if (url.startsWith('/api/tts')) {
			ttsCalls++;
			return Promise.resolve({
				ok: true,
				arrayBuffer: async () => new ArrayBuffer(8)
			});
		}

		if (url.startsWith('/api/music-stream')) {
			return Promise.resolve({
				ok: true,
				json: async () => ({ tracks: [], totalDurationSec: 0 })
			});
		}

		if (url.startsWith('/api/broadcast')) {
			broadcastCalls++;
			activeBroadcastRequests++;
			if (activeBroadcastRequests > peakConcurrentBroadcastRequests) {
				peakConcurrentBroadcastRequests = activeBroadcastRequests;
			}

			const parsed = new URL(url, 'http://localhost');
			const station = parsed.searchParams.get('station');
			const signal = init?.signal ?? undefined;

			let resolveFn!: TrackedRequest['resolve'];
			let rejectFn!: TrackedRequest['reject'];
			const record: TrackedRequest = {
				url,
				station,
				signal,
				resolve: (res) => {
					if (!record.settled) {
						record.settled = true;
						activeBroadcastRequests = Math.max(0, activeBroadcastRequests - 1);
					}
					resolveFn(res);
				},
				reject: (err) => {
					if (!record.settled) {
						record.settled = true;
						activeBroadcastRequests = Math.max(0, activeBroadcastRequests - 1);
					}
					rejectFn(err);
				},
				settled: false
			};
			requests.push(record);

			return new Promise((resolve, reject) => {
				resolveFn = resolve;
				rejectFn = reject;
				signal?.addEventListener('abort', () => {
					record.reject(new DOMException('Aborted', 'AbortError'));
				});
			});
		}

		return Promise.resolve({ ok: true, json: async () => ({}) });
	});

	return {
		fetchMock,
		requests,
		getBroadcastCalls: () => broadcastCalls,
		getTtsCalls: () => ttsCalls,
		getActiveBroadcastRequests: () => activeBroadcastRequests,
		getPeakConcurrentBroadcastRequests: () => peakConcurrentBroadcastRequests
	};
}

function resetRadioStore() {
	radio.power = 'OFF';
	radio.audioState = 'idle';
	radio.ttsStatus = 'idle';
	radio.isPaused = false;
	radio.isLoadingBroadcast = false;
	radio.kfoxPlaylist = [];
	radio.kfoxIndex = 0;
	radio.kfoxLoading = false;
	radio.kfoxError = null;
	radio.kfoxStreamError = null;
	radio.dayOffset = 0;
	radio.yearOffset = 100;

	const internal = radio as unknown as {
		loadedDates: Record<StationId, string | null>;
		lastCommittedStationId: string | null;
		abortedBroadcastStation: StationId | null;
		clearTuneSettleTimer: () => void;
		abortActiveBroadcastFetch: () => void;
	};
	internal.clearTuneSettleTimer();
	internal.abortActiveBroadcastFetch();
	internal.loadedDates = { wcrn: null, wgn: null, '2lo': null };
	internal.lastCommittedStationId = null;
	internal.abortedBroadcastStation = null;

	// Park cleanly on WCRN-AM without leaving pending timers
	radio.tuneToStation(stationWcrn);
	internal.loadedDates = { wcrn: null, wgn: null, '2lo': null };
	internal.clearTuneSettleTimer();
	internal.abortActiveBroadcastFetch();
}

describe('RadioStore settle debounce and single AbortController concurrency', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.spyOn(radio.audio, 'updateTuning').mockImplementation(() => {});
		vi.spyOn(radio.audio, 'playMechanicalDetentClick').mockImplementation(() => {});
		vi.spyOn(radio.audio, 'stopCurrentAudio').mockImplementation(() => {});
		vi.spyOn(radio.audio, 'playAudioUrl').mockResolvedValue(true);
		vi.spyOn(radio.audio, 'playStreamUrl').mockResolvedValue(true);
		vi.spyOn(radio.audio, 'playVinylNeedleDrop').mockImplementation(() => {});
		vi.spyOn(radio.audio, 'setPower').mockResolvedValue();
		resetRadioStore();
	});

	afterEach(() => {
		resetRadioStore();
		vi.useRealTimers();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it('keeps TUNE_SETTLE_DEBOUNCE_MS within the 150ms-200ms responsiveness guardrail', () => {
		expect(TUNE_SETTLE_DEBOUNCE_MS).toBeGreaterThanOrEqual(150);
		expect(TUNE_SETTLE_DEBOUNCE_MS).toBeLessThanOrEqual(200);
	});

	it('benchmarks dial sweeps (710->1240 kHz and 550->1600 kHz at 1 kHz and 15 kHz steps) with 0 intermediate fetches and <=1 peak concurrency', () => {
		const scenarios = [
			{ name: '710->1240 (1 kHz)', start: 710, end: 1240, step: 1 },
			{ name: '710->1240 (15 kHz)', start: 710, end: 1240, step: 15 },
			{ name: '550->1600 (1 kHz)', start: 550, end: 1600, step: 1 },
			{ name: '550->1600 (15 kHz)', start: 550, end: 1600, step: 15 }
		];

		for (const sc of scenarios) {
			resetRadioStore();
			const tracker = createTrackedFetch();
			vi.stubGlobal('fetch', tracker.fetchMock);
			const playAudioSpy = vi.spyOn(radio.audio, 'playAudioUrl').mockResolvedValue(true);

			radio.power = 'ON';
			radio.setFrequency(sc.start, true);

			for (let f = sc.start; f <= sc.end; f += sc.step) {
				radio.setFrequency(f, true);
				// Typical 60fps pointer/slider/flywheel frame cadence
				vi.advanceTimersByTime(16);
			}
			// Ensure we land exactly on sc.end
			radio.setFrequency(sc.end, true);

			// During the active sweep (before settle), 0 intermediate broadcast or TTS fetches start
			expect(tracker.getBroadcastCalls(), `${sc.name}: intermediate /api/broadcast calls`).toBe(0);
			expect(tracker.getTtsCalls(), `${sc.name}: intermediate /api/tts calls`).toBe(0);
			expect(playAudioSpy, `${sc.name}: intermediate audio triggers`).not.toHaveBeenCalled();
			expect(
				tracker.getPeakConcurrentBroadcastRequests(),
				`${sc.name}: peak concurrent /api/broadcast`
			).toBeLessThanOrEqual(1);

			// After settle delay, destination station commits cleanly
			vi.advanceTimersByTime(TUNE_SETTLE_DEBOUNCE_MS);
			expect(tracker.getPeakConcurrentBroadcastRequests()).toBeLessThanOrEqual(1);
			if (sc.end === 1240) {
				expect(radio.activeStationMeta.callsign).toBe('KFOX-78');
				expect(tracker.getBroadcastCalls()).toBe(0);
			}
		}
	});

	it('debounces continuous sweep across wcrn, 2lo, and wgn while keeping DSP updates and detent clicks immediate', () => {
		const tracker = createTrackedFetch();
		vi.stubGlobal('fetch', tracker.fetchMock);
		const updateTuningSpy = vi.spyOn(radio.audio, 'updateTuning');
		const detentSpy = vi.spyOn(radio.audio, 'playMechanicalDetentClick');

		radio.power = 'ON';
		updateTuningSpy.mockClear();
		detentSpy.mockClear();

		// Sweep continuously from WCRN (710) past 2LO (830) to WGN (870)
		const freqs = [710, 740, 780, 825, 830, 835, 855, 868, 870];
		for (const f of freqs) {
			radio.setFrequency(f, true);
			vi.advanceTimersByTime(16);
		}

		// Real-time DSP & mechanical clicks remain synchronous on every frame
		expect(updateTuningSpy).toHaveBeenCalledTimes(freqs.length);
		expect(detentSpy.mock.calls.length).toBeGreaterThan(0);
		expect(radio.signalLock.nearestStation?.id).toBe('wgn-midwest');
		expect(radio.isSignalLocked).toBe(true);

		// Still before settle threshold -> 0 broadcast fetches
		vi.advanceTimersByTime(TUNE_SETTLE_DEBOUNCE_MS - 30);
		expect(tracker.getBroadcastCalls()).toBe(0);

		// Settle timer fires -> fetches ONLY destination station (wgn), never bypassed 2lo
		vi.advanceTimersByTime(30);
		expect(tracker.getBroadcastCalls()).toBe(1);
		expect(tracker.requests[0].station).toBe('wgn');
		expect(radio.activeBroadcastStation).toBe('wgn');
		expect(radio.isLoadingBroadcast).toBe(true);
	});

	it('bypasses settle debounce on direct tuneToStation preset jumps, aborts prior cross-station fetch, and preserves isLoadingBroadcast accuracy', async () => {
		const tracker = createTrackedFetch();
		vi.stubGlobal('fetch', tracker.fetchMock);
		radio.power = 'ON';

		// Click 2LO preset -> starts immediately (0 ms delay)
		radio.tuneToStation(station2Lo);
		expect(tracker.getBroadcastCalls()).toBe(1);
		expect(tracker.requests[0].station).toBe('2lo');
		expect(tracker.requests[0].signal?.aborted).toBe(false);
		expect(radio.isLoadingBroadcast).toBe(true);

		// Immediately click WGN preset before 2LO completes
		radio.tuneToStation(stationWgn);
		expect(tracker.getBroadcastCalls()).toBe(2);
		expect(tracker.requests[0].signal?.aborted).toBe(true);
		expect(tracker.requests[1].station).toBe('wgn');
		expect(tracker.requests[1].signal?.aborted).toBe(false);
		expect(tracker.getPeakConcurrentBroadcastRequests()).toBe(1);
		expect(radio.isLoadingBroadcast).toBe(true);

		// Flush microtasks for aborted 2LO rejection: isLoadingBroadcast MUST remain true for WGN
		await Promise.resolve();
		await Promise.resolve();
		expect(radio.isLoadingBroadcast).toBe(true);

		// Complete WGN request -> isLoadingBroadcast resets to false and updates broadcastDay
		const wgnDay = createSampleBroadcastDay(radio.targetCenturyDate, 'wgn');
		tracker.requests[1].resolve({ ok: true, json: async () => wgnDay });
		await vi.waitFor(() => {
			expect(radio.isLoadingBroadcast).toBe(false);
		});
		expect(radio.activeBroadcastStation).toBe('wgn');
		expect(radio.broadcastDay.stationId).toBe('wgn');

		// Jumping from a loading broadcast station directly to KFOX-78 aborts the broadcast fetch
		radio.tuneToStation(station2Lo);
		expect(tracker.getBroadcastCalls()).toBe(3);
		expect(radio.isLoadingBroadcast).toBe(true);
		radio.tuneToStation(stationKfox);
		expect(tracker.requests[2].signal?.aborted).toBe(true);
		expect(radio.isLoadingBroadcast).toBe(false);
	});

	it('cancels pending settle timer and aborts in-flight broadcast fetch when tuning off-carrier (signalStrength < 0.4)', async () => {
		const tracker = createTrackedFetch();
		vi.stubGlobal('fetch', tracker.fetchMock);
		const playAudioSpy = vi.spyOn(radio.audio, 'playAudioUrl').mockResolvedValue(true);
		radio.power = 'ON';

		// Case 1: Pending settle timer on 2LO cancelled when moving into static (770 kHz -> signalStrength < 0.4)
		radio.setFrequency(830, true);
		expect(tracker.getBroadcastCalls()).toBe(0);
		radio.setFrequency(770, true);
		expect(radio.signalLock.signalStrength).toBeLessThan(0.4);
		vi.advanceTimersByTime(TUNE_SETTLE_DEBOUNCE_MS * 2);
		expect(tracker.getBroadcastCalls()).toBe(0);

		// Case 2: In-flight broadcast fetch started via preset, then user tunes into static
		radio.tuneToStation(station2Lo);
		expect(tracker.getBroadcastCalls()).toBe(1);
		expect(radio.isLoadingBroadcast).toBe(true);
		playAudioSpy.mockClear();

		radio.setFrequency(770, true);
		expect(radio.signalLock.signalStrength).toBeLessThan(0.4);
		expect(tracker.requests[0].signal?.aborted).toBe(true);
		expect(radio.isLoadingBroadcast).toBe(false);

		// Even if a mock resolves late, stale audio must never trigger
		const staleDay = createSampleBroadcastDay(radio.targetCenturyDate, '2lo');
		tracker.requests[0].resolve({ ok: true, json: async () => staleDay });
		await Promise.resolve();
		await Promise.resolve();
		expect(playAudioSpy).not.toHaveBeenCalled();
		expect(radio.audioState).toBe('idle');
	});

	it('clears pending settle timer and aborts in-flight broadcast fetch on power-off and destroy()', async () => {
		const tracker = createTrackedFetch();
		vi.stubGlobal('fetch', tracker.fetchMock);

		// Power-off aborts active fetch and clears pending settle timer
		radio.power = 'ON';
		radio.tuneToStation(station2Lo);
		expect(tracker.getBroadcastCalls()).toBe(1);
		expect(radio.isLoadingBroadcast).toBe(true);

		await radio.togglePower();
		expect(radio.power).toBe('OFF');
		expect(tracker.requests[0].signal?.aborted).toBe(true);
		expect(radio.isLoadingBroadcast).toBe(false);

		// Pending settle timer cleared on power-off
		radio.power = 'ON';
		radio.setFrequency(870, true);
		await radio.togglePower();
		vi.advanceTimersByTime(TUNE_SETTLE_DEBOUNCE_MS * 2);
		expect(tracker.getBroadcastCalls()).toBe(1);

		// destroy() aborts active fetch and clears pending settle timer
		radio.power = 'ON';
		radio.tuneToStation(stationWgn);
		expect(tracker.getBroadcastCalls()).toBe(2);
		expect(radio.isLoadingBroadcast).toBe(true);

		radio.setFrequency(830, true); // also arm a pending settle timer
		const audioDestroySpy = vi.spyOn(radio.audio, 'destroy').mockImplementation(() => {});
		radio.destroy();

		expect(tracker.requests[1].signal?.aborted).toBe(true);
		expect(radio.isLoadingBroadcast).toBe(false);
		expect(audioDestroySpy).toHaveBeenCalledTimes(1);

		vi.advanceTimersByTime(TUNE_SETTLE_DEBOUNCE_MS * 2);
		expect(tracker.getBroadcastCalls()).toBe(2);
	});

	it('bypasses settle debounce on power-on and date changes (shiftDay)', async () => {
		const tracker = createTrackedFetch();
		vi.stubGlobal('fetch', tracker.fetchMock);

		// Power-on starts broadcast fetch immediately with 0 ms delay
		radio.power = 'OFF';
		await radio.togglePower();
		expect(tracker.getBroadcastCalls()).toBe(1);
		expect(tracker.requests[0].station).toBe('wcrn');

		// Date change clears pending settle timer and starts broadcast fetch immediately (0 ms delay)
		radio.setFrequency(830, true);
		radio.shiftDay(1);
		expect(tracker.getBroadcastCalls()).toBe(2);
		expect(tracker.requests[0].signal?.aborted).toBe(true);

		// Advancing timers must not fire the cancelled settle timer from before shiftDay
		vi.advanceTimersByTime(TUNE_SETTLE_DEBOUNCE_MS * 2);
		expect(tracker.getBroadcastCalls()).toBe(2);
	});

	it('debounces flywheel coasting frames inside startLoop without launching intermediate fetches', () => {
		const tracker = createTrackedFetch();
		vi.stubGlobal('fetch', tracker.fetchMock);

		const rafCallbacks: FrameRequestCallback[] = [];
		let rafCounter = 1;
		vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
			rafCallbacks.push(cb);
			return rafCounter++;
		});
		vi.stubGlobal('cancelAnimationFrame', vi.fn());

		radio.power = 'ON';
		radio.setFrequency(815, true);
		// Give flywheel an impulse across 2LO (830) toward WGN (870)
		radio.applyDialImpulse(180);

		let now = performance.now();
		for (let i = 0; i < 30 && rafCallbacks.length > 0; i++) {
			now += 16;
			vi.advanceTimersByTime(16);
			const cb = rafCallbacks.shift()!;
			cb(now);
		}

		// No intermediate /api/broadcast fetches launched during flywheel frames
		expect(tracker.getBroadcastCalls()).toBe(0);
	});
});
