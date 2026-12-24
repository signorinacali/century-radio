<script lang="ts">
	let { class: className = 'h-3 w-3' }: { class?: string } = $props();
</script>

<svg
	aria-hidden="true"
	viewBox="0 0 12 12"
	class="{className} fill-none stroke-current"
	stroke-width="1.5"
>
	<path d="M3.5 8.5L8.5 3.5M4.5 3.5h4v4" stroke-linecap="round" stroke-linejoin="round" />
</svg>
