<script lang="ts">
	import type { Snippet } from 'svelte';

	type ScrollRegionLabelProps =
		| { ariaLabel: string; ariaLabelledby?: undefined }
		| { ariaLabel?: undefined; ariaLabelledby: string };

	type Props = ScrollRegionLabelProps & {
		id?: string;
		class?: string;
		children: Snippet;
	};

	let {
		id,
		ariaLabel,
		ariaLabelledby,
		class: className = '',
		children
	}: Props = $props();

	const resolvedClass = $derived(['century-scroll', className].filter(Boolean).join(' '));
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -- Scrollable region must be keyboard-focusable (WCAG 2.2 SC 2.1.1) -->
<div
	{id}
	role="region"
	tabindex="0"
	aria-label={ariaLabel}
	aria-labelledby={ariaLabelledby}
	class={resolvedClass}
>
	{@render children()}
</div>
