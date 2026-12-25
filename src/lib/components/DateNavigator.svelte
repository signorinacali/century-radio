<script lang="ts">
	import type { Snippet } from 'svelte';
	import { radio } from '$lib/state/radioStore.svelte';

	let {
		variant = 'lab',
		idPrefix,
		children
	}: {
		variant?: 'lab' | 'desk';
		idPrefix?: string;
		children?: Snippet;
	} = $props();

	const YEAR_OFFSETS = [100, 99] as const;

	const resolvedPrefix = $derived(idPrefix ?? (variant === 'desk' ? 'desk' : 'braun'));
	const datePickerId = $derived(`${resolvedPrefix}-date-picker`);
	const yearLabelId = $derived(`${resolvedPrefix}-broadcast-year-label`);
</script>

{#snippet dateNavigatorControls()}
	<button
		type="button"
		aria-label="Previous broadcast day"
		onclick={() => radio.shiftDay(-1)}
		class="century-control century-tap rounded-sm border border-[var(--cr-border)] px-2.5 py-1.5 font-mono font-semibold hover:border-[var(--cr-accent)] {variant === 'desk'
			? 'bg-[var(--cr-panel)] text-[11px]'
			: 'bg-[var(--cr-dial-face)] text-xs'}"
	>
		Prev
	</button>
	<label for={datePickerId} class="visually-hidden">Broadcast Date (1926–1927)</label>
	<input
		id={datePickerId}
		type="date"
		min="1926-01-01"
		max="1927-12-31"
		value={radio.broadcastDay.id}
		onchange={(e) => radio.setExactDate((e.currentTarget as HTMLInputElement).value)}
		class="century-tap rounded-sm border border-[var(--cr-border)] bg-[var(--cr-dial-face)] px-2 py-1 font-mono font-semibold {variant === 'desk'
			? 'text-[11px]'
			: 'text-xs text-[var(--cr-text)]'}"
	/>
	<button
		type="button"
		aria-label="Next broadcast day"
		onclick={() => radio.shiftDay(1)}
		class="century-control century-tap rounded-sm border border-[var(--cr-border)] px-2.5 py-1.5 font-mono font-semibold hover:border-[var(--cr-accent)] {variant === 'desk'
			? 'bg-[var(--cr-panel)] text-[11px]'
			: 'bg-[var(--cr-dial-face)] text-xs'}"
	>
		Next
	</button>
{/snippet}

{#snippet yearOffsetButtons()}
	{#each YEAR_OFFSETS as offset}
		<button
			type="button"
			aria-pressed={radio.yearOffset === offset}
			onclick={() => radio.setYearOffset(offset)}
			class="century-control century-tap rounded-sm border px-2.5 font-semibold {variant === 'desk'
				? 'py-1.5 font-mono text-[11px]'
				: 'py-1'} {radio.yearOffset === offset
				? 'border-[var(--cr-accent)] bg-[var(--cr-accent)] text-[var(--cr-accent-ink)]'
				: variant === 'desk'
					? 'border-[var(--cr-border)] bg-[var(--cr-dial-face)] hover:border-[var(--cr-accent)]'
					: 'border-[var(--cr-border)] bg-[var(--cr-dial-face)] text-[var(--cr-text)] hover:border-[var(--cr-accent)]'}"
		>
			{new Date().getFullYear() - offset}
		</button>
	{/each}
{/snippet}

{#if variant === 'desk'}
	<div class="flex flex-wrap items-center gap-1.5">
		{@render dateNavigatorControls()}
		<div role="group" aria-label="Broadcast Year" class="flex items-center gap-1.5">
			{@render yearOffsetButtons()}
		</div>
	</div>
{:else}
	<div>
		<div class="mb-2.5 flex items-center justify-between font-mono text-[11px] font-semibold tracking-wider text-[var(--cr-muted)] uppercase">
			<span>Century Calendar</span>
			{#if radio.isLoadingBroadcast}
				<span class="text-[var(--cr-accent)]">Tuning Wire...</span>
			{/if}
		</div>
		<div class="flex items-center justify-between gap-2">
			{@render dateNavigatorControls()}
		</div>
	</div>

	<div class="mt-4 space-y-2.5 border-t border-[var(--cr-border)] pt-3 font-mono text-[11px]">
		<div class="flex items-center justify-between gap-2">
			<span id={yearLabelId} class="text-[var(--cr-muted)] uppercase">Broadcast Year</span>
			<div role="group" aria-labelledby={yearLabelId} class="flex items-center gap-1.5">
				{@render yearOffsetButtons()}
			</div>
		</div>
		{@render children?.()}
	</div>
{/if}
