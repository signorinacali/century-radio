<script lang="ts">
	import { radio } from '$lib/state/radioStore.svelte';
	import { LANDMARK_DATES } from '$lib/utils/formatters';
	import DateNavigator from '../DateNavigator.svelte';

	let {
		variant = 'lab',
		idPrefix,
		section = 'all'
	}: {
		variant?: 'lab' | 'desk';
		idPrefix?: string;
		section?: 'all' | 'navigator' | 'landmark';
	} = $props();

	const showNavigator = $derived(section === 'all' || section === 'navigator');
	const showLandmark = $derived(section === 'all' || section === 'landmark');
</script>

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
		<DateNavigator variant="desk" {idPrefix} />
	{/if}
	{#if showLandmark}
		{@render landmarkSelect()}
	{/if}
{:else if showNavigator}
	<DateNavigator variant="lab" {idPrefix}>
		{#if showLandmark}
			{@render landmarkSelect()}
		{/if}
	</DateNavigator>
{:else if showLandmark}
	{@render landmarkSelect()}
{/if}
