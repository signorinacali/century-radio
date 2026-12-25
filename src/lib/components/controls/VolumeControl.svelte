<script lang="ts">
	import { radio } from '$lib/state/radioStore.svelte';
	import { formatVolumeValueText } from '$lib/utils/formatters';
	import ToggleButton from '../ui/ToggleButton.svelte';

	let {
		variant = 'lab',
		idPrefix
	}: {
		variant?: 'lab' | 'desk';
		idPrefix?: string;
	} = $props();

	const resolvedPrefix = $derived(idPrefix ?? (variant === 'desk' ? 'desk' : 'braun'));
	const sliderId = $derived(`${resolvedPrefix}-volume-slider`);
	const effectiveVolume = $derived(radio.isMuted ? 0 : radio.volume);
	const volumePercent = $derived(radio.isMuted ? '0%' : `${Math.round(radio.volume * 100)}%`);
</script>

{#snippet muteButton()}
	<ToggleButton
		label="Mute"
		ariaLabel={radio.isMuted ? 'Unmute audio' : 'Mute audio'}
		pressed={radio.isMuted}
		onclick={() => radio.toggleMute()}
		inactiveClass={variant === 'desk'
			? 'border-[var(--cr-border)] bg-[var(--cr-panel)] text-[var(--cr-muted)] hover:border-[var(--cr-accent)] hover:text-[var(--cr-text)]'
			: 'border-[var(--cr-border)] bg-[var(--cr-dial-face)] text-[var(--cr-muted)] hover:border-[var(--cr-accent)] hover:text-[var(--cr-text)]'}
		class="px-2 text-[10px] uppercase {variant === 'desk' ? 'py-1' : 'py-0.5'}"
	/>
{/snippet}

{#snippet volumeSlider()}
	<input
		id={sliderId}
		type="range"
		min="0"
		max="1"
		step="0.01"
		value={effectiveVolume}
		aria-valuetext={formatVolumeValueText(radio.volume, radio.isMuted)}
		class="century-slider"
		style="--attr-min: 0; --attr-max: 1; --control-value: {effectiveVolume};"
		oninput={(e) => radio.setVolume(Number((e.currentTarget as HTMLInputElement).value))}
	/>
{/snippet}

{#if variant === 'desk'}
	<div class="flex items-center gap-2">
		{@render muteButton()}
		<label for={sliderId} class="visually-hidden">Master Volume</label>
		{@render volumeSlider()}
		<span class="w-8 text-right font-mono text-[11px]">{volumePercent}</span>
	</div>
{:else}
	<div class="mt-4 border-t border-[var(--cr-border)] pt-3">
		<div class="mb-1 flex items-center justify-between font-mono text-[11px] font-semibold tracking-wider text-[var(--cr-muted)] uppercase">
			<label for={sliderId}>Master Gain</label>
			<div class="flex items-center gap-2">
				{@render muteButton()}
				<span>{volumePercent}</span>
			</div>
		</div>
		{@render volumeSlider()}
	</div>
{/if}
