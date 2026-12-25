import { render } from 'svelte/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import LiveConsolePanel from '../src/lib/components/LiveConsolePanel.svelte';
import MotionToggle from '../src/lib/components/MotionToggle.svelte';
import {
	computeShouldAnimateTelemetry,
	MOTION_STORAGE_KEY,
	MotionPreferenceStore,
	motionPreference,
	parseMotionOverride
} from '../src/lib/state/motionPreference.svelte';
import { radio } from '../src/lib/state/radioStore.svelte';

function createMockWindow(options: {
	systemReduced?: boolean;
	initialStorage?: Record<string, string>;
	legacyMatchMedia?: boolean;
	throwStorage?: boolean;
} = {}) {
	const store = new Map<string, string>(Object.entries(options.initialStorage ?? {}));
	const mediaListeners = new Set<(e: MediaQueryListEvent) => void>();
	const storageListeners = new Set<(e: StorageEvent) => void>();

	const mql = {
		matches: options.systemReduced ?? false,
		...(options.legacyMatchMedia
			? {
					addListener(fn: (e: MediaQueryListEvent) => void) {
						mediaListeners.add(fn);
					},
					removeListener(fn: (e: MediaQueryListEvent) => void) {
						mediaListeners.delete(fn);
					}
				}
			: {
					addEventListener(_type: 'change', fn: (e: MediaQueryListEvent) => void) {
						mediaListeners.add(fn);
					},
					removeEventListener(_type: 'change', fn: (e: MediaQueryListEvent) => void) {
						mediaListeners.delete(fn);
					}
				})
	};

	const localStorage = {
		getItem(key: string) {
			if (options.throwStorage) throw new Error('Storage blocked');
			return store.get(key) ?? null;
		},
		setItem(key: string, value: string) {
			if (options.throwStorage) throw new Error('Storage blocked');
			store.set(key, value);
		},
		removeItem(key: string) {
			if (options.throwStorage) throw new Error('Storage blocked');
			store.delete(key);
		}
	};

	const win = {
		matchMedia: vi.fn(() => mql),
		localStorage,
		addEventListener(_type: 'storage', fn: (e: StorageEvent) => void) {
			storageListeners.add(fn);
		},
		removeEventListener(_type: 'storage', fn: (e: StorageEvent) => void) {
			storageListeners.delete(fn);
		}
	};

	return {
		win,
		store,
		mediaListeners,
		storageListeners,
		emitMediaChange(matches: boolean) {
			mql.matches = matches;
			for (const fn of mediaListeners) {
				fn({ matches } as MediaQueryListEvent);
			}
		},
		emitStorage(key: string | null, newValue: string | null) {
			for (const fn of storageListeners) {
				fn({ key, newValue } as StorageEvent);
			}
		}
	};
}

describe('parseMotionOverride and computeShouldAnimateTelemetry', () => {
	it('parses only valid motion override values', () => {
		expect(parseMotionOverride('reduce')).toBe('reduce');
		expect(parseMotionOverride('no-preference')).toBe('no-preference');
		expect(parseMotionOverride(null)).toBeNull();
		expect(parseMotionOverride(undefined)).toBeNull();
		expect(parseMotionOverride('invalid')).toBeNull();
	});

	it('returns true only when powered on, unpaused, and not reduced motion', () => {
		expect(computeShouldAnimateTelemetry('ON', false, false)).toBe(true);
		expect(computeShouldAnimateTelemetry('WARMING_UP', false, false)).toBe(true);
		expect(computeShouldAnimateTelemetry('OFF', false, false)).toBe(false);
		expect(computeShouldAnimateTelemetry('ON', true, false)).toBe(false);
		expect(computeShouldAnimateTelemetry('ON', false, true)).toBe(false);
		expect(computeShouldAnimateTelemetry('WARMING_UP', false, true)).toBe(false);
	});
});

