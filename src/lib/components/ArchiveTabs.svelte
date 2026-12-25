<script lang="ts" module>
	import type { Snippet } from 'svelte';

	export interface ArchiveTabItem {
		id: string;
		tabId: string;
		panelId: string;
		label: string;
		panel: Snippet;
	}
</script>

<script lang="ts">
	interface Props {
		tabs: ArchiveTabItem[];
		activeTabId?: string;
		ariaLabel: string;
		tablistClass?: string;
		onTabChange?: (tabId: string) => void;
	}

	let {
		tabs,
		activeTabId = $bindable<string | undefined>(undefined),
		ariaLabel,
		tablistClass = '',
		onTabChange
	}: Props = $props();

	let internalActiveId = $state<string>('');
	const currentTabId = $derived(activeTabId ?? (internalActiveId || tabs[0]?.id || ''));

	let tabRefs: Record<string, HTMLButtonElement | null> = {};

	function selectTab(id: string, moveFocus = false) {
		internalActiveId = id;
		if (activeTabId !== undefined) {
			activeTabId = id;
		}
		onTabChange?.(id);
		if (moveFocus) {
			tabRefs[id]?.focus();
		}
	}

	function onTabKeydown(e: KeyboardEvent) {
		if (tabs.length === 0) return;
		const idx = Math.max(
			0,
			tabs.findIndex((t) => t.id === currentTabId)
		);
		if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
			e.preventDefault();
			selectTab(tabs[(idx + 1) % tabs.length].id, true);
		} else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
			e.preventDefault();
			selectTab(tabs[(idx - 1 + tabs.length) % tabs.length].id, true);
		} else if (e.key === 'Home') {
			e.preventDefault();
			selectTab(tabs[0].id, true);
		} else if (e.key === 'End') {
			e.preventDefault();
			selectTab(tabs[tabs.length - 1].id, true);
		}
	}

	const resolvedTablistClass = $derived(
		['century-tablist', tablistClass].filter(Boolean).join(' ')
	);
</script>

<div class={resolvedTablistClass} role="tablist" aria-label={ariaLabel}>
	{#each tabs as tab (tab.id)}
		{@const isSelected = currentTabId === tab.id}
		<button
			bind:this={tabRefs[tab.id]}
			type="button"
			role="tab"
			id={tab.tabId}
			aria-controls={tab.panelId}
			aria-selected={isSelected}
			tabindex={isSelected ? 0 : -1}
			onclick={() => selectTab(tab.id)}
			onkeydown={onTabKeydown}
		>
			{tab.label}
		</button>
	{/each}
</div>

{#each tabs as tab (tab.id)}
	{@const isSelected = currentTabId === tab.id}
	<div
		role="tabpanel"
		id={tab.panelId}
		aria-labelledby={tab.tabId}
		tabindex={isSelected ? 0 : undefined}
		hidden={!isSelected ? 'until-found' : undefined}
		onbeforematch={() => selectTab(tab.id)}
	>
		{@render tab.panel()}
	</div>
{/each}
