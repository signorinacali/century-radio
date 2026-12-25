import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CenturyAudioGraph, STANDBY_SUSPEND_DELAY_MS } from '../src/lib/audio/dspGraph';
import type { SignalLockResult } from '../src/lib/physics/dialPhysics';

function createFakeAudioParam(initial = 0) {
	return {
		value: initial,
		cancelScheduledValues: vi.fn(),
		setValueAtTime: vi.fn(),
		linearRampToValueAtTime: vi.fn(),
		setTargetAtTime: vi.fn()
	};
}

function createFakeStandbyAudioContext(options?: {
	suspendImpl?: () => Promise<void>;
	resumeImpl?: () => Promise<void>;
}) {
	let currentTime = 10;
	let state: AudioContextState = 'running';

	const ctx = {
		get currentTime() {
			return currentTime;
		},
		get state() {
			return state;
		},
		setState(next: AudioContextState) {
			state = next;
		},
		advanceTime(sec: number) {
			currentTime += sec;
		},
		suspend: vi.fn(async () => {
			if (options?.suspendImpl) {
				await options.suspendImpl();
			} else {
				state = 'suspended';
			}
		}),
		resume: vi.fn(async () => {
			if (options?.resumeImpl) {
				await options.resumeImpl();
			} else {
				state = 'running';
			}
		}),
		close: vi.fn(async () => {
			state = 'closed';
		})
	};

	const masterWarmupGain = { gain: createFakeAudioParam(0.8) };
	const bedGain = { gain: createFakeAudioParam(0.72) };
	const programCarrierGain = { gain: createFakeAudioParam(0) };
	const staticGain = { gain: createFakeAudioParam(0.16) };
	const heterodyneOsc = { frequency: createFakeAudioParam(800) };
	const heterodyneGain = { gain: createFakeAudioParam(0) };
	const analyser = {
		fftSize: 2048,
		getFloatTimeDomainData: vi.fn((arr: Float32Array) => {
			arr.fill(0);
		})
	};

	return {
		ctx,
		masterWarmupGain,
		bedGain,
		programCarrierGain,
		staticGain,
		heterodyneOsc,
		heterodyneGain,
		analyser
	};
}

function attachFakeGraph(
	graph: CenturyAudioGraph,
	mocks: ReturnType<typeof createFakeStandbyAudioContext>
) {
	const internal = graph as unknown as Record<string, unknown>;
	internal.ctx = mocks.ctx;
	internal.isInitialized = true;
	internal.masterWarmupGain = mocks.masterWarmupGain;
	internal.bedGain = mocks.bedGain;
	internal.programCarrierGain = mocks.programCarrierGain;
	internal.staticGain = mocks.staticGain;
	internal.heterodyneOsc = mocks.heterodyneOsc;
	internal.heterodyneGain = mocks.heterodyneGain;
	internal.analyser = mocks.analyser;
	internal.timeDomainScratch = new Float32Array(new ArrayBuffer(mocks.analyser.fftSize * 4));
}