describe('MotionPreferenceStore', () => {
	it('is SSR-safe when window is undefined', () => {
		const pref = new MotionPreferenceStore();
		const disconnect = pref.connect(undefined);
		expect(pref.isReducedMotion).toBe(false);
		pref.toggle(undefined);
		expect(pref.isReducedMotion).toBe(true);
		disconnect();
	});

	it('detects OS prefers-reduced-motion: reduce and reacts to live media changes', () => {
		const env = createMockWindow({ systemReduced: true });
		const pref = new MotionPreferenceStore();
		const disconnect = pref.connect(env.win);

		expect(env.win.matchMedia).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)');
		expect(pref.systemReducedMotion).toBe(true);
		expect(pref.isReducedMotion).toBe(true);

		env.emitMediaChange(false);
		expect(pref.isReducedMotion).toBe(false);

		disconnect();
		expect(env.mediaListeners.size).toBe(0);
		expect(env.storageListeners.size).toBe(0);
	});

	it('supports legacy MediaQueryList addListener/removeListener fallback', () => {
		const env = createMockWindow({ systemReduced: false, legacyMatchMedia: true });
		const pref = new MotionPreferenceStore();
		const disconnect = pref.connect(env.win);

		expect(pref.isReducedMotion).toBe(false);
		env.emitMediaChange(true);
		expect(pref.isReducedMotion).toBe(true);

		disconnect();
		expect(env.mediaListeners.size).toBe(0);
	});

	it('persists user override in localStorage and syncs across tabs via storage events', () => {
		const env = createMockWindow({ systemReduced: false });
		const pref = new MotionPreferenceStore();
		const disconnect = pref.connect(env.win);

		// Toggle ON (freeze meters)
		pref.toggle(env.win);
		expect(pref.isReducedMotion).toBe(true);
		expect(env.store.get(MOTION_STORAGE_KEY)).toBe('reduce');

		// Toggle OFF (matches system false -> removes override key)
		pref.toggle(env.win);
		expect(pref.isReducedMotion).toBe(false);
		expect(env.store.has(MOTION_STORAGE_KEY)).toBe(false);

		// Cross-tab storage event enables freeze
		env.emitStorage(MOTION_STORAGE_KEY, 'reduce');
		expect(pref.isReducedMotion).toBe(true);

		// Cross-tab storage event for unrelated key is ignored
		env.emitStorage('other-key', 'no-preference');
		expect(pref.isReducedMotion).toBe(true);

		// Cross-tab storage clear reverts to system
		env.emitStorage(MOTION_STORAGE_KEY, null);
		expect(pref.isReducedMotion).toBe(false);

		disconnect();
	});

	it('allows explicitly overriding OS reduced motion and restores saved override on reload', () => {
		const env = createMockWindow({
			systemReduced: true,
			initialStorage: { [MOTION_STORAGE_KEY]: 'no-preference' }
		});
		const pref = new MotionPreferenceStore();
		const disconnect = pref.connect(env.win);

		expect(pref.systemReducedMotion).toBe(true);
		expect(pref.userOverride).toBe('no-preference');
		expect(pref.isReducedMotion).toBe(false);

		// Toggle back to reduced -> matches OS -> removes override key
		pref.toggle(env.win);
		expect(pref.isReducedMotion).toBe(true);
		expect(env.store.has(MOTION_STORAGE_KEY)).toBe(false);

		disconnect();
	});

	it('handles blocked localStorage gracefully without throwing', () => {
		const env = createMockWindow({ systemReduced: false, throwStorage: true });
		const pref = new MotionPreferenceStore();
		const disconnect = pref.connect(env.win);

		expect(() => pref.toggle(env.win)).not.toThrow();
		expect(pref.isReducedMotion).toBe(true);

		disconnect();
	});
});

describe('RadioStore telemetry gating and NAA-TIME chronometer', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		radio.power = 'OFF';
		radio.isPaused = false;
		radio.naaPulseActive = false;
		motionPreference.systemReducedMotion = false;
		motionPreference.userOverride = null;
	});

	it('computes shouldAnimateTelemetry from power, pause, and motionPreference', () => {
		expect(radio.shouldAnimateTelemetry).toBe(false);

		radio.power = 'ON';
		expect(radio.shouldAnimateTelemetry).toBe(true);

		radio.isPaused = true;
		expect(radio.shouldAnimateTelemetry).toBe(false);

		radio.isPaused = false;
		motionPreference.userOverride = 'reduce';
		expect(radio.shouldAnimateTelemetry).toBe(false);

		motionPreference.userOverride = 'no-preference';
		motionPreference.systemReducedMotion = true;
		expect(radio.shouldAnimateTelemetry).toBe(true);
	});

	it('keeps NAA-TIME chronometer text updating while suppressing 1 Hz naaPulseActive blink when frozen', () => {
		const naaStation = radio.stations.find((s) => s.programMode === 'time_signal');
		expect(naaStation).toBeDefined();
		radio.tuneToStation(naaStation!);
		radio.power = 'ON';

		// Freeze at a timestamp inside the 160ms pulse window (sec 10, ms 50)
		vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 0, 1, 12, 34, 10, 50));

		const internal = radio as unknown as { updateChronometer: () => void };

		// With animation enabled, naaPulseActive pulses true
		motionPreference.userOverride = null;
		motionPreference.systemReducedMotion = false;
		internal.updateChronometer();
		expect(radio.naaPulseActive).toBe(true);
		expect(radio.chronometerUtc).toBe('12:34:10');
		expect(radio.chronometerEst).toBe('07:34:10');

		// With reduced motion enabled, naaPulseActive stays false while clock still updates
		motionPreference.userOverride = 'reduce';
		vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 0, 1, 12, 34, 11, 50));
		internal.updateChronometer();
		expect(radio.naaPulseActive).toBe(false);
		expect(radio.chronometerUtc).toBe('12:34:11');
		expect(radio.chronometerEst).toBe('07:34:11');

		// LiveConsolePanel renders steady green indicator when powered ON & frozen
		const { body } = render(LiveConsolePanel, { props: { variant: 'desk' } });
		expect(body).toContain('1 Hz Arlington Sync');
		expect(body).toContain('background-color: #22c55e; opacity: 1;');
	});
});

describe('MotionToggle component', () => {
	afterEach(() => {
		motionPreference.systemReducedMotion = false;
		motionPreference.userOverride = null;
	});

	it('renders accessible button with aria-pressed="false" by default and "true" when reduced motion is active', () => {
		const { body: normal } = render(MotionToggle);
		expect(normal).toContain('<button');
		expect(normal).toContain('type="button"');
		expect(normal).toContain('aria-pressed="false"');
		expect(normal).toContain('century-control');
		expect(normal).toContain('century-tap');
		expect(normal).toContain('Freeze meters');

		motionPreference.userOverride = 'reduce';
		const { body: frozen } = render(MotionToggle);
		expect(frozen).toContain('aria-pressed="true"');
		expect(frozen).toContain('Freeze meters');
	});
});
