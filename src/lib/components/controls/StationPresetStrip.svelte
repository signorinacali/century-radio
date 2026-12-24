<script lang="ts">
	import { radio } from '$lib/state/radioStore.svelte';

	let { variant = 'lab' }: { variant?: 'lab' | 'desk' } = $props();
</script>

{#snippet presetButtons()}
	<div
		class="flex flex-wrap {variant === 'desk' ? 'gap-1.5' : 'gap-2'}"
		role="group"
		aria-label="AM Station Presets"
	>
		{#each radio.stations as station}
			{@const active = radio.signalLock.nearestStation?.id === station.id}
			<button
				type="button"
				onclick={() => radio.tuneToStation(station)}
				class="century-control century-tap rounded-sm border px-2.5 py-1.5 font-mono font-semibold {variant === 'desk'
					? 'text-[11px]'
					: 'text-xs'} {active
					? 'border-[var(--cr-accent)] bg-[var(--cr-accent)] text-[var(--cr-accent-ink)]'
					: variant === 'desk'
						? 'border-[var(--cr-border)] bg-[var(--cr-panel)] hover:border-[var(--cr-accent)]'
						: 'border-[var(--cr-border)] bg-[var(--cr-dial-face)] text-[var(--cr-text)] hover:border-[var(--cr-accent)]'}"
			>
				{variant === 'desk'
					? `${station.frequencyKHz} kHz · ${station.callsign}`
					: `${station.frequencyKHz} · ${station.callsign}`}
			</button>
		{/each}
	</div>
{/snippet}

{#snippet speechFallbackToggle()}
	<label
		class="flex cursor-pointer items-center gap-1.5 {variant === 'desk'
			? 'font-mono text-[11px] text-[var(--cr-muted)]'
			: 'font-normal normal-case'}"
	>
		<input
			type="checkbox"
			checked={radio.voiceNarration}
			onchange={() => radio.toggleVoiceNarration()}
			class="accent-[var(--cr-accent)]"
		/>
		<span>Speech Fallback</span>
	</label>
{/snippet}

{#if variant === 'desk'}
	<div class="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--cr-border)] pt-3">
		{@render presetButtons()}
		{@render speechFallbackToggle()}
	</div>
{:else}
	<div class="mb-2.5 flex items-center justify-between font-mono text-[11px] font-semibold tracking-wider text-[var(--cr-muted)] uppercase">
		<span>Carrier Presets (Keys 1–6)</span>
		{@render speechFallbackToggle()}
	</div>
	{@render presetButtons()}
{/if}
