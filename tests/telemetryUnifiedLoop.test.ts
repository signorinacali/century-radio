import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CenturyAudioGraph, type TelemetrySnapshot } from '../src/lib/audio/dspGraph';
import { TelemetryScheduler } from '../src/lib/state/telemetryScheduler';
import { radio } from '../src/lib/state/radioStore.svelte';
import {
	createVuNeedleController,
	VU_ATTACK_COEFF,
	VU_DECAY_COEFF,
	VU_NEEDLE_DEADBAND_DEG,
	VU_REST_ANGLE_DEG
} from '../src/lib/utils/vuBallistics';

interface FakeRafHarness {
	pendingCount: () => number;
	totalScheduled: () => number;
	totalCancelled: () => number;
	flushFrame: (now?: number) => number;
}

function installFakeRaf(): FakeRafHarness {
	let nextId = 1;
	let scheduled = 0;
	let cancelled = 0;
	let currentNow = 0;
	const queue = new Map<number, FrameRequestCallback>();

	vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
		const id = nextId++;
		scheduled++;
		queue.set(id, cb);
		return id;
	});

	vi.stubGlobal('cancelAnimationFrame', (id: number) => {
		if (queue.delete(id)) {
			cancelled++;
		}
	});

	return {
		pendingCount: () => queue.size,
		totalScheduled: () => scheduled,
		totalCancelled: () => cancelled,
		flushFrame: (now?: number) => {
			currentNow = now ?? currentNow + 16.67;
			const entries = [...queue.entries()];
			queue.clear();
			for (const [, cb] of entries) {
				cb(currentNow);
			}
			return entries.length;
		}
	};
}

function attachFakeAnalyser(graph: CenturyAudioGraph, fillValue = 0.25) {
	const scratch = new Float32Array(new ArrayBuffer(2048 * 4));
	const getFloatTimeDomainData = vi.fn((target: Float32Array) => {
		target.fill(fillValue);
	});
	const internal = graph as unknown as Record<string, unknown>;
	internal.analyser = { getFloatTimeDomainData };
	internal.timeDomainScratch = scratch;
	return { scratch, getFloatTimeDomainData };
}

describe('CenturyAudioGraph.sampleTelemetry single-read snapshot', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('reads analyser.getFloatTimeDomainData once per call and reuses the snapshot scratch object', () => {
		const graph = new CenturyAudioGraph();
		const { scratch, getFloatTimeDomainData } = attachFakeAnalyser(graph, 0.25);

		const snap1 = graph.sampleTelemetry();
		expect(getFloatTimeDomainData).toHaveBeenCalledTimes(1);
		expect(snap1.samples).toBe(scratch);
		// RMS of constant 0.25 is 0.25; scaled by 3.2 -> 0.8
		expect(snap1.rms).toBeCloseTo(0.8, 5);

		const snap2 = graph.sampleTelemetry();
		expect(snap2).toBe(snap1);
		expect(getFloatTimeDomainData).toHaveBeenCalledTimes(2);

		// Backward-compatible methods remain functional
		expect(graph.getTimeDomainData()).toBe(scratch);
		expect(graph.getRmsLevel()).toBeCloseTo(0.8, 5);
		expect(getFloatTimeDomainData).toHaveBeenCalledTimes(4);
	});

	it('returns null samples and 0 rms before audio graph initialization', () => {
		const graph = new CenturyAudioGraph();
		const snap = graph.sampleTelemetry();
		expect(snap.samples).toBeNull();
		expect(snap.rms).toBe(0);
	});
});

