import { describe, expect, it } from 'vitest';
import {
	INTERACTIVE_TARGET_SELECTOR,
	isInteractiveShortcutTarget,
	parseShortcutsEnabled,
	shouldHandleGlobalShortcut,
	type ShortcutEventLike,
	type ShortcutTargetLike
} from '../src/lib/utils/keyboardShortcuts';

function createMockElement(options: {
	tagName?: string;
	href?: string;
	role?: string;
	contentEditable?: string;
	isContentEditable?: boolean;
	parent?: ShortcutTargetLike | null;
}): ShortcutTargetLike {
	const tag = (options.tagName ?? 'DIV').toLowerCase();
	const matchesSimpleSelector = (selector: string): boolean => {
		const trimmed = selector.trim();
		if (trimmed === tag) return true;
		if (trimmed === 'a[href]') return tag === 'a' && typeof options.href === 'string';
		const roleMatch = /^\[role="([^"]+)"\]$/.exec(trimmed);
		if (roleMatch) return options.role === roleMatch[1];
		const ceMatch = /^\[contenteditable="([^"]*)"\]$/.exec(trimmed);
		if (ceMatch) return options.contentEditable === ceMatch[1];
		return false;
	};

	const node: ShortcutTargetLike = {
		tagName: tag.toUpperCase(),
		isContentEditable:
			options.isContentEditable ??
			(options.contentEditable === '' ||
				options.contentEditable === 'true' ||
				options.contentEditable === 'plaintext-only' ||
				Boolean(options.parent?.isContentEditable)),
		parentElement: options.parent ?? null,
		closest(selectorList: string): ShortcutTargetLike | null {
			const selectors = selectorList.split(',');
			if (selectors.some((sel) => matchesSimpleSelector(sel))) {
				return node;
			}
			return options.parent?.closest ? (options.parent.closest(selectorList) as ShortcutTargetLike | null) : null;
		}
	};

	return node;
}

function createKeyEvent(overrides: Partial<ShortcutEventLike> = {}): ShortcutEventLike {
	return {
		key: 'p',
		defaultPrevented: false,
		isComposing: false,
		keyCode: 80,
		ctrlKey: false,
		metaKey: false,
		altKey: false,
		shiftKey: false,
		target: createMockElement({ tagName: 'BODY' }),
		...overrides
	};
}

describe('parseShortcutsEnabled', () => {
	it('defaults to true when unset or set to true', () => {
		expect(parseShortcutsEnabled(null)).toBe(true);
		expect(parseShortcutsEnabled(undefined)).toBe(true);
		expect(parseShortcutsEnabled('true')).toBe(true);
		expect(parseShortcutsEnabled('')).toBe(true);
	});

	it('returns false only when explicitly persisted as false', () => {
		expect(parseShortcutsEnabled('false')).toBe(false);
	});
});

