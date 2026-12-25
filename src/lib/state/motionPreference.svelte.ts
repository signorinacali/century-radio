import type { PowerState } from './radioStore.svelte';

export const MOTION_STORAGE_KEY = 'century-radio-motion';
export type MotionOverride = 'reduce' | 'no-preference';

export function parseMotionOverride(raw: string | null | undefined): MotionOverride | null {
	if (raw === 'reduce' || raw === 'no-preference') {
		return raw;
	}
	return null;
}

export function computeShouldAnimateTelemetry(
	power: PowerState,
	isPaused: boolean,
	isReducedMotion: boolean
): boolean {
	return power !== 'OFF' && !isPaused && !isReducedMotion;
}

interface MediaQueryListLike {
	matches: boolean;
	addEventListener?: (type: 'change', listener: (event: MediaQueryListEvent) => void) => void;
	removeEventListener?: (type: 'change', listener: (event: MediaQueryListEvent) => void) => void;
	addListener?: (listener: (event: MediaQueryListEvent) => void) => void;
	removeListener?: (listener: (event: MediaQueryListEvent) => void) => void;
}

interface WindowLike {
	matchMedia?: (query: string) => MediaQueryListLike;
	localStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
	addEventListener?: (type: 'storage', listener: (event: StorageEvent) => void) => void;
	removeEventListener?: (type: 'storage', listener: (event: StorageEvent) => void) => void;
}

function getDefaultWindow(): WindowLike | undefined {
	return typeof window !== 'undefined' ? window : undefined;
}

export class MotionPreferenceStore {
	systemReducedMotion = $state(false);
	userOverride = $state<MotionOverride | null>(null);

	get isReducedMotion(): boolean {
		return this.userOverride !== null
			? this.userOverride === 'reduce'
			: this.systemReducedMotion;
	}

	connect(win: WindowLike | undefined = getDefaultWindow()): () => void {
		if (!win) {
			return () => {};
		}

		try {
			this.userOverride = parseMotionOverride(win.localStorage?.getItem(MOTION_STORAGE_KEY));
		} catch {
			this.userOverride = null;
		}

		let mql: MediaQueryListLike | null = null;
		const onMediaChange = (event: MediaQueryListEvent) => {
			this.systemReducedMotion = event.matches;
		};

		try {
			if (typeof win.matchMedia === 'function') {
				mql = win.matchMedia('(prefers-reduced-motion: reduce)');
				this.systemReducedMotion = Boolean(mql.matches);
				if (typeof mql.addEventListener === 'function') {
					mql.addEventListener('change', onMediaChange);
				} else if (typeof mql.addListener === 'function') {
					mql.addListener(onMediaChange);
				}
			}
		} catch {
			this.systemReducedMotion = false;
		}

		const onStorage = (event: StorageEvent) => {
			if (event.key !== MOTION_STORAGE_KEY) return;
			this.userOverride = parseMotionOverride(event.newValue);
		};

		win.addEventListener?.('storage', onStorage);

		return () => {
			if (mql) {
				if (typeof mql.removeEventListener === 'function') {
					mql.removeEventListener('change', onMediaChange);
				} else if (typeof mql.removeListener === 'function') {
					mql.removeListener(onMediaChange);
				}
			}
			win.removeEventListener?.('storage', onStorage);
		};
	}

	setOverride(next: MotionOverride | null, win: WindowLike | undefined = getDefaultWindow()): void {
		this.userOverride = next;
		if (!win?.localStorage) return;
		try {
			if (next === null) {
				win.localStorage.removeItem(MOTION_STORAGE_KEY);
			} else {
				win.localStorage.setItem(MOTION_STORAGE_KEY, next);
			}
		} catch {}
	}

	toggle(win: WindowLike | undefined = getDefaultWindow()): void {
		const targetReduced = !this.isReducedMotion;
		if (targetReduced === this.systemReducedMotion) {
			this.setOverride(null, win);
		} else {
			this.setOverride(targetReduced ? 'reduce' : 'no-preference', win);
		}
	}
}

export const motionPreference = new MotionPreferenceStore();
