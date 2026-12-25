import { render } from 'svelte/server';
import { afterEach, describe, expect, it } from 'vitest';
import BraunLabSkin from '$lib/components/BraunLabSkin.svelte';
import BroadcasterDeskSkin from '$lib/components/BroadcasterDeskSkin.svelte';
import ClippingCard from '$lib/components/ClippingCard.svelte';
import DateNavigator from '$lib/components/DateNavigator.svelte';
import LiveConsolePanel from '$lib/components/LiveConsolePanel.svelte';
import { radio } from '$lib/state/radioStore.svelte';
import type { NewspaperClipping } from '$lib/types/broadcast';

const SAMPLE_CLIP: NewspaperClipping = {
	id: 'clip-test-1',
	masthead: 'The New York Times',
	headline: 'Byrd Flies Over North Pole',
	date: '1926-05-09',
	summary: 'Commander Richard E. Byrd completes historic Arctic flight from Spitsbergen.',
	category: 'aviation',
	url: 'https://example.org/byrd-polar-flight',
	provider: 'historical_press'
};

describe('ClippingCard component', () => {
	it('renders lab variant as an <article> with visually-hidden headline context in the link', () => {
		const { body } = render(ClippingCard, {
			props: { variant: 'lab', clip: SAMPLE_CLIP }
		});

		expect(body).toContain('<article');
		expect(body).not.toContain('<details');
		expect(body).toContain('The New York Times');
		expect(body).toContain('Byrd Flies Over North Pole');
		expect(body).toContain(
			'<span>Inspect Original Dispatch<span class="visually-hidden">: Byrd Flies Over North Pole</span></span>'
		);
		expect(body).toContain('aria-hidden="true"');
	});

	it('renders desk variant as <details> honoring defaultOpen with visually-hidden headline context', () => {
		const { body: opened } = render(ClippingCard, {
			props: { variant: 'desk', clip: SAMPLE_CLIP, defaultOpen: true }
		});
		const { body: closed } = render(ClippingCard, {
			props: { variant: 'desk', clip: SAMPLE_CLIP, defaultOpen: false }
		});

		expect(opened).toContain('<details');
		expect(opened).toMatch(/<details[^>]*\sopen(?:=""|\s|>)/);
		expect(opened).toContain('<summary');
		expect(opened).toContain(
			'<span>Read Original Primary Source<span class="visually-hidden">: Byrd Flies Over North Pole</span></span>'
		);

		expect(closed).toContain('<details');
		expect(closed).not.toMatch(/<details[^>]*\sopen(?:=""|\s|>)/);
	});

	it('omits archival link when clip.url is undefined', () => {
		const { body } = render(ClippingCard, {
			props: {
				variant: 'lab',
				clip: { ...SAMPLE_CLIP, url: undefined }
			}
		});

		expect(body).not.toContain('<a ');
		expect(body).not.toContain('Inspect Original Dispatch');
	});
});

describe('DateNavigator component', () => {
	afterEach(() => {
		radio.yearOffset = 100;
	});

	it('renders lab variant with descriptive Prev/Next labels, unique date ID, and aria-labelledby year group', () => {
		const { body } = render(DateNavigator, {
			props: { variant: 'lab', idPrefix: 'braun' }
		});

		expect(body).toContain('aria-label="Previous broadcast day"');
		expect(body).toContain('aria-label="Next broadcast day"');
		expect(body).toContain('for="braun-date-picker"');
		expect(body).toContain('id="braun-date-picker"');
		expect(body).toContain('id="braun-broadcast-year-label"');
		expect(body).toContain('role="group" aria-labelledby="braun-broadcast-year-label"');
		expect(body).toContain('aria-pressed="true"');
		expect(body).toContain('aria-pressed="false"');
	});

	it('renders desk variant with descriptive Prev/Next labels, unique date ID, and aria-label year group', () => {
		const { body } = render(DateNavigator, {
			props: { variant: 'desk', idPrefix: 'desk' }
		});

		expect(body).toContain('aria-label="Previous broadcast day"');
		expect(body).toContain('aria-label="Next broadcast day"');
		expect(body).toContain('for="desk-date-picker"');
		expect(body).toContain('id="desk-date-picker"');
		expect(body).toContain('role="group" aria-label="Broadcast Year"');
		expect(body).toContain('aria-pressed="true"');
		expect(body).toContain('aria-pressed="false"');
	});
});

describe('Skin and LiveConsolePanel accessibility integration', () => {
	afterEach(() => {
		radio.setFrequency(710);
		radio.kfoxPlaylist = [];
		radio.kfoxIndex = 0;
	});

	it('renders accessible clipping links and date/year groups in BraunLabSkin', () => {
		const { body } = render(BraunLabSkin);

		expect(body).toContain('aria-label="Previous broadcast day"');
		expect(body).toContain('aria-label="Next broadcast day"');
		expect(body).toContain('role="group" aria-labelledby="braun-broadcast-year-label"');

		for (const clip of radio.broadcastDay.clippings) {
			if (clip.url) {
				expect(body).toContain(
					`<span>Inspect Original Dispatch<span class="visually-hidden">: ${clip.headline}</span></span>`
				);
			}
		}
	});

	it('renders accessible clipping links and date/year groups in BroadcasterDeskSkin', () => {
		const { body } = render(BroadcasterDeskSkin);

		expect(body).toContain('aria-label="Previous broadcast day"');
		expect(body).toContain('aria-label="Next broadcast day"');
		expect(body).toContain('role="group" aria-label="Broadcast Year"');

		for (const clip of radio.broadcastDay.clippings) {
			if (clip.url) {
				expect(body).toContain(
					`<span>Read Original Primary Source<span class="visually-hidden">: ${clip.headline}</span></span>`
				);
			}
		}
	});

	it('appends visually-hidden track title to the KFOX-78 archive link in LiveConsolePanel', () => {
		const kfoxStation = radio.stations.find((s) => s.programMode === 'music_78');
		expect(kfoxStation).toBeDefined();
		radio.setFrequency(kfoxStation!.frequencyKHz);
		radio.kfoxIndex = 0;
		radio.kfoxPlaylist = [
			{
				identifier: '78_charleston_gbia0001',
				mp3File: 'charleston.mp3',
				title: 'Charleston (1926 Victor Orch.)',
				creator: 'Paul Whiteman and His Orchestra',
				year: 1926,
				durationSec: 182,
				moodTags: ['jazz', 'upbeat'],
				category: 'jazz',
				scheduledOffsetSec: 0,
				audioUrl: '/api/archive-audio?id=78_charleston_gbia0001&file=charleston.mp3',
				archiveUrl: 'https://archive.org/details/78_charleston_gbia0001'
			}
		];

		const { body } = render(LiveConsolePanel, { props: { variant: 'desk' } });

		expect(body).toContain(
			'<span>Inspect Great 78 Item<span class="visually-hidden">: Charleston (1926 Victor Orch.)</span></span>'
		);
	});
});
