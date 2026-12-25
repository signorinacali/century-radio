<script lang="ts" module>
	export type HeadingLevel = 2 | 3 | 4;
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';

	interface Props {
		level: HeadingLevel;
		id?: string;
		visuallyHidden?: boolean;
		class?: string;
		children: Snippet;
	}

	let {
		level,
		id,
		visuallyHidden = false,
		class: className = '',
		children
	}: Props = $props();

	const resolvedClass = $derived(
		[visuallyHidden ? 'visually-hidden' : '', className].filter(Boolean).join(' ') || undefined
	);
</script>

{#if level === 2}
	<h2 {id} class={resolvedClass}>{@render children()}</h2>
{:else if level === 3}
	<h3 {id} class={resolvedClass}>{@render children()}</h3>
{:else}
	<h4 {id} class={resolvedClass}>{@render children()}</h4>
{/if}
