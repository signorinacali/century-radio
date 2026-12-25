import { render } from 'svelte/server';
import { afterEach, describe, expect, it } from 'vitest';
import BraunLabSkin from '$lib/components/BraunLabSkin.svelte';
import BroadcasterDeskSkin from '$lib/components/BroadcasterDeskSkin.svelte';
import { radio } from '$lib/state/radioStore.svelte';

describe('Shared receiver control components across skins', () => {
	afterEach(() => {
		radio.isMuted = false;
		radio.volume = 0.8;
		radio.power = 'OFF';
		radio.warmupProgress = 0;
		radio.setFrequency(710, true);
	});

	it('renders standardized ARIA attributes and unique IDs in BraunLabSkin', () => {
		const { body } = render(BraunLabSkin);

		expect(body).toContain('role="group" aria-label="AM Station Presets"');
		expect(body).toContain('aria-label="Mute audio"');
		expect(body).toContain('for="braun-volume-slider"');
		expect(body).toContain('id="braun-volume-slider"');
		expect(body).toContain('for="braun-date-picker"');
		expect(body).toContain('id="braun-date-picker"');
		expect(body).toContain('aria-label="Jump to Landmark 1926–1927 Date"');
		expect(body).toContain('d="M3.5 8.5L8.5 3.5M4.5 3.5h4v4"');
	});

	it('renders standardized ARIA attributes and unique IDs in BroadcasterDeskSkin', () => {
		const { body } = render(BroadcasterDeskSkin);

		expect(body).toContain('role="group" aria-label="AM Station Presets"');
		expect(body).toContain('aria-label="Mute audio"');
		expect(body).toContain('for="desk-volume-slider"');
		expect(body).toContain('id="desk-volume-slider"');
		expect(body).toContain('for="desk-date-picker"');
		expect(body).toContain('id="desk-date-picker"');
		expect(body).toContain('aria-label="Jump to Landmark 1926–1927 Date"');
		expect(body).toContain('d="M3.5 8.5L8.5 3.5M4.5 3.5h4v4"');
	});

	it('updates mute aria-label to Unmute audio in both skins when muted', () => {
		radio.isMuted = true;

		const labHtml = render(BraunLabSkin).body;
		const deskHtml = render(BroadcasterDeskSkin).body;

		expect(labHtml).toContain('aria-label="Unmute audio"');
		expect(deskHtml).toContain('aria-label="Unmute audio"');
	});

	it('preserves skin-specific warmup glow floors when receiver is warming up', () => {
		radio.power = 'WARMING_UP';
		radio.warmupProgress = 0;

		const labHtml = render(BraunLabSkin).body;
		const deskHtml = render(BroadcasterDeskSkin).body;

		expect(labHtml).toContain('rgba(216,174,86,0.2)');
		expect(deskHtml).toContain('rgba(217,155,102,0.15)');
	});

	it('sets human-readable aria-valuetext on volume and tuning sliders in both skins', () => {
		radio.isMuted = false;
		radio.volume = 0.8;
		radio.setFrequency(710, true);

		const labLocked = render(BraunLabSkin).body;
		const deskLocked = render(BroadcasterDeskSkin).body;
		expect(labLocked).toContain('aria-valuetext="80 percent"');
		expect(deskLocked).toContain('aria-valuetext="80 percent"');
		expect(labLocked).toContain('aria-valuetext="710 kilohertz, WCRN-AM"');
		expect(deskLocked).toContain('aria-valuetext="710 kilohertz, WCRN-AM"');

		radio.isMuted = true;
		radio.setFrequency(1100, true);

		const labStaticMuted = render(BraunLabSkin).body;
		const deskStaticMuted = render(BroadcasterDeskSkin).body;
		expect(labStaticMuted).toContain('aria-valuetext="Muted, 0 percent"');
		expect(deskStaticMuted).toContain('aria-valuetext="Muted, 0 percent"');
		expect(labStaticMuted).toContain('aria-valuetext="1100 kilohertz"');
		expect(deskStaticMuted).toContain('aria-valuetext="1100 kilohertz"');
	});
});
