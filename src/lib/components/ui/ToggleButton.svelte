<script lang="ts">
	import type { Snippet } from 'svelte';

	interface Props {
		label: string;
		pressed: boolean;
		onclick: () => void;
		disabled?: boolean;
		ariaLabel?: string;
		icon?: Snippet;
		class?: string;
		activeClass?: string;
		inactiveClass?: string;
	}

	let {
		label,
		pressed,
		onclick,
		disabled = false,
		ariaLabel,
		icon,
		class: className = '',
		activeClass = 'border-[var(--cr-accent)] bg-[var(--cr-accent)] text-[var(--cr-accent-ink)] ring-1 ring-inset ring-current/40',
		inactiveClass = 'border-[var(--cr-border)] bg-[var(--cr-panel)] text-[var(--cr-muted)] hover:border-[var(--cr-accent)] hover:text-[var(--cr-text)]'
	}: Props = $props();
</script>

<button
	type="button"
	aria-pressed={pressed}
	aria-label={ariaLabel}
	{disabled}
	{onclick}
	class="century-control century-tap inline-flex items-center justify-center gap-1.5 rounded-sm border font-mono font-semibold disabled:cursor-not-allowed disabled:opacity-50 {pressed
		? activeClass
		: inactiveClass} {className}"
>
	{#if icon}
		{@render icon()}
	{/if}
	{#if pressed}
		<span aria-hidden="true" data-active-indicator="true" class="inline-flex shrink-0 items-center">
			<svg viewBox="0 0 12 12" class="h-3 w-3 fill-none stroke-current" stroke-width="2">
				<path d="M2.2 6.3 4.8 9l5-5.8" stroke-linecap="round" stroke-linejoin="round" />
			</svg>
		</span>
	{/if}
	<span>{label}</span>
</button>