describe('CenturyAudioGraph standby AudioContext lifecycle', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it('cancels bedGain automation and suspends AudioContext after the standby fade-out delay', async () => {
		const graph = new CenturyAudioGraph();
		const mocks = createFakeStandbyAudioContext();
		attachFakeGraph(graph, mocks);

		await graph.setPower(true, 0.8);
		await graph.setPower(false);

		expect(mocks.masterWarmupGain.gain.cancelScheduledValues).toHaveBeenLastCalledWith(10);
		expect(mocks.masterWarmupGain.gain.setTargetAtTime).toHaveBeenLastCalledWith(0, 10, 0.12);
		expect(mocks.bedGain.gain.cancelScheduledValues).toHaveBeenLastCalledWith(10);
		expect(mocks.bedGain.gain.setTargetAtTime).toHaveBeenLastCalledWith(0, 10, 0.1);

		// Still fading out before 650 ms
		vi.advanceTimersByTime(STANDBY_SUSPEND_DELAY_MS - 1);
		expect(mocks.ctx.suspend).not.toHaveBeenCalled();
		expect(mocks.ctx.state).toBe('running');

		// Suspends once fade-out completes
		vi.advanceTimersByTime(1);
		expect(mocks.ctx.suspend).toHaveBeenCalledTimes(1);
		await Promise.resolve();
		expect(mocks.ctx.state).toBe('suspended');
	});

	it('cancels pending standby suspension on rapid power-off to power-on', async () => {
		const graph = new CenturyAudioGraph();
		const mocks = createFakeStandbyAudioContext();
		attachFakeGraph(graph, mocks);

		await graph.setPower(true, 0.8);
		await graph.setPower(false);

		vi.advanceTimersByTime(300);
		expect(mocks.ctx.suspend).not.toHaveBeenCalled();

		// Power back on before standby timer expires
		await graph.setPower(true, 0.75);
		vi.advanceTimersByTime(STANDBY_SUSPEND_DELAY_MS + 100);

		expect(mocks.ctx.suspend).not.toHaveBeenCalled();
		expect(mocks.ctx.state).toBe('running');
		expect(mocks.masterWarmupGain.gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(
			0.75,
			12.4
		);
	});

	it('awaits in-flight suspend() and resumes before reading currentTime on power-on', async () => {
		let resolveSuspend!: () => void;
		const callOrder: string[] = [];

		const graph = new CenturyAudioGraph();
		const mocks = createFakeStandbyAudioContext({
			suspendImpl: () =>
				new Promise<void>((resolve) => {
					callOrder.push('suspend:start');
					resolveSuspend = () => {
						mocks.ctx.setState('suspended');
						callOrder.push('suspend:done');
						resolve();
					};
				}),
			resumeImpl: async () => {
				callOrder.push('resume:start');
				mocks.ctx.advanceTime(5);
				mocks.ctx.setState('running');
				callOrder.push('resume:done');
			}
		});
		attachFakeGraph(graph, mocks);

		await graph.setPower(true, 0.8);
		await graph.setPower(false);

		// Fire standby timer so ctx.suspend() is in flight
		vi.advanceTimersByTime(STANDBY_SUSPEND_DELAY_MS);
		expect(callOrder).toEqual(['suspend:start']);

		// Power back on while suspend() has not resolved yet
		const powerOnPromise = graph.setPower(true, 0.6);
		expect(mocks.ctx.resume).not.toHaveBeenCalled();

		resolveSuspend();
		await powerOnPromise;

		expect(callOrder).toEqual(['suspend:start', 'suspend:done', 'resume:start', 'resume:done']);
		expect(mocks.ctx.state).toBe('running');
		expect(mocks.ctx.resume).toHaveBeenCalledTimes(1);
		// currentTime advanced from 10 to 15 during resume(), so ramp must start from 15
		expect(mocks.masterWarmupGain.gain.setValueAtTime).toHaveBeenLastCalledWith(0.8, 15);
		expect(mocks.masterWarmupGain.gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(0.6, 17.4);
	});

	it('gates ensureUnlocked() while powered off and resumes when powered on', async () => {
		const graph = new CenturyAudioGraph();
		const mocks = createFakeStandbyAudioContext();
		attachFakeGraph(graph, mocks);

		mocks.ctx.setState('suspended');

		// Powered off (standby): pointer events must not wake AudioContext
		await graph.ensureUnlocked();
		expect(mocks.ctx.resume).not.toHaveBeenCalled();
		expect(mocks.ctx.state).toBe('suspended');

		// Powered on: ensureUnlocked() resumes suspended AudioContext
		await graph.setPower(true, 0.8);
		mocks.ctx.setState('suspended');
		mocks.ctx.resume.mockClear();

		await graph.ensureUnlocked();
		expect(mocks.ctx.resume).toHaveBeenCalledTimes(1);
		expect(mocks.ctx.state).toBe('running');
	});

	it('clears standby timer in destroy() and ignores suspend() rejections after teardown', async () => {
		const graph = new CenturyAudioGraph();
		const mocks = createFakeStandbyAudioContext();
		attachFakeGraph(graph, mocks);

		await graph.setPower(true, 0.8);
		await graph.setPower(false);

		// Destroy before timer fires: suspend() must never be called
		graph.destroy();
		expect(mocks.ctx.close).toHaveBeenCalledTimes(1);

		vi.advanceTimersByTime(STANDBY_SUSPEND_DELAY_MS + 100);
		expect(mocks.ctx.suspend).not.toHaveBeenCalled();

		// Also verify rejected in-flight suspend() is caught cleanly
		const graph2 = new CenturyAudioGraph();
		const mocks2 = createFakeStandbyAudioContext({
			suspendImpl: () => Promise.reject(new Error('InvalidStateError: context closed'))
		});
		attachFakeGraph(graph2, mocks2);

		await graph2.setPower(true, 0.8);
		await graph2.setPower(false);
		vi.advanceTimersByTime(STANDBY_SUSPEND_DELAY_MS);
		await Promise.resolve();
		await Promise.resolve();

		expect(mocks2.ctx.suspend).toHaveBeenCalledTimes(1);
	});

	it('keeps getTimeDomainData() and updateTuning() safe while suspended', async () => {
		const graph = new CenturyAudioGraph();
		const mocks = createFakeStandbyAudioContext();
		attachFakeGraph(graph, mocks);

		await graph.setPower(true, 0.8);
		await graph.setPower(false);
		vi.advanceTimersByTime(STANDBY_SUSPEND_DELAY_MS);
		await Promise.resolve();
		expect(mocks.ctx.state).toBe('suspended');

		const samples = graph.getTimeDomainData();
		expect(samples).toBeInstanceOf(Float32Array);
		expect(mocks.analyser.getFloatTimeDomainData).toHaveBeenCalledTimes(1);

		const lock: SignalLockResult = {
			nearestStation: null,
			distanceKHz: 0,
			signalStrength: 0.75,
			heterodyneHz: 440,
			heterodyneGain: 0.2
		};
		expect(() => graph.updateTuning(lock)).not.toThrow();
		expect(mocks.programCarrierGain.gain.setTargetAtTime).toHaveBeenCalled();
	});
});