describe('TelemetryScheduler unified demand-driven rAF loop', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it('runs one shared rAF loop and one analyser copy per frame across multiple instruments (BraunLabSkin)', () => {
		const raf = installFakeRaf();
		const graph = new CenturyAudioGraph();
		const { getFloatTimeDomainData } = attachFakeAnalyser(graph, 0.2);

		let powered = true;
		const scheduler = new TelemetryScheduler(
			() => graph.sampleTelemetry(),
			() => powered
		);

		const scopeSnapshots: TelemetrySnapshot[] = [];
		const vuSnapshots: TelemetrySnapshot[] = [];

		const unsubScope = scheduler.subscribe((s) => scopeSnapshots.push(s));
		const unsubVu = scheduler.subscribe((s) => vuSnapshots.push(s));

		expect(scheduler.subscriberCount).toBe(2);
		expect(raf.pendingCount()).toBe(1);

		for (let f = 0; f < 60; f++) {
			const ran = raf.flushFrame(f * 16.67);
			expect(ran).toBe(1);
			expect(raf.pendingCount()).toBe(1);
		}

		// 60 frames = 60 analyser reads total (down from 120), 60 callbacks (down from 180)
		expect(getFloatTimeDomainData).toHaveBeenCalledTimes(60);
		expect(scopeSnapshots).toHaveLength(60);
		expect(vuSnapshots).toHaveLength(60);
		expect(scopeSnapshots[0]).toBe(vuSnapshots[0]);

		// Unsubscribing one keeps loop alive; unsubscribing the last stops loop immediately
		unsubScope();
		expect(scheduler.isRunning).toBe(true);
		expect(raf.pendingCount()).toBe(1);

		unsubVu();
		expect(scheduler.isRunning).toBe(false);
		expect(raf.pendingCount()).toBe(0);

		scheduler.destroy();
	});

	it('pauses when document is hidden and resumes when visible again, and stops on power off', () => {
		const raf = installFakeRaf();
		const listeners = new Map<string, Set<() => void>>();
		let visibilityState: 'visible' | 'hidden' = 'visible';

		vi.stubGlobal('document', {
			get visibilityState() {
				return visibilityState;
			},
			addEventListener: vi.fn((event: string, fn: () => void) => {
				if (!listeners.has(event)) listeners.set(event, new Set());
				listeners.get(event)!.add(fn);
			}),
			removeEventListener: vi.fn((event: string, fn: () => void) => {
				listeners.get(event)?.delete(fn);
			})
		});

		let powered = false;
		const sample = vi.fn<() => TelemetrySnapshot>(() => ({ samples: null, rms: 0 }));
		const scheduler = new TelemetryScheduler(sample, () => powered);

		const unsub = scheduler.subscribe(() => {});
		// Power is OFF -> does not schedule rAF
		expect(scheduler.isRunning).toBe(false);
		expect(raf.pendingCount()).toBe(0);

		// Power ON -> starts single rAF
		powered = true;
		scheduler.sync();
		expect(scheduler.isRunning).toBe(true);
		expect(raf.pendingCount()).toBe(1);

		// Tab hidden -> cancels rAF
		visibilityState = 'hidden';
		listeners.get('visibilitychange')?.forEach((fn) => fn());
		expect(scheduler.isRunning).toBe(false);
		expect(raf.pendingCount()).toBe(0);

		// Tab visible -> resumes rAF
		visibilityState = 'visible';
		listeners.get('visibilitychange')?.forEach((fn) => fn());
		expect(scheduler.isRunning).toBe(true);
		expect(raf.pendingCount()).toBe(1);

		// Power OFF -> cancels rAF
		powered = false;
		scheduler.sync();
		expect(scheduler.isRunning).toBe(false);
		expect(raf.pendingCount()).toBe(0);

		unsub();
		expect(listeners.get('visibilitychange')?.size ?? 0).toBe(0);
		scheduler.destroy();
	});
});

describe('AnalogVuMeter ballistics and epsilon deadband', () => {
	it('skips SVG transform writes during silence or sub-deadband movement and writes on real motion', () => {
		const controller = createVuNeedleController(VU_NEEDLE_DEADBAND_DEG);
		const setAttribute = vi.fn();
		const target = { setAttribute };

		// 60 frames of silence at rest (-42 deg) -> 0 DOM attribute writes
		for (let i = 0; i < 60; i++) {
			expect(controller.update(0, target)).toBe(false);
		}
		expect(setAttribute).not.toHaveBeenCalled();

		// Tiny RMS producing < 0.1 deg deflection -> skipped
		expect(controller.update(0.001, target)).toBe(false);
		expect(setAttribute).not.toHaveBeenCalled();

		// Real signal spike -> asymmetric attack (0.35) writes transform
		const moved = controller.update(0.5, target);
		expect(moved).toBe(true);
		expect(setAttribute).toHaveBeenCalledTimes(1);
		const expectedFirstAngle =
			VU_REST_ANGLE_DEG + (0.001 * VU_ATTACK_COEFF + (0.5 - 0.001 * VU_ATTACK_COEFF) * VU_ATTACK_COEFF) * 80;
		expect(controller.lastRenderedAngle).toBeCloseTo(expectedFirstAngle, 3);
		expect(setAttribute).toHaveBeenLastCalledWith(
			'transform',
			`rotate(${controller.lastRenderedAngle} 90 88)`
		);

		// Decay toward 0 eventually stops writing once delta < deadband
		let decayWrites = 0;
		for (let i = 0; i < 120; i++) {
			if (controller.update(0, target)) decayWrites++;
		}
		expect(decayWrites).toBeGreaterThan(0);
		expect(decayWrites).toBeLessThan(120);

		// Verify decay coefficient matches baseline constant
		expect(VU_DECAY_COEFF).toBe(0.08);

		// Reset restores exact rest angle once, then skips redundant resets
		const writesBeforeReset = setAttribute.mock.calls.length;
		const didReset = controller.reset(target);
		expect(didReset).toBe(true);
		expect(setAttribute).toHaveBeenCalledTimes(writesBeforeReset + 1);
		expect(setAttribute).toHaveBeenLastCalledWith('transform', `rotate(${VU_REST_ANGLE_DEG} 90 88)`);
		expect(controller.reset(target)).toBe(false);
	});
});

