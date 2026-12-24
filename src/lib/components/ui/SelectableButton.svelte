<script lang="ts">
	import type { Snippet } from 'svelte';

	interface Props {
		selected: boolean;
		selectionMode: 'pressed' | 'current';
		onclick: () => void;
		disabled?: boolean;
		class?: string;
		activeClass?: string;
		inactiveClass?: string;
		children: Snippet;
	}

	let {
		selected,
		selectionMode,
		onclick,
		disabled = false,
		class: className = '',
		activeClass = 'border-[var(--cr-accent)] bg-[var(--cr-accent)] text-[var(--cr-accent-ink)] ring-1 ring-inset ring-current/40',
		inactiveClass = 'border-[var(--cr-border)] bg-[var(--cr-panel)] hover:border-[var(--cr-accent)]',
		children
	}: Props = $props();
</script>

<button
	type="button"
	aria-pressed={selectionMode === 'pressed' ? selected : undefined}
	aria-current={selectionMode === 'current' && selected ? 'true' : undefined}
	{disabled}
	{onclick}
	class="century-control century-tap rounded-sm border {selected
		? activeClass
		: inactiveClass} {className}"
>
	{#if selected}
		<span aria-hidden="true" data-active-indicator="true" class="inline-flex shrink-0 items-center">
			<svg viewBox="0 0 12 12" class="h-3 w-3 fill-none stroke-current" stroke-width="2">
				<path d="M2.2 6.3 4.8 9l5-5.8" stroke-linecap="round" stroke-linejoin="round" />
			</svg>
		</span>
	{/if}
	{@render children()}
</button>