describe('shouldHandleGlobalShortcut', () => {
	it('allows unmodified single-key shortcuts on non-interactive targets when enabled', () => {
		expect(shouldHandleGlobalShortcut(createKeyEvent({ key: 'p' }), true)).toBe(true);
		expect(shouldHandleGlobalShortcut(createKeyEvent({ key: 'P', shiftKey: true }), true)).toBe(true);
		expect(shouldHandleGlobalShortcut(createKeyEvent({ key: 'm' }), true)).toBe(true);
		expect(shouldHandleGlobalShortcut(createKeyEvent({ key: 'v' }), true)).toBe(true);
		expect(shouldHandleGlobalShortcut(createKeyEvent({ key: '1' }), true)).toBe(true);
		expect(shouldHandleGlobalShortcut(createKeyEvent({ key: ' ' }), true)).toBe(true);
		expect(shouldHandleGlobalShortcut(createKeyEvent({ target: null }), true)).toBe(true);
	});

	it('blocks all shortcuts when shortcutsEnabled is false', () => {
		expect(shouldHandleGlobalShortcut(createKeyEvent({ key: 'p' }), false)).toBe(false);
		expect(shouldHandleGlobalShortcut(createKeyEvent({ key: ' ' }), false)).toBe(false);
		expect(shouldHandleGlobalShortcut(createKeyEvent({ key: '1' }), false)).toBe(false);
	});

	it('blocks shortcuts when defaultPrevented is true', () => {
		expect(shouldHandleGlobalShortcut(createKeyEvent({ defaultPrevented: true }), true)).toBe(false);
	});

	it('blocks shortcuts during IME composition', () => {
		expect(shouldHandleGlobalShortcut(createKeyEvent({ isComposing: true }), true)).toBe(false);
		expect(shouldHandleGlobalShortcut(createKeyEvent({ keyCode: 229 }), true)).toBe(false);
	});

	it('passes through browser and OS modifier shortcuts (Ctrl, Meta, Alt)', () => {
		expect(shouldHandleGlobalShortcut(createKeyEvent({ key: 'p', ctrlKey: true }), true)).toBe(false);
		expect(shouldHandleGlobalShortcut(createKeyEvent({ key: 'v', metaKey: true }), true)).toBe(false);
		expect(shouldHandleGlobalShortcut(createKeyEvent({ key: '1', altKey: true }), true)).toBe(false);
		expect(shouldHandleGlobalShortcut(createKeyEvent({ key: ' ', ctrlKey: true }), true)).toBe(false);
	});

	it('excludes native interactive elements including summary and links with href', () => {
		const tags = ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'SUMMARY'];
		for (const tagName of tags) {
			const target = createMockElement({ tagName });
			expect(shouldHandleGlobalShortcut(createKeyEvent({ key: ' ', target }), true)).toBe(false);
		}

		const linkWithHref = createMockElement({ tagName: 'A', href: 'https://example.com' });
		expect(shouldHandleGlobalShortcut(createKeyEvent({ key: 'p', target: linkWithHref }), true)).toBe(false);

		const anchorWithoutHref = createMockElement({ tagName: 'A' });
		expect(shouldHandleGlobalShortcut(createKeyEvent({ key: 'p', target: anchorWithoutHref }), true)).toBe(true);
	});

	it('excludes descendant span targets inside <summary> disclosures', () => {
		const summary = createMockElement({ tagName: 'SUMMARY' });
		const outerSpan = createMockElement({ tagName: 'SPAN', parent: summary });
		const innerSpan = createMockElement({ tagName: 'SPAN', parent: outerSpan });

		expect(shouldHandleGlobalShortcut(createKeyEvent({ key: ' ', target: outerSpan }), true)).toBe(false);
		expect(shouldHandleGlobalShortcut(createKeyEvent({ key: ' ', target: innerSpan }), true)).toBe(false);
		expect(shouldHandleGlobalShortcut(createKeyEvent({ key: 'p', target: innerSpan }), true)).toBe(false);
	});

	it('excludes interactive ARIA roles and their descendants', () => {
		const roles = ['tab', 'button', 'link', 'slider', 'switch'];
		for (const role of roles) {
			const host = createMockElement({ tagName: 'DIV', role });
			const child = createMockElement({ tagName: 'SPAN', parent: host });
			expect(shouldHandleGlobalShortcut(createKeyEvent({ key: ' ', target: host }), true)).toBe(false);
			expect(shouldHandleGlobalShortcut(createKeyEvent({ key: ' ', target: child }), true)).toBe(false);
		}
	});

	it('excludes contenteditable elements and their descendants', () => {
		const editable = createMockElement({ tagName: 'DIV', contentEditable: 'true' });
		const editableChild = createMockElement({ tagName: 'SPAN', parent: editable });
		const directFlag = { isContentEditable: true };

		expect(shouldHandleGlobalShortcut(createKeyEvent({ key: 'p', target: editable }), true)).toBe(false);
		expect(shouldHandleGlobalShortcut(createKeyEvent({ key: 'p', target: editableChild }), true)).toBe(false);
		expect(shouldHandleGlobalShortcut(createKeyEvent({ key: 'p', target: directFlag }), true)).toBe(false);
	});

	it('exposes the expected interactive selector list for closest() checks', () => {
		expect(INTERACTIVE_TARGET_SELECTOR).toContain('summary');
		expect(INTERACTIVE_TARGET_SELECTOR).toContain('a[href]');
		expect(INTERACTIVE_TARGET_SELECTOR).toContain('[role="tab"]');
		expect(INTERACTIVE_TARGET_SELECTOR).toContain('[role="switch"]');
		expect(isInteractiveShortcutTarget(null)).toBe(false);
	});
});
