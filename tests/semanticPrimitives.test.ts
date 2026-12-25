import { createRawSnippet } from 'svelte';
import { render } from 'svelte/server';
import { afterEach, describe, expect, it } from 'vitest';
import ArchiveTabs from '../src/lib/components/ArchiveTabs.svelte';
import BraunLabSkin from '../src/lib/components/BraunLabSkin.svelte';
import BroadcasterDeskSkin from '../src/lib/components/BroadcasterDeskSkin.svelte';
import LiveConsolePanel from '../src/lib/components/LiveConsolePanel.svelte';
import ScrollRegion from '../src/lib/components/ScrollRegion.svelte';
import SectionHeading from '../src/lib/components/SectionHeading.svelte';
import { radio } from '../src/lib/state/radioStore.svelte';

function textSnippet(text: string) {
	return createRawSnippet(() => ({
		render: () => `<span>${text}</span>`
	}));
}

function extractHeadingLevels(html: string): number[] {
	return Array.from(html.matchAll(/<h([1-6])\b/g), (match) => Number(match[1]));
}

afterEach(() => {
	// Reset tuned frequency back to default WCRN-AM broadcast station
	const wcrn = radio.stations.find((s) => s.programMode === 'broadcast');
	if (wcrn) {
		radio.tuneToStation(wcrn);
	}
});

describe('SectionHeading primitive', () => {
	it('renders semantic h2, h3, and h4 elements with optional id and classes', () => {
		const h2 = render(SectionHeading, {
			props: {
				level: 2,
				id: 'date-heading',
				class: 'font-editorial text-2xl',
				children: textSnippet('March 15, 1926')
			}
		});
		expect(h2.body).toContain('<h2');
		expect(h2.body).toContain('id="date-heading"');
		expect(h2.body).toContain('class="font-editorial text-2xl"');
		expect(h2.body).toContain('March 15, 1926');

		const h3 = render(SectionHeading, {
			props: {
				level: 3,
				visuallyHidden: true,
				id: 'archive-heading',
				children: textSnippet('Archival Clippings')
			}
		});
		expect(h3.body).toContain('<h3');
		expect(h3.body).toContain('id="archive-heading"');
		expect(h3.body).toContain('class="visually-hidden"');
		expect(h3.body).toContain('Archival Clippings');

		const h4 = render(SectionHeading, {
			props: {
				level: 4,
				class: 'text-base',
				children: textSnippet('Clipping Headline')
			}
		});
		expect(h4.body).toContain('<h4');
		expect(h4.body).toContain('class="text-base"');
		expect(h4.body).toContain('Clipping Headline');
	});
});

describe('ArchiveTabs primitive', () => {
	const tabs = [
		{
			id: 'clippings',
			tabId: 'desk-tab-clippings',
			panelId: 'desk-panel-clippings',
			label: 'Press Clippings (0)',
			panel: textSnippet('No archival clippings')
		},
		{
			id: 'schedule',
			tabId: 'desk-tab-schedule',
			panelId: 'desk-panel-schedule',
			label: 'Program Guide (5)',
			panel: textSnippet('Program schedule content')
		}
	];

	it('wires aria-controls, id, aria-labelledby, roving tabindex, and active tabpanel tabindex="0"', () => {
		const { body } = render(ArchiveTabs, {
			props: {
				tabs,
				ariaLabel: 'Editorial Desk Views',
				tablistClass: 'px-3 pt-1'
			}
		});

		expect(body).toContain('role="tablist"');
		expect(body).toContain('aria-label="Editorial Desk Views"');
		expect(body).toContain('class="century-tablist px-3 pt-1"');

		// First tab active
		expect(body).toMatch(
			/<button[^>]*role="tab"[^>]*id="desk-tab-clippings"[^>]*aria-controls="desk-panel-clippings"[^>]*aria-selected="true"[^>]*tabindex="0"/
		);
		// Second tab inactive
		expect(body).toMatch(
			/<button[^>]*role="tab"[^>]*id="desk-tab-schedule"[^>]*aria-controls="desk-panel-schedule"[^>]*aria-selected="false"[^>]*tabindex="-1"/
		);

		// First tabpanel active and keyboard focusable
		expect(body).toMatch(
			/<div[^>]*role="tabpanel"[^>]*id="desk-panel-clippings"[^>]*aria-labelledby="desk-tab-clippings"[^>]*tabindex="0"/
		);
		expect(body).not.toMatch(/<div[^>]*id="desk-panel-clippings"[^>]*hidden=/);

		// Second tabpanel hidden with until-found and not in tab order
		expect(body).toMatch(
			/<div[^>]*role="tabpanel"[^>]*id="desk-panel-schedule"[^>]*aria-labelledby="desk-tab-schedule"[^>]*hidden="until-found"/
		);
		expect(body).not.toMatch(/<div[^>]*id="desk-panel-schedule"[^>]*tabindex="0"/);
	});

	it('respects an explicit activeTabId prop', () => {
		const { body } = render(ArchiveTabs, {
			props: {
				tabs,
				activeTabId: 'schedule',
				ariaLabel: 'Editorial Desk Views'
			}
		});

		expect(body).toMatch(
			/<button[^>]*id="desk-tab-schedule"[^>]*aria-selected="true"[^>]*tabindex="0"/
		);
		expect(body).toMatch(
			/<div[^>]*id="desk-panel-schedule"[^>]*aria-labelledby="desk-tab-schedule"[^>]*tabindex="0"/
		);
		expect(body).toMatch(/<div[^>]*id="desk-panel-clippings"[^>]*hidden="until-found"/);
	});
});

