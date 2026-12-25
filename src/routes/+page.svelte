<script lang="ts">
	import { onDestroy, onMount, type Component } from 'svelte';
	import BroadcasterDeskSkin from '$lib/components/BroadcasterDeskSkin.svelte';
	import ThemeToggle from '$lib/components/ThemeToggle.svelte';
	import { radio } from '$lib/state/radioStore.svelte';
	import {
		SHORTCUTS_STORAGE_KEY,
		parseShortcutsEnabled,
		shouldHandleGlobalShortcut
	} from '$lib/utils/keyboardShortcuts';

	type ViewSkin = 'lab' | 'desk';
	const VIEW_STORAGE_KEY = 'century-radio-view';

	let activeSkin = $state<ViewSkin>('desk');
	let LabSkinComponent = $state<Component | null>(null);
	let labSkinLoadPromise: Promise<void> | null = null;
	let labSkinLoadError = $state(false);
	let shortcutsEnabled = $state(true);

	function ensureLabSkin(): Promise<void> {
		if (LabSkinComponent) return Promise.resolve();
		if (!labSkinLoadPromise) {
			labSkinLoadError = false;
			labSkinLoadPromise = import('$lib/components/BraunLabSkin.svelte')
				.then((mod) => {
					LabSkinComponent = mod.default;
				})
				.catch(() => {
					labSkinLoadError = true;
					labSkinLoadPromise = null;
				});
		}
		return labSkinLoadPromise;
	}

	onMount(() => {
		try {
			const saved = localStorage.getItem(VIEW_STORAGE_KEY);
			if (saved === 'lab' || saved === 'desk') {
				activeSkin = saved;
				if (saved === 'lab') {
					void ensureLabSkin();
				}
			}
		} catch {}

		try {
			shortcutsEnabled = parseShortcutsEnabled(localStorage.getItem(SHORTCUTS_STORAGE_KEY));
		} catch {}

		const onStorage = (e: StorageEvent) => {
			if (e.key !== SHORTCUTS_STORAGE_KEY) return;
			shortcutsEnabled = parseShortcutsEnabled(e.newValue);
		};
		window.addEventListener('storage', onStorage);
		return () => window.removeEventListener('storage', onStorage);
	});

	function switchView(next: ViewSkin) {
		activeSkin = next;
		if (next === 'lab') {
			void ensureLabSkin();
		}
		try {
			localStorage.setItem(VIEW_STORAGE_KEY, next);
		} catch {}
	}

	function toggleShortcuts() {
		shortcutsEnabled = !shortcutsEnabled;
		try {
			localStorage.setItem(SHORTCUTS_STORAGE_KEY, String(shortcutsEnabled));
		} catch {}
	}

	function handleGlobalKeydown(e: KeyboardEvent) {
		if (!shouldHandleGlobalShortcut(e, shortcutsEnabled)) {
			return;
		}
		if (e.key === 'p' || e.key === 'P') {
			void radio.togglePower();
		} else if (e.key === 'm' || e.key === 'M') {
			radio.toggleMute();
		} else if (e.key === ' ' && radio.power === 'ON') {
			e.preventDefault();
			radio.togglePause();
		} else if (e.key === 'v' || e.key === 'V') {
			switchView(activeSkin === 'lab' ? 'desk' : 'lab');
		} else {
			const digit = parseInt(e.key, 10);
			if (!Number.isNaN(digit) && digit >= 1 && digit <= radio.stations.length) {
				const st = radio.stations[digit - 1];
				if (st) radio.tuneToStation(st);
			}
		}
	}

	onDestroy(() => {
		radio.destroy();
	});
</script>

<svelte:window
	onkeydown={handleGlobalKeydown}
	onpointerdown={() => void radio.audio?.ensureUnlocked()}
/>

