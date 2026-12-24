<script lang="ts">
	import { radio } from '$lib/state/radioStore.svelte';

	let { variant = 'lab' }: { variant?: 'lab' | 'desk' } = $props();

	const TUBE_THRESHOLDS = [0.25, 0.55, 0.85] as const;

	const glowFloor = $derived(variant === 'desk' ? 0.15 : 0.2);

	const powerLabel = $derived(
		variant === 'desk'
			? radio.power === 'OFF'
				? 'Off'
				: radio.power === 'WARMING_UP'
					? 'Warm'
					: 'On Air'
			: radio.power === 'OFF'
				? 'Power Off'
				: radio.power === 'WARMING_UP'
					? 'Warming'
					: 'On Air'
	);

	function tubeOpacity(threshold: number): number {
		return radio.power === 'OFF'
			? 0
			: Math.max(glowFloor, radio.warmupProgress - threshold * 0.2);
	}
</script>

<div class="flex items-center {variant === 'desk' ? 'justify-between gap-3' : 'gap-5'}">
	<div class="flex items-center {variant === 'desk' ? 'gap-1' : 'gap-1.5'}" aria-hidden="true">
		{#each TUBE_THRESHOLDS as threshold}
			{#if variant === 'desk'}
				<span
					class="h-5 w-2.5 rounded-t-full border border-[var(--cr-border)] bg-stone-900"
					style="box-shadow: inset 0 0 6px rgba(217,155,102,{tubeOpacity(threshold)});"
				></span>
			{:else}
				<div class="h-7 w-3.5 rounded-t-full border border-[var(--cr-border-strong)] bg-[#0b1510] p-0.5">
					<div
						class="h-full w-full rounded-t-full transition-all duration-300"
						style="background: radial-gradient(circle, rgba(216,174,86,{tubeOpacity(threshold)}), transparent);"
					></div>
				</div>
			{/if}
		{/each}
	</div>

	<label
		class="flex cursor-pointer items-center font-mono text-xs font-semibold uppercase {variant === 'desk'
			? 'gap-2'
			: 'gap-2.5 tracking-wider'}"
	>
		<span>{powerLabel}</span>
		<input
			type="checkbox"
			{...({ switch: '' } as Record<string, string>)}
			class="century-switch"
			checked={radio.power !== 'OFF'}
			onchange={() => void radio.togglePower()}
		/>
	</label>
</div>