describe('Component source regression guards', () => {
	it('ensures PhosphorOscilloscope and AnalogVuMeter use shared telemetry without standalone rAF or per-frame $state', () => {
		const scopeSrc = readFileSync(
			resolve(process.cwd(), 'src/lib/components/PhosphorOscilloscope.svelte'),
			'utf8'
		);
		const vuSrc = readFileSync(
			resolve(process.cwd(), 'src/lib/components/AnalogVuMeter.svelte'),
			'utf8'
		);

		expect(scopeSrc).not.toContain('requestAnimationFrame');
		expect(scopeSrc).toContain('radio.subscribeTelemetry');
		expect(scopeSrc).not.toContain('getTimeDomainData()');

		expect(vuSrc).not.toContain('requestAnimationFrame');
		expect(vuSrc).not.toContain('$state(');
		expect(vuSrc).toContain('radio.subscribeTelemetry');
		expect(vuSrc).toContain('bind:this={needleEl}');
	});
});

describe('RadioStore idle dial loop and 1Hz schedule/chronometer timer', () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		radio.power = 'OFF';
		radio.isPaused = false;
		radio.audioState = 'idle';
		radio.segmentElapsedSec = 0;
		radio.naaPulseActive = false;
		radio.setFrequency(710, true);
		radio.destroy();
	});

	it('schedules 0 rAF callbacks when powered on with a stationary dial, and idles again after dial impulse settles', async () => {
		vi.useFakeTimers();
		const raf = installFakeRaf();

		vi.spyOn(radio.audio, 'setPower').mockResolvedValue(undefined);
		vi.spyOn(radio.audio, 'updateTuning').mockImplementation(() => {});
		vi.spyOn(radio.audio, 'playMechanicalDetentClick').mockImplementation(() => {});
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }));
		vi.stubGlobal('window', {
			setTimeout: globalThis.setTimeout,
			clearTimeout: globalThis.clearTimeout
		});

		radio.setFrequency(710, true);
		await radio.togglePower();

		// Powered on (WARMING_UP -> ON) with stationary dial: 0 rAF callbacks scheduled by RadioStore
		expect(raf.totalScheduled()).toBe(0);
		expect(raf.pendingCount()).toBe(0);

		vi.advanceTimersByTime(2500);
		expect(radio.power).toBe('ON');
		expect(raf.totalScheduled()).toBe(0);

		// Applying a dial impulse starts the 60Hz dial loop
		radio.applyDialImpulse(80);
		expect(raf.pendingCount()).toBe(1);

		// Flush frames until dial physics settle completely
		let frames = 0;
		while (raf.pendingCount() > 0 && frames < 300) {
			raf.flushFrame((frames + 1) * 16.67);
			frames++;
		}
		expect(frames).toBeGreaterThan(1);
		expect(frames).toBeLessThan(300);
		expect(raf.pendingCount()).toBe(0);
	});

	it('drives advanceSchedule and NAA time_signal chronometer + 160ms pulse on a 1Hz timer without rAF', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-05-04T02:30:10.500Z'));
		const raf = installFakeRaf();

		vi.spyOn(radio.audio, 'setPower').mockResolvedValue(undefined);
		vi.spyOn(radio.audio, 'updateTuning').mockImplementation(() => {});
		vi.spyOn(radio.audio, 'playMechanicalDetentClick').mockImplementation(() => {});
		vi.spyOn(radio.audio, 'getPlaybackProgress').mockReturnValue(null);
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }));
		vi.stubGlobal('window', {
			setTimeout: globalThis.setTimeout,
			clearTimeout: globalThis.clearTimeout
		});

		// Tune to WCRN-AM and power on
		radio.setFrequency(710, true);
		radio.liveMode = false;
		await radio.togglePower();
		vi.advanceTimersByTime(2500);
		expect(radio.power).toBe('ON');

		// Put into fallback mode and verify 1Hz timer advances segmentElapsedSec with 0 rAF
		radio.audioState = 'fallback';
		const startElapsed = radio.segmentElapsedSec;
		vi.advanceTimersByTime(3100);
		expect(radio.segmentElapsedSec).toBeGreaterThanOrEqual(startElapsed + 3);
		expect(raf.totalScheduled()).toBe(0);

		// Tune to NAA-TIME (980 kHz) at 02:30:16.100Z (within 160ms pulse window)
		radio.setFrequency(980, true);
		expect(radio.chronometerUtc).toBe('02:30:16');
		expect(radio.naaPulseActive).toBe(true);

		// Remaining 60ms of pulse window clears naaPulseActive via targeted timeout
		vi.advanceTimersByTime(70);
		expect(radio.naaPulseActive).toBe(false);

		// Advance past next UTC second boundary (02:30:17.006Z) -> pulse turns ON
		vi.advanceTimersByTime(850);
		expect(radio.chronometerUtc).toBe('02:30:17');
		expect(radio.naaPulseActive).toBe(true);

		// Advance 160ms -> targeted timeout turns pulse OFF without needing a 60Hz loop
		vi.advanceTimersByTime(160);
		expect(radio.naaPulseActive).toBe(false);
		expect(raf.totalScheduled()).toBe(0);
	});
});
