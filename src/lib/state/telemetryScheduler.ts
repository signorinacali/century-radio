import type { TelemetrySnapshot } from '$lib/audio/dspGraph';

export type TelemetryListener = (snapshot: TelemetrySnapshot, now: number) => void;

/**
 * Demand-driven shared requestAnimationFrame scheduler for visual instruments.
 * Samples the audio analyser at most once per animation frame and dispatches
 * the shared TelemetrySnapshot to all subscribed instruments.
 *
 * Automatically pauses when power is off, no subscribers remain, or the
 * browser tab is hidden (`document.visibilityState === 'hidden'`).
 */
export class TelemetryScheduler {
	private readonly listeners = new Set<TelemetryListener>();
	private rafId: number | null = null;
	private visibilityBound = false;

	constructor(
		private readonly sample: () => TelemetrySnapshot,
		private readonly isActive: () => boolean
	) {}

	private readonly onVisibilityChange = (): void => {
		this.sync();
	};

	private isDocumentHidden(): boolean {
		return typeof document !== 'undefined' && document.visibilityState === 'hidden';
	}

	private shouldRun(): boolean {
		return (
			this.isActive() &&
			this.listeners.size > 0 &&
			!this.isDocumentHidden() &&
			typeof requestAnimationFrame !== 'undefined'
		);
	}

	private bindVisibilityListener(): void {
		if (this.visibilityBound || typeof document === 'undefined') return;
		document.addEventListener('visibilitychange', this.onVisibilityChange);
		this.visibilityBound = true;
	}

	private unbindVisibilityListener(): void {
		if (!this.visibilityBound || typeof document === 'undefined') return;
		document.removeEventListener('visibilitychange', this.onVisibilityChange);
		this.visibilityBound = false;
	}

	private readonly tick = (now: number): void => {
		this.rafId = null;
		if (!this.shouldRun()) return;

		const snapshot = this.sample();
		for (const listener of this.listeners) {
			listener(snapshot, now);
		}

		if (this.shouldRun() && this.rafId === null) {
			this.rafId = requestAnimationFrame(this.tick);
		}
	};

	private stopLoop(): void {
		if (this.rafId !== null) {
			if (typeof cancelAnimationFrame !== 'undefined') {
				cancelAnimationFrame(this.rafId);
			}
			this.rafId = null;
		}
	}

	sync(): void {
		if (this.shouldRun()) {
			if (this.rafId === null) {
				this.rafId = requestAnimationFrame(this.tick);
			}
		} else {
			this.stopLoop();
		}
	}

	subscribe(listener: TelemetryListener): () => void {
		this.listeners.add(listener);
		this.bindVisibilityListener();
		this.sync();

		let unsubscribed = false;
		return () => {
			if (unsubscribed) return;
			unsubscribed = true;
			this.listeners.delete(listener);
			if (this.listeners.size === 0) {
				this.unbindVisibilityListener();
			}
			this.sync();
		};
	}

	get isRunning(): boolean {
		return this.rafId !== null;
	}

	get subscriberCount(): number {
		return this.listeners.size;
	}

	destroy(): void {
		this.stopLoop();
		this.listeners.clear();
		this.unbindVisibilityListener();
	}
}
