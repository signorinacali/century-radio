import { render } from 'svelte/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import BraunLabSkin from '$lib/components/BraunLabSkin.svelte';
import BroadcasterDeskSkin from '$lib/components/BroadcasterDeskSkin.svelte';
import LiveConsolePanel from '$lib/components/LiveConsolePanel.svelte';
import { DEFAULT_STATIONS } from '$lib/physics/dialPhysics';
import { radio } from '$lib/state/radioStore.svelte';
import Page from '../src/routes/+page.svelte';

function extractButtonByLabel(html: string, label: string): string {
	const buttons = Array.from(html.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g), (m) => m[0]);
	const match = buttons.find((btn) => btn.includes(`<span>${label}</span>`));
	expect(match, `Expected a <button> with static label <span>${label}</span>`).toBeDefined();
	return match!;
}

describe('Shared receiver control components across skins', () => {
	const wcrnStation = DEFAULT_STATIONS.find((s) => s.programMode === 'broadcast')!;

	afterEach(() => {
		vi.unstubAllGlobals();
		radio.isMuted = false;
		radio.power = 'OFF';
		radio.warmupProgress = 0;
		radio.ttsStatus = 'idle';
		radio.voiceNarration = false;
		radio.tuneToStation(wcrnStation);
	});

	it('renders standardized ARIA attributes and unique IDs in BraunLabSkin', () => {
		const { body } = render(BraunLabSkin);

		expect(body).toContain('role="group" aria-label="AM Station Presets"');
		const muteButton = extractButtonByLabel(body, 'Mute');
		expect(muteButton).toContain('aria-pressed="false"');
		expect(muteButton).not.toContain('aria-label=');
		expect(muteButton).not.toContain('data-active-indicator="true"');
		expect(body).not.toContain('aria-label="Mute audio"');
		expect(body).not.toContain('aria-label="Unmute audio"');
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
		const muteButton = extractButtonByLabel(body, 'Mute');
		expect(muteButton).toContain('aria-pressed="false"');
		expect(muteButton).not.toContain('aria-label=');
		expect(muteButton).not.toContain('data-active-indicator="true"');
		expect(body).not.toContain('aria-label="Mute audio"');
		expect(body).not.toContain('aria-label="Unmute audio"');
		expect(body).toContain('for="desk-volume-slider"');
		expect(body).toContain('id="desk-volume-slider"');
		expect(body).toContain('for="desk-date-picker"');
		expect(body).toContain('id="desk-date-picker"');
		expect(body).toContain('aria-label="Jump to Landmark 1926–1927 Date"');
		expect(body).toContain('d="M3.5 8.5L8.5 3.5M4.5 3.5h4v4"');
	});

	it('keeps static Mute label and updates aria-pressed with active indicator in both skins when muted', () => {
		radio.isMuted = true;

		const labHtml = render(BraunLabSkin).body;
		const deskHtml = render(BroadcasterDeskSkin).body;

		for (const html of [labHtml, deskHtml]) {
			const muteButton = extractButtonByLabel(html, 'Mute');
			expect(muteButton).toContain('aria-pressed="true"');
			expect(muteButton).toContain('data-active-indicator="true"');
			expect(muteButton).not.toContain('aria-label=');
			expect(html).not.toContain('aria-label="Mute audio"');
			expect(html).not.toContain('aria-label="Unmute audio"');
		}
	});

	it('renders footer Shortcuts toggle via static-label ToggleButton with aria-pressed', () => {
		const { body } = render(Page);

		const shortcutsButton = extractButtonByLabel(body, 'Shortcuts');
		expect(shortcutsButton).toContain('type="button"');
		expect(shortcutsButton).toContain('aria-pressed="true"');
		expect(shortcutsButton).toContain('data-active-indicator="true"');
		expect(shortcutsButton).not.toContain('aria-label=');
		expect(body).not.toContain('Shortcuts: On');
		expect(body).not.toContain('Shortcuts: Off');
	});

	it('renders Browser Voice toggle via static-label ToggleButton across inactive, active, and unsupported states', () => {
		radio.tuneToStation(wcrnStation);
		radio.power = 'ON';
		radio.ttsStatus = 'fallback';
		radio.voiceNarration = false;

		const inactiveHtml = render(LiveConsolePanel).body;
		const inactiveBtn = extractButtonByLabel(inactiveHtml, 'Browser Voice');
		expect(inactiveBtn).toContain('aria-pressed="false"');
		expect(inactiveBtn).not.toContain('data-active-indicator="true"');
		expect(inactiveBtn).not.toMatch(/\sdisabled(?:=""|\s|>)/);
		expect(inactiveBtn).not.toContain('aria-label=');
		expect(inactiveHtml).not.toContain('Use Browser Voice');
		expect(inactiveHtml).not.toContain('Stop Browser Voice');

		radio.voiceNarration = true;
		const activeHtml = render(LiveConsolePanel).body;
		const activeBtn = extractButtonByLabel(activeHtml, 'Browser Voice');
		expect(activeBtn).toContain('aria-pressed="true"');
		expect(activeBtn).toContain('data-active-indicator="true"');
		expect(activeBtn).not.toMatch(/\sdisabled(?:=""|\s|>)/);
		expect(activeBtn).not.toContain('aria-label=');
		expect(activeHtml).not.toContain('Use Browser Voice');
		expect(activeHtml).not.toContain('Stop Browser Voice');

		vi.stubGlobal('window', {});
		const unsupportedHtml = render(LiveConsolePanel).body;
		const unsupportedBtn = extractButtonByLabel(unsupportedHtml, 'Browser Voice');
		expect(unsupportedBtn).toContain('aria-pressed="false"');
		expect(unsupportedBtn).toMatch(/\sdisabled(?:=""|\s|>)/);
		expect(unsupportedBtn).not.toContain('data-active-indicator="true"');
		expect(unsupportedBtn).not.toContain('aria-label=');
	});

	it('preserves skin-specific warmup glow floors when receiver is warming up', () => {
		radio.power = 'WARMING_UP';
		radio.warmupProgress = 0;

		const labHtml = render(BraunLabSkin).body;
		const deskHtml = render(BroadcasterDeskSkin).body;

		expect(labHtml).toContain('rgba(216,174,86,0.2)');
		expect(deskHtml).toContain('rgba(217,155,102,0.15)');
	});
});
