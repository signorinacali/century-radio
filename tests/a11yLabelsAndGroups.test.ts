import { render } from 'svelte/server';
import { afterEach, describe, expect, it } from 'vitest';
import BraunLabSkin from '$lib/components/BraunLabSkin.svelte';
import BroadcasterDeskSkin from '$lib/components/BroadcasterDeskSkin.svelte';
import LiveConsolePanel from '$lib/components/LiveConsolePanel.svelte';
import { radio } from '$lib/state/radioStore.svelte';

function extractIds(html: string): string[] {
	const ids: string[] = [];
	const regex = /\bid="([^"]+)"/g;
	let match: RegExpExecArray | null;
	while ((match = regex.exec(html)) !== null) {
		ids.push(match[1]);
	}
	return ids;
}

describe('In-place aria-labelledby, descriptive date labels, and Broadcast Year groups', () => {
	const originalClippings = [...radio.broadcastDay.clippings];
	const originalFrequency = radio.frequencyKHz;
	const originalKfoxPlaylist = [...radio.kfoxPlaylist];
	const originalKfoxIndex = radio.kfoxIndex;
	const originalYearOffset = radio.yearOffset;

	afterEach(() => {
		radio.broadcastDay.clippings = [...originalClippings];
		radio.setFrequency(originalFrequency, true);
		radio.kfoxPlaylist = [...originalKfoxPlaylist];
		radio.kfoxIndex = originalKfoxIndex;
		radio.yearOffset = originalYearOffset;
	});

	it('wires unique clipping headline and link IDs with aria-labelledby in BraunLabSkin', () => {
		const { body } = render(BraunLabSkin);

		for (const clip of radio.broadcastDay.clippings) {
			expect(body).toContain(`id="braun-clip-title-${clip.id}"`);
			if (clip.url) {
				expect(body).toContain(
					`aria-labelledby="braun-clip-link-${clip.id} braun-clip-title-${clip.id}"`
				);
				expect(body).toContain(
					`<span id="braun-clip-link-${clip.id}">Inspect Original Dispatch</span>`
				);
			}
		}

		const ids = extractIds(body);
		expect(new Set(ids).size).toBe(ids.length);
	});

	it('wires unique clipping headline and link IDs with aria-labelledby in BroadcasterDeskSkin', () => {
		const { body } = render(BroadcasterDeskSkin);

		for (const clip of radio.broadcastDay.clippings) {
			expect(body).toContain(`id="desk-clip-title-${clip.id}"`);
			if (clip.url) {
				expect(body).toContain(
					`aria-labelledby="desk-clip-link-${clip.id} desk-clip-title-${clip.id}"`
				);
				expect(body).toContain(
					`<span id="desk-clip-link-${clip.id}">Read Original Primary Source</span>`
				);
			}
		}

		const ids = extractIds(body);
		expect(new Set(ids).size).toBe(ids.length);
	});

	it('falls back to unique index-based IDs when clippings have missing or duplicate IDs', () => {
		radio.broadcastDay.clippings = [
			{
				id: 'dup-clip',
				masthead: 'The Herald',
				headline: 'First Headline',
				date: '1926-05-01',
				summary: 'First summary',
				category: 'news',
				url: 'https://example.com/1',
				provider: 'historical_press'
			},
			{
				id: 'dup-clip',
				masthead: 'The Tribune',
				headline: 'Second Headline',
				date: '1926-05-01',
				summary: 'Second summary',
				category: 'news',
				url: 'https://example.com/2',
				provider: 'historical_press'
			},
			{
				id: '',
				masthead: 'The Times',
				headline: 'Third Headline',
				date: '1926-05-01',
				summary: 'Third summary',
				category: 'news',
				url: 'https://example.com/3',
				provider: 'historical_press'
			}
		];

		const labHtml = render(BraunLabSkin).body;
		const deskHtml = render(BroadcasterDeskSkin).body;

		for (const [prefix, html] of [
			['braun', labHtml],
			['desk', deskHtml]
		] as const) {
			const ids = extractIds(html);
			expect(new Set(ids).size).toBe(ids.length);
			expect(html).toContain(
				`aria-labelledby="${prefix}-clip-link-dup-clip ${prefix}-clip-title-dup-clip"`
			);
			expect(html).toContain(
				`aria-labelledby="${prefix}-clip-link-dup-clip-1 ${prefix}-clip-title-dup-clip-1"`
			);
			expect(html).toContain(`aria-labelledby="${prefix}-clip-link-2 ${prefix}-clip-title-2"`);
		}
	});

	it('wires KFOX-78 archive link aria-labelledby to link text span and h3 track title', () => {
		const kfoxStation = radio.stations.find((s) => s.programMode === 'music_78');
		expect(kfoxStation).toBeDefined();
		radio.setFrequency(kfoxStation!.frequencyKHz, true);
		radio.kfoxPlaylist = [
			{
				identifier: '78_charleston_gbia00001',
				mp3File: 'charleston.mp3',
				title: 'The Charleston',
				creator: 'Paul Whiteman Orchestra',
				year: 1926,
				durationSec: 185,
				moodTags: ['jazz', 'upbeat'],
				category: 'jazz',
				scheduledOffsetSec: 0,
				audioUrl: '/api/archive-audio?id=78_charleston_gbia00001&file=charleston.mp3',
				archiveUrl: 'https://archive.org/details/78_charleston_gbia00001'
			}
		];
		radio.kfoxIndex = 0;

		const { body } = render(LiveConsolePanel, { props: { variant: 'lab' } });

		expect(body).toContain('id="kfox-track-title"');
		expect(body).toContain('The Charleston');
		expect(body).toContain('aria-labelledby="kfox-archive-link-label kfox-track-title"');
		expect(body).toContain('<span id="kfox-archive-link-label">Inspect Great 78 Item</span>');

		const ids = extractIds(body);
		expect(new Set(ids).size).toBe(ids.length);
	});

	it('exposes descriptive Previous/Next broadcast day labels while keeping visible Prev/Next text in both skins', () => {
		const labHtml = render(BraunLabSkin).body;
		const deskHtml = render(BroadcasterDeskSkin).body;

		for (const html of [labHtml, deskHtml]) {
			expect(html).toMatch(/<button[^>]*aria-label="Previous broadcast day"[^>]*>\s*Prev\s*<\/button>/);
			expect(html).toMatch(/<button[^>]*aria-label="Next broadcast day"[^>]*>\s*Next\s*<\/button>/);
		}
	});

	it('groups Broadcast Year toggle buttons with role="group" and preserved aria-pressed in both skins', () => {
		const labHtml = render(BraunLabSkin).body;
		const deskHtml = render(BroadcasterDeskSkin).body;

		expect(labHtml).toContain(
			'<span id="braun-broadcast-year-label" class="text-[var(--cr-muted)] uppercase">Broadcast Year</span>'
		);
		expect(labHtml).toContain('role="group" aria-labelledby="braun-broadcast-year-label"');
		expect(labHtml).toMatch(
			/role="group" aria-labelledby="braun-broadcast-year-label">[\s\S]*?aria-pressed="true"[\s\S]*?aria-pressed="false"/
		);

		expect(deskHtml).toContain(
			'<div class="inline-flex items-center gap-1.5" role="group" aria-label="Broadcast Year">'
		);
		expect(deskHtml).toMatch(
			/role="group" aria-label="Broadcast Year">[\s\S]*?aria-pressed="true"[\s\S]*?aria-pressed="false"/
		);
	});
});