<div data-skin={activeSkin} class="min-h-dvh bg-[var(--cr-page-bg)] text-[var(--cr-text)] transition-colors duration-200">
	<a
		href="#main-content"
		class="visually-hidden fixed left-3 top-3 z-50 rounded-md bg-[var(--cr-text)] px-3 py-2 font-mono text-xs text-[var(--cr-chassis)]"
	>
		Skip to radio receiver
	</a>

	<!-- Accessible Live Status Announcement -->
	<div class="visually-hidden" aria-live="polite" aria-atomic="true">
		{#if radio.power === 'ON'}
			{radio.isSignalLocked
				? `Tuned to ${radio.activeStationMeta.callsign} at ${Math.round(radio.frequencyKHz)} kilohertz, ${radio.broadcastDay.id}`
				: `Static at ${Math.round(radio.frequencyKHz)} kilohertz`}
		{/if}
	</div>

	<header class="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 border-b border-[var(--cr-border)] px-4 pt-6 pb-4">
		<div>
			<div class="flex flex-wrap items-baseline gap-3">
				<h1 class="font-editorial text-2xl font-semibold tracking-tight text-[var(--cr-text)]">
					Century Radio
				</h1>
				<span class="font-mono text-xs font-semibold tracking-widest text-[var(--cr-muted)] uppercase">
					{radio.broadcastDay.id.slice(0, 4)} AM Broadcast
				</span>
				<span
					class="inline-flex items-center gap-1.5 rounded-sm border px-2 py-0.5 font-mono text-[10px] font-semibold tracking-wider uppercase {radio.power === 'ON'
						? 'border-[var(--cr-accent)] bg-[var(--cr-accent)] text-[var(--cr-accent-ink)]'
						: 'border-[var(--cr-border)] text-[var(--cr-muted)]'}"
				>
					<span
						aria-hidden="true"
						class="h-1.5 w-1.5 rounded-full {radio.power === 'ON'
							? 'bg-[var(--cr-accent-ink)]'
							: 'bg-[var(--cr-muted)]'}"
					></span>
					{radio.power === 'ON' ? 'On Air' : radio.power === 'WARMING_UP' ? 'Warming' : 'Standby'}
				</span>
			</div>
			<p class="mt-0.5 font-editorial text-sm italic text-[var(--cr-muted)]">
				On this day 100 years ago, continuous AM newsroom dispatches, drama, and 78rpm shellac records.
			</p>
		</div>

		<div class="flex flex-wrap items-center gap-2">
			<div
				class="inline-flex rounded-md border border-[var(--cr-border)] bg-[var(--cr-chassis)] p-0.5 font-mono text-xs"
				role="group"
				aria-label="Receiver View Mode"
			>
				<button
					type="button"
					aria-pressed={activeSkin === 'desk'}
					onclick={() => switchView('desk')}
					class="century-control century-tap rounded-sm px-3 py-1.5 font-semibold {activeSkin === 'desk'
						? 'bg-[var(--cr-accent)] text-[var(--cr-accent-ink)]'
						: 'text-[var(--cr-muted)] hover:text-[var(--cr-text)]'}"
				>
					Broadcaster’s Desk
				</button>
				<button
					type="button"
					aria-pressed={activeSkin === 'lab'}
					onclick={() => switchView('lab')}
					class="century-control century-tap rounded-sm px-3 py-1.5 font-semibold {activeSkin === 'lab'
						? 'bg-[var(--cr-accent)] text-[var(--cr-accent-ink)]'
						: 'text-[var(--cr-muted)] hover:text-[var(--cr-text)]'}"
				>
					Listener Receiver
				</button>
			</div>

			<ThemeToggle />
		</div>
	</header>

	<main id="main-content" tabindex="-1" class="px-4 pb-6 pt-5">
		{#if activeSkin === 'desk'}
			<BroadcasterDeskSkin />
		{:else if LabSkinComponent}
			<LabSkinComponent />
		{:else}
			<section
				aria-label="Loading Listener Receiver"
				class="mx-auto max-w-5xl rounded-xl border border-[var(--cr-border-strong)] bg-[var(--cr-chassis)] p-6 text-[var(--cr-text)] sm:p-9"
			>
				{#if labSkinLoadError}
					<div class="flex flex-wrap items-center justify-between gap-3">
						<p class="font-mono text-xs text-[var(--cr-muted)]">
							Unable to load Listener Receiver view.
						</p>
						<button
							type="button"
							onclick={() => void ensureLabSkin()}
							class="century-control century-tap rounded-sm border border-[var(--cr-border-strong)] bg-[var(--cr-panel)] px-3 py-1.5 font-mono text-xs font-semibold text-[var(--cr-text)]"
						>
							Retry
						</button>
					</div>
				{:else}
					<p class="font-mono text-xs tracking-wider text-[var(--cr-muted)] uppercase" role="status">
						Loading Listener Receiver…
					</p>
				{/if}
			</section>
		{/if}
	</main>

	<footer class="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 border-t border-[var(--cr-border)] px-4 pt-4 pb-10 font-mono text-[11px] text-[var(--cr-muted)]">
		<div class="flex flex-wrap items-center gap-2.5">
			<button
				type="button"
				aria-pressed={shortcutsEnabled}
				onclick={toggleShortcuts}
				class="century-control century-tap inline-flex items-center gap-1.5 rounded-sm border px-2 py-1 font-mono text-[11px] font-semibold {shortcutsEnabled
					? 'border-[var(--cr-border-strong)] bg-[var(--cr-chassis)] text-[var(--cr-text)] hover:border-[var(--cr-accent)]'
					: 'border-[var(--cr-border)] bg-transparent text-[var(--cr-muted)] hover:border-[var(--cr-accent)] hover:text-[var(--cr-text)]'}"
			>
				<span
					aria-hidden="true"
					class="h-1.5 w-1.5 rounded-full {shortcutsEnabled
						? 'bg-[var(--cr-accent)]'
						: 'bg-[var(--cr-muted)]/60'}"
				></span>
				Shortcuts: {shortcutsEnabled ? 'On' : 'Off'}
			</button>
			<span class={shortcutsEnabled ? '' : 'opacity-45 line-through'}>
				[P] Power · [Space] Pause · [M] Mute · [1–6] Stations · [V] Switch View
			</span>
		</div>
		<span>Sources: Wikipedia Daily Chronicles · Historical Press Citations · Internet Archive Great 78 Project</span>
	</footer>
</div>
