<script lang="ts">
	import type { NewspaperClipping } from '$lib/types/broadcast';
	import ExternalLinkIcon from './controls/ExternalLinkIcon.svelte';

	let {
		variant = 'lab',
		clip,
		defaultOpen = false
	}: {
		variant?: 'lab' | 'desk';
		clip: NewspaperClipping;
		defaultOpen?: boolean;
	} = $props();
</script>

{#if variant === 'desk'}
	<details class="century-accordion-item py-3" open={defaultOpen}>
		<summary class="text-sm font-semibold leading-snug text-[var(--cr-text)]">
			<span class="flex-1">
				<span class="block font-mono text-[10px] font-semibold tracking-wider text-[var(--cr-accent)] uppercase">
					{clip.masthead} · {clip.date}
				</span>
				<span class="font-editorial text-[0.98rem] font-semibold">{clip.headline}</span>
			</span>
		</summary>
		<div class="font-editorial mt-2 border-t border-[var(--cr-border)] pt-2 text-sm leading-relaxed text-[var(--cr-muted)]">
			<p>{clip.summary}</p>
			{#if clip.url}
				<a
					href={clip.url}
					target="_blank"
					rel="noreferrer"
					class="century-tap mt-2 inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-[var(--cr-accent)] underline underline-offset-2"
				>
					<span>Read Original Primary Source<span class="visually-hidden">: {clip.headline}</span></span>
					<ExternalLinkIcon />
				</a>
			{/if}
		</div>
	</details>
{:else}
	<article class="rounded-sm border border-[var(--cr-border)] bg-[var(--cr-dial-face)] p-3.5">
		<div class="flex items-center justify-between gap-2 font-mono text-[10px] text-[var(--cr-muted)] uppercase">
			<span>{clip.masthead}</span>
			<span>{clip.date}</span>
		</div>
		<h4 class="font-editorial mt-1 text-base font-semibold text-[var(--cr-text)]">{clip.headline}</h4>
		<p class="font-editorial mt-1 text-sm leading-relaxed text-[var(--cr-muted)]">{clip.summary}</p>
		{#if clip.url}
			<a
				href={clip.url}
				target="_blank"
				rel="noreferrer"
				class="century-tap mt-2 inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-[var(--cr-accent)] underline underline-offset-2"
			>
				<span>Inspect Original Dispatch<span class="visually-hidden">: {clip.headline}</span></span>
				<ExternalLinkIcon />
			</a>
		{/if}
	</article>
{/if}