describe('ScrollRegion primitive', () => {
	it('renders role="region", tabindex="0", century-scroll class, and aria-label', () => {
		const { body } = render(ScrollRegion, {
			props: {
				ariaLabel: 'Press clippings list',
				class: 'max-h-72 overflow-y-auto',
				children: textSnippet('Clipping item')
			}
		});

		expect(body).toContain('role="region"');
		expect(body).toContain('tabindex="0"');
		expect(body).toContain('aria-label="Press clippings list"');
		expect(body).toContain('class="century-scroll max-h-72 overflow-y-auto"');
		expect(body).not.toContain('aria-labelledby=');
	});

	it('supports aria-labelledby instead of aria-label', () => {
		const { body } = render(ScrollRegion, {
			props: {
				ariaLabelledby: 'lab-clippings-heading',
				children: textSnippet('Clipping item')
			}
		});

		expect(body).toContain('role="region"');
		expect(body).toContain('tabindex="0"');
		expect(body).toContain('aria-labelledby="lab-clippings-heading"');
		expect(body).not.toContain('aria-label=');
	});
});

describe('Skin and LiveConsolePanel semantic integration', () => {
	it('renders h3 headings in LiveConsolePanel across all four station modes', () => {
		const modes = ['broadcast', 'music_78', 'morse_code', 'time_signal'] as const;
		for (const mode of modes) {
			const station = radio.stations.find((s) => s.programMode === mode);
			expect(station).toBeDefined();
			radio.tuneToStation(station!);

			const { body } = render(LiveConsolePanel, {
				props: { variant: 'desk', headingLevel: 3 }
			});
			const levels = extractHeadingLevels(body);
			expect(levels, `expected h3 heading for mode ${mode}`).toEqual([3]);
		}
	});

	it('renders valid heading outline (h2 -> h3), wired ArchiveTabs, and ScrollRegions in BroadcasterDeskSkin', () => {
		const { body } = render(BroadcasterDeskSkin);

		const levels = extractHeadingLevels(body);
		expect(levels[0]).toBe(2);
		expect(levels.slice(1)).toEqual([3, 3]);

		expect(body).toContain('id="desk-archive-heading"');
		expect(body).toContain('aria-labelledby="desk-archive-heading"');
		expect(body).toContain('aria-controls="desk-panel-clippings"');
		expect(body).toContain('id="desk-panel-clippings"');
		expect(body).toContain('aria-controls="desk-panel-schedule"');
		expect(body).toContain('id="desk-panel-schedule"');
		expect(body).toContain('role="region"');
		expect(body).toContain('tabindex="0"');
	});

	it('renders valid heading outline (h2 -> h3 -> h4) with h3 outside summary and ScrollRegions in BraunLabSkin', () => {
		const { body } = render(BraunLabSkin);

		const levels = extractHeadingLevels(body);
		expect(levels[0]).toBe(2);
		expect(levels[1]).toBe(3); // LiveConsolePanel
		expect(levels[2]).toBe(3); // Archival Press Clippings visually hidden h3
		// Followed by h4 clipping headlines and h3 schedule heading
		expect(levels).toContain(4);
		for (let i = 1; i < levels.length; i++) {
			expect(levels[i] - levels[i - 1]).toBeLessThanOrEqual(1);
		}

		// Ensure no <summary> contains an h3 heading
		const summaries = Array.from(body.matchAll(/<summary\b[^>]*>([\s\S]*?)<\/summary>/g));
		expect(summaries.length).toBeGreaterThanOrEqual(2);
		for (const match of summaries) {
			expect(match[1]).not.toMatch(/<h[1-6]\b/);
		}
		expect(body).toContain('id="lab-clippings-heading"');
		expect(body).toContain('aria-labelledby="lab-clippings-heading"');
		expect(body).toContain('id="lab-schedule-heading"');
		expect(body).toContain('aria-labelledby="lab-schedule-heading"');
		expect(body).toContain('role="region"');
		expect(body).toContain('tabindex="0"');
	});
});
