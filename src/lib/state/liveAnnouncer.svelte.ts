export const DEFAULT_TUNING_DEBOUNCE_MS = 350;
export const DEFAULT_DEDUPE_WINDOW_MS = 250;

export class LiveAnnouncerStore {
	message = $state('');

	private debounceTimer: ReturnType<typeof setTimeout> | null = null;
	private lastNormalizedMessage = '';
	private lastAnnouncedAt = -Infinity;
	private readonly dedupeWindowMs: number;

	constructor(dedupeWindowMs = DEFAULT_DEDUPE_WINDOW_MS) {
		this.dedupeWindowMs = dedupeWindowMs;
	}

	announce(text: string): void {
		const normalized = text.trim();
		if (!normalized) return;

		this.cancelPending();

		const now = Date.now();
		if (
			normalized === this.lastNormalizedMessage &&
			now - this.lastAnnouncedAt < this.dedupeWindowMs
		) {
			return;
		}

		// Alternate a trailing non-breaking space only when repeating the exact same text
		// so Safari/VoiceOver and Chromium/NVDA detect a DOM text mutation and re-announce.
		this.message = this.message === normalized ? `${normalized}\u00A0` : normalized;
		this.lastNormalizedMessage = normalized;
		this.lastAnnouncedAt = now;
	}

	announceDebounced(text: string, delayMs = DEFAULT_TUNING_DEBOUNCE_MS): void {
		const normalized = text.trim();
		if (!normalized) return;

		this.cancelPending();
		this.debounceTimer = setTimeout(() => {
			this.debounceTimer = null;
			this.announce(normalized);
		}, delayMs);
	}

	cancelPending(): void {
		if (this.debounceTimer !== null) {
			clearTimeout(this.debounceTimer);
			this.debounceTimer = null;
		}
	}

	clear(): void {
		this.cancelPending();
		this.message = '';
		this.lastNormalizedMessage = '';
		this.lastAnnouncedAt = -Infinity;
	}

	destroy(): void {
		this.cancelPending();
		this.lastNormalizedMessage = '';
		this.lastAnnouncedAt = -Infinity;
	}
}

export const liveAnnouncer = new LiveAnnouncerStore();
