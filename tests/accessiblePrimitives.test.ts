import { createRawSnippet } from 'svelte';
import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';
import PowerSwitch from '../src/lib/components/ui/PowerSwitch.svelte';
import SelectableButton from '../src/lib/components/ui/SelectableButton.svelte';
import ToggleButton from '../src/lib/components/ui/ToggleButton.svelte';

describe('PowerSwitch primitive', () => {
	it('renders checkbox with role="switch", progressive switch attribute, static Power label, and aria-describedby status', () => {
		const { body } = render(PowerSwitch, {
			props: {
				id: 'test-power',
				checked: false,
				statusText: 'Off',
				onchange: vi.fn()
			}
		});

		expect(body).toContain('role="switch"');
		expect(body).toContain('type="checkbox"');
		expect(body).toMatch(/\sswitch(?:=""|\s|>)/);
		expect(body).toContain('class="century-switch"');
		expect(body).toContain('for="test-power"');
		expect(body).toContain('>Power<');
		expect(body).toContain('aria-describedby="test-power-status"');
		expect(body).toContain('id="test-power-status"');
		expect(body).toContain('>Off<');
		expect(body).not.toContain('checked');
	});

	it('reflects checked state and dynamic status text without altering the static label', () => {
		const { body: warming } = render(PowerSwitch, {
			props: {
				id: 'warm-power',
				checked: true,
				statusText: 'Warming',
				onchange: vi.fn()
			}
		});

		expect(warming).toContain('>Power<');
		expect(warming).toContain('checked');
		expect(warming).toContain('aria-describedby="warm-power-status"');
		expect(warming).toContain('>Warming<');

		const { body: onAir } = render(PowerSwitch, {
			props: {
				id: 'on-power',
				checked: true,
				statusText: 'On Air',
				onchange: vi.fn()
			}
		});

		expect(onAir).toContain('>Power<');
		expect(onAir).toContain('checked');
		expect(onAir).toContain('>On Air<');
	});
});

describe('ToggleButton primitive', () => {
	it('renders native button with aria-pressed="false", static visible label, and no active indicator when unpressed', () => {
		const { body } = render(ToggleButton, {
			props: {
				label: 'Mute',
				pressed: false,
				onclick: vi.fn()
			}
		});

		expect(body).toContain('<button');
		expect(body).toContain('type="button"');
		expect(body).toContain('aria-pressed="false"');
		expect(body).toContain('<span>Mute</span>');
		expect(body).not.toContain('aria-label=');
		expect(body).not.toContain('data-active-indicator="true"');
		expect(body).toContain('century-control');
		expect(body).toContain('century-tap');
	});

	it('renders aria-pressed="true", preserves static label, and displays a non-color active indicator when pressed', () => {
		const { body } = render(ToggleButton, {
			props: {
				label: 'Pause',
				pressed: true,
				disabled: true,
				onclick: vi.fn()
			}
		});

		expect(body).toContain('aria-pressed="true"');
		expect(body).toContain('<span>Pause</span>');
		expect(body).toContain('data-active-indicator="true"');
		expect(body).toContain('disabled');
		expect(body).not.toContain('aria-label=');
	});
});

describe('SelectableButton primitive', () => {
	const labelSnippet = createRawSnippet(() => ({
		render: () => '<span>710 kHz · WCRN-AM</span>'
	}));

	it('supports selectionMode="pressed" with aria-pressed and non-color indicator only when selected', () => {
		const { body: inactive } = render(SelectableButton, {
			props: {
				selectionMode: 'pressed',
				selected: false,
				onclick: vi.fn(),
				children: labelSnippet
			}
		});

		expect(inactive).toContain('aria-pressed="false"');
		expect(inactive).not.toContain('aria-current=');
		expect(inactive).not.toContain('data-active-indicator="true"');
		expect(inactive).toContain('710 kHz · WCRN-AM');

		const { body: active } = render(SelectableButton, {
			props: {
				selectionMode: 'pressed',
				selected: true,
				onclick: vi.fn(),
				children: labelSnippet
			}
		});

		expect(active).toContain('aria-pressed="true"');
		expect(active).not.toContain('aria-current=');
		expect(active).toContain('data-active-indicator="true"');
		expect(active).toContain('century-control');
		expect(active).toContain('century-tap');
	});

	it('supports selectionMode="current" with aria-current="true" and non-color indicator only when selected', () => {
		const { body: inactive } = render(SelectableButton, {
			props: {
				selectionMode: 'current',
				selected: false,
				onclick: vi.fn(),
				children: labelSnippet
			}
		});

		expect(inactive).not.toContain('aria-current=');
		expect(inactive).not.toContain('aria-pressed=');
		expect(inactive).not.toContain('data-active-indicator="true"');

		const { body: active } = render(SelectableButton, {
			props: {
				selectionMode: 'current',
				selected: true,
				onclick: vi.fn(),
				children: labelSnippet
			}
		});

		expect(active).toContain('aria-current="true"');
		expect(active).not.toContain('aria-pressed=');
		expect(active).toContain('data-active-indicator="true"');
	});
});
