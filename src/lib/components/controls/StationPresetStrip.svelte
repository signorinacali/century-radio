<script lang="ts">
	import { radio } from '$lib/state/radioStore.svelte';
	import SelectableButton from '../ui/SelectableButton.svelte';

	let { variant = 'lab' }: { variant?: 'lab' | 'desk' } = $props();
</script>

{#snippet presetButtons()}
	<div
		class="flex flex-wrap {variant === 'desk' ? 'gap-1.5' : 'gap-2'}"
		role="group"
		aria-label="AM Station Presets"
	>
		{#each radio.stations as station}
			{@const active = radio.isSignalLocked && radio.signalLock.nearestStation?.id === station.id}
			<SelectableButton
				selectionMode="pressed"
				selected={active}
				onclick={() => radio.tuneToStation(station)}
				inactiveClass={variant === 'desk'
					? 'border-[var(--cr-border)] bg-[var(--cr-panel)] hover:border-[var(--cr-accent)]'
					: 'border-[var(--cr-border)] bg-[var(--cr-dial-face)] text-[var(--cr-text)] hover:border-[var(--cr-accent)]'}
				class="inline-flex items-center gap-1 px-2.5 py-1.5 font-mono font-semibold {variant === 'desk'
					? 'text-[11px]'
					: 'text-xs'}"
			>
				{variant === 'desk'
					? `${station.frequencyKHz} kHz · ${station.callsign}`
					: `${station.frequencyKHz} · ${station.callsign}`}
			</SelectableButton>
		{/each}
	</div>
{/snippet}

{#if variant === 'desk'}
	<div class="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--cr-border)] pt-3">
		{@render presetButtons()}
	</div>
{:else}
	<div class="mb-2.5 flex items-center justify-between font-mono text-[11px] font-semibold tracking-wider text-[var(--cr-muted)] uppercase">
		<span>Carrier Presets (Keys 1–6)</span>
	</div>
	{@render presetButtons()}
{/if}
