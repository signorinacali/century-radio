<script lang="ts">
	import { motionPreference } from '$lib/state/motionPreference.svelte';
</script>

<button
	type="button"
	aria-pressed={motionPreference.isReducedMotion}
	onclick={() => motionPreference.toggle()}
	class="century-control century-tap inline-flex min-h-9 items-center gap-1.5 rounded-md border px-3 py-1.5 font-mono text-xs font-semibold {motionPreference.isReducedMotion
		? 'border-[var(--cr-accent)] bg-[var(--cr-accent)] text-[var(--cr-accent-ink)]'
		: 'border-[var(--cr-border)] bg-[var(--cr-chassis)] text-[var(--cr-text)] hover:border-[var(--cr-accent)]'}"
>
	<svg
		aria-hidden="true"
		viewBox="0 0 16 16"
		class="h-3.5 w-3.5 shrink-0 fill-none stroke-current"
		stroke-width="1.6"
	>
		{#if motionPreference.isReducedMotion}
			<rect x="3.5" y="3" width="3" height="10" rx="0.75" fill="currentColor" stroke="none" />
			<rect x="9.5" y="3" width="3" height="10" rx="0.75" fill="currentColor" stroke="none" />
		{:else}
			<path
				d="M1.5 8h2.5l1.8-4.2 2.4 8.4L10 6.2l1.4 1.8h3.1"
				stroke-linecap="round"
				stroke-linejoin="round"
			/>
		{/if}
	</svg>
	<span>Freeze meters</span>
</button>
