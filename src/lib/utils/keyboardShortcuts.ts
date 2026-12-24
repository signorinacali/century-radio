export const SHORTCUTS_STORAGE_KEY = 'century-radio-shortcuts';

export const INTERACTIVE_TARGET_SELECTOR = [
	'input',
	'textarea',
	'select',
	'button',
	'summary',
	'a[href]',
	'[role="tab"]',
	'[role="button"]',
	'[role="link"]',
	'[role="slider"]',
	'[role="switch"]',
	'[contenteditable=""]',
	'[contenteditable="true"]',
	'[contenteditable="plaintext-only"]'
].join(', ');

const FALLBACK_INTERACTIVE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'SUMMARY']);

export interface ShortcutTargetLike {
	isContentEditable?: boolean;
	tagName?: string;
	closest?: (selector: string) => unknown;
	parentElement?: ShortcutTargetLike | null;
}

export interface ShortcutEventLike {
	key: string;
	defaultPrevented?: boolean;
	isComposing?: boolean;
	keyCode?: number;
	ctrlKey?: boolean;
	metaKey?: boolean;
	altKey?: boolean;
	shiftKey?: boolean;
	target?: EventTarget | ShortcutTargetLike | null;
}

/**
 * Parses the persisted localStorage value for keyboard shortcuts.
 * Defaults to `true` unless explicitly stored as `'false'`.
 */
export function parseShortcutsEnabled(raw: string | null | undefined): boolean {
	return raw !== 'false';
}

/**
 * Returns true if the event target is (or is nested inside) an interactive
 * control or editable surface where global single-key shortcuts must not fire.
 */
export function isInteractiveShortcutTarget(
	target: EventTarget | ShortcutTargetLike | null | undefined
): boolean {
	if (!target || typeof target !== 'object') {
		return false;
	}

	const candidate = target as ShortcutTargetLike;
	if (candidate.isContentEditable) {
		return true;
	}

	const element =
		typeof candidate.closest === 'function' ? candidate : (candidate.parentElement ?? null);

	if (element) {
		if (element.isContentEditable) {
			return true;
		}
		if (typeof element.closest === 'function') {
			return Boolean(element.closest(INTERACTIVE_TARGET_SELECTOR));
		}
	}

	if (typeof candidate.tagName === 'string') {
		return FALLBACK_INTERACTIVE_TAGS.has(candidate.tagName.toUpperCase());
	}

	return false;
}

/**
 * Evaluates whether a window keydown event should trigger a global radio shortcut.
 */
export function shouldHandleGlobalShortcut(
	e: ShortcutEventLike,
	shortcutsEnabled: boolean
): boolean {
	if (!shortcutsEnabled) {
		return false;
	}
	if (e.defaultPrevented) {
		return false;
	}
	if (e.isComposing || e.keyCode === 229) {
		return false;
	}
	if (e.ctrlKey || e.metaKey || e.altKey) {
		return false;
	}
	if (isInteractiveShortcutTarget(e.target)) {
		return false;
	}
	return true;
}
