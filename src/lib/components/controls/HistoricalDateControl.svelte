<script lang="ts">
	import { radio } from '$lib/state/radioStore.svelte';
	import { LANDMARK_DATES } from '$lib/utils/formatters';

	let {
		variant = 'lab',
		idPrefix,
		section = 'all'
	}: {
		variant?: 'lab' | 'desk';
		idPrefix?: string;
		section?: 'all' | 'navigator' | 'landmark';
	} = $props();

	const YEAR_OFFSETS = [100, 99] as const;

	const resolvedPrefix = $derived(idPrefix ?? (variant === 'desk' ? 'desk' : 'braun'));
	const datePickerId = $derived(`${resolvedPrefix}-date-picker`);
	const broadcastYearLabelId = $derived(`${resolvedPrefix}-broadcast-year-label`);
	const showNavigator = $derived(section === 'all' || section === 'navigator');
	const showLandmark = $derived(section === 'all' || section === 'landmark');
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

{#snippet landmarkSelect()}
	<select
		aria-label="Jump to Landmark 1926–1927 Date"
		onchange={(e) => {
			const v = (e.currentTarget as HTMLSelectElement).value;
			if (v) radio.setExactDate(v);
		}}
		class="century-tap w-full rounded-sm border border-[var(--cr-border)] bg-[var(--cr-dial-face)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--cr-text)]"
	>
		<option value="">Jump to Landmark Broadcast...</option>
		{#each LANDMARK_DATES as lm}
			<option value={lm.iso} selected={lm.iso === radio.broadcastDay.id}>{lm.label}</option>
		{/each}
	</select>
{/snippet}

{#if variant === 'desk'}
	{#if showNavigator}
		<div class="flex flex-wrap items-center gap-1.5">
			{@render dateNavigatorControls()}
			<div class="inline-flex items-center gap-1.5" role="group" aria-label="Broadcast Year">
				{@render yearOffsetButtons()}
			</div>
		</div>
	{/if}
	{#if showLandmark}
		{@render landmarkSelect()}
	{/if}
{:else}
	{#if showNavigator}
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
	{/if}

	{#if showNavigator || showLandmark}
		<div class="mt-4 space-y-2.5 border-t border-[var(--cr-border)] pt-3 font-mono text-[11px]">
			{#if showNavigator}
				<div class="flex items-center justify-between gap-2">
					<span id={broadcastYearLabelId} class="text-[var(--cr-muted)] uppercase">Broadcast Year</span>
					<div class="flex items-center gap-1.5" role="group" aria-labelledby={broadcastYearLabelId}>
						{@render yearOffsetButtons()}
					</div>
				</div>
			{/if}
			{#if showLandmark}
				{@render landmarkSelect()}
			{/if}
		</div>
	{/if}
{/if}
