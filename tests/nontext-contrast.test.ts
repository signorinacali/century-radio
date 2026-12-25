import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const APP_CSS_PATH = resolve(import.meta.dirname, '../src/app.css');
const WCAG_NONTEXT_MIN_CONTRAST = 3.0;

type ColorScheme = 'light' | 'dark';
type Skin = 'desk' | 'lab';
type TokenMap = Record<string, { light: string; dark: string }>;

/**
 * Extracts the body of a CSS rule block matching `selector` using balanced brace
 * matching so nested rules (e.g. `&:has(...)`) inside `:root` do not truncate parsing.
 */
function extractRuleBlock(css: string, selector: string): string {
	const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const match = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{`).exec(css);
	if (!match) {
		throw new Error(`Could not find CSS rule block for selector "${selector}" in src/app.css`);
	}

	const openBraceIndex = match.index + match[0].length - 1;
	let depth = 0;
	for (let i = openBraceIndex; i < css.length; i++) {
		const ch = css[i];
		if (ch === '{') {
			depth++;
		} else if (ch === '}') {
			depth--;
			if (depth === 0) {
				return css.slice(openBraceIndex + 1, i);
			}
		}
	}

	throw new Error(`Unclosed CSS rule block for selector "${selector}" in src/app.css`);
}

function parseLightDarkTokens(block: string): TokenMap {
	const tokens: TokenMap = {};
	const regex = /(--cr-[a-z0-9-]+)\s*:\s*light-dark\(\s*(#[0-9a-fA-F]{6})\s*,\s*(#[0-9a-fA-F]{6})\s*\)\s*;/g;

	for (const match of block.matchAll(regex)) {
		const [, name, lightHex, darkHex] = match;
		tokens[name] = {
			light: lightHex.toLowerCase(),
			dark: darkHex.toLowerCase()
		};
	}

	return tokens;
}

function hexToRgb(hex: string): [number, number, number] {
	const clean = hex.replace(/^#/, '');
	if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
		throw new Error(`Invalid 6-digit hex color: ${hex}`);
	}
	return [
		Number.parseInt(clean.slice(0, 2), 16),
		Number.parseInt(clean.slice(2, 4), 16),
		Number.parseInt(clean.slice(4, 6), 16)
	];
}

function channelToLinear(channel8Bit: number): number {
	const srgb = channel8Bit / 255;
	return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

/**
 * WCAG 2.2 relative luminance (https://www.w3.org/TR/WCAG22/#dfn-relative-luminance).
 */
function relativeLuminance(hex: string): number {
	const [r, g, b] = hexToRgb(hex);
	return 0.2126 * channelToLinear(r) + 0.7152 * channelToLinear(g) + 0.0722 * channelToLinear(b);
}

/**
 * WCAG 2.2 contrast ratio (https://www.w3.org/TR/WCAG22/#dfn-contrast-ratio).
 */
function contrastRatio(hexA: string, hexB: string): number {
	const lumA = relativeLuminance(hexA);
	const lumB = relativeLuminance(hexB);
	const lighter = Math.max(lumA, lumB);
	const darker = Math.min(lumA, lumB);
	return (lighter + 0.05) / (darker + 0.05);
}

const BORDER_SURFACES = [
	'--cr-panel',
	'--cr-chassis',
	'--cr-dial-face',
	'--cr-newsprint',
	'--cr-card'
] as const;

const BORDER_STRONG_SURFACES = [
	'--cr-well',
	'--cr-panel',
	'--cr-chassis',
	'--cr-dial-face'
] as const;

const TRACK_SURFACES = [
	'--cr-well',
	'--cr-panel',
	'--cr-chassis',
	'--cr-newsprint',
	'--cr-card'
] as const;

const NONTEXT_PAIRS: ReadonlyArray<{ token: string; surface: string }> = [
	...BORDER_SURFACES.map((surface) => ({ token: '--cr-border', surface })),
	...BORDER_STRONG_SURFACES.map((surface) => ({ token: '--cr-border-strong', surface })),
	...TRACK_SURFACES.map((surface) => ({ token: '--cr-track', surface }))
];

const cssSource = readFileSync(APP_CSS_PATH, 'utf8');
const skinTokens: Record<Skin, TokenMap> = {
	desk: parseLightDarkTokens(extractRuleBlock(cssSource, ':root')),
	lab: parseLightDarkTokens(extractRuleBlock(cssSource, '[data-skin="lab"]'))
};

const THEMES: ReadonlyArray<{ skin: Skin; scheme: ColorScheme }> = [
	{ skin: 'desk', scheme: 'light' },
	{ skin: 'desk', scheme: 'dark' },
	{ skin: 'lab', scheme: 'light' },
	{ skin: 'lab', scheme: 'dark' }
];

describe('WCAG 2.2 SC 1.4.11 non-text contrast tokens in src/app.css', () => {
	it('verifies all 56 border and track token-to-surface pairs meet >= 3.0:1 across all four themes', () => {
		const failures: string[] = [];
		let checkedCount = 0;

		for (const { skin, scheme } of THEMES) {
			const tokens = skinTokens[skin];
			for (const { token, surface } of NONTEXT_PAIRS) {
				const fg = tokens[token]?.[scheme];
				const bg = tokens[surface]?.[scheme];
				expect(fg, `Missing token ${token} in ${skin} ${scheme}`).toBeDefined();
				expect(bg, `Missing surface ${surface} in ${skin} ${scheme}`).toBeDefined();

				const ratio = contrastRatio(fg, bg);
				checkedCount++;

				if (ratio < WCAG_NONTEXT_MIN_CONTRAST) {
					failures.push(
						`${skin} ${scheme}: ${token} (${fg}) vs ${surface} (${bg}) = ${ratio.toFixed(2)}:1 (< ${WCAG_NONTEXT_MIN_CONTRAST.toFixed(1)}:1)`
					);
				}
			}
		}

		expect(checkedCount).toBe(56);
		expect(failures).toEqual([]);
	});

	it('verifies --cr-accent meets >= 3.0:1 against --cr-well for progress.century-progress fill in all four themes', () => {
		const failures: string[] = [];

		for (const { skin, scheme } of THEMES) {
			const tokens = skinTokens[skin];
			const accent = tokens['--cr-accent']?.[scheme];
			const well = tokens['--cr-well']?.[scheme];
			expect(accent, `Missing --cr-accent in ${skin} ${scheme}`).toBeDefined();
			expect(well, `Missing --cr-well in ${skin} ${scheme}`).toBeDefined();

			const ratio = contrastRatio(accent, well);
			if (ratio < WCAG_NONTEXT_MIN_CONTRAST) {
				failures.push(
					`${skin} ${scheme}: --cr-accent (${accent}) vs --cr-well (${well}) = ${ratio.toFixed(2)}:1 (< ${WCAG_NONTEXT_MIN_CONTRAST.toFixed(1)}:1)`
				);
			}
		}

		expect(failures).toEqual([]);
	});

	it('defines a 1px --cr-border-strong boundary and --cr-well interior on progress.century-progress', () => {
		const progressBlock = extractRuleBlock(cssSource, 'progress.century-progress');
		expect(progressBlock).toMatch(/border\s*:\s*1px\s+solid\s+var\(--cr-border-strong\)\s*;/);
		expect(progressBlock).toMatch(/background\s*:\s*var\(--cr-well\)\s*;/);
	});
});
