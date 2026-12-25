<script lang="ts">
	import { formatCenturyDateLong } from '$lib/data/sampleBroadcast';
	import { AM_MAX_KHZ, AM_MIN_KHZ } from '$lib/physics/dialPhysics';
	import { radio } from '$lib/state/radioStore.svelte';
	import { formatClockSec } from '$lib/utils/formatters';
	import LiveConsolePanel from './LiveConsolePanel.svelte';
	import PhosphorOscilloscope from './PhosphorOscilloscope.svelte';
	import ExternalLinkIcon from './controls/ExternalLinkIcon.svelte';
	import HistoricalDateControl from './controls/HistoricalDateControl.svelte';
	import PowerWarmupControl from './controls/PowerWarmupControl.svelte';
	import StationPresetStrip from './controls/StationPresetStrip.svelte';
	import VolumeControl from './controls/VolumeControl.svelte';
	import SelectableButton from './ui/SelectableButton.svelte';

	type DeskTab = 'clippings' | 'schedule';
	let activeTab = $state<DeskTab>('clippings');
	let tabRefs: Record<DeskTab, HTMLButtonElement | null> = {
		clippings: null,
		schedule: null
	};

	const stationMode = $derived(radio.activeStationMeta.mode);
	const clipKeys = $derived.by(() => {
		const used = new Set<string>();
		return radio.broadcastDay.clippings.map((clip, idx) => {
			const base = clip.id?.trim().replace(/\s+/g, '-') ?? '';
			let candidate = base.length > 0 && !used.has(base) ? base : base ? `${base}-${idx}` : `${idx}`;
			let suffix = 1;
			while (used.has(candidate)) {
				candidate = `${base ? `${base}-` : ''}${idx}-${suffix++}`;
			}
			used.add(candidate);
			return candidate;
		});
	});

	function selectTab(tab: DeskTab, moveFocus = false) {
		activeTab = tab;
		if (moveFocus) {
			tabRefs[tab]?.focus();
		}
	}

	function onTabKeydown(e: KeyboardEvent) {
		const order: DeskTab[] = ['clippings', 'schedule'];
		const idx = order.indexOf(activeTab);
		if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
			e.preventDefault();
			selectTab(order[(idx + 1) % order.length], true);
		} else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
			e.preventDefault();
			selectTab(order[(idx - 1 + order.length) % order.length], true);
		} else if (e.key === 'Home') {
			e.preventDefault();
			selectTab(order[0], true);
		} else if (e.key === 'End') {
			e.preventDefault();
			selectTab(order[order.length - 1], true);
		}
	}
</script>

<section
	aria-label="Broadcaster's Desk Receiver and Wire Console"
	class="mx-auto max-w-6xl space-y-6"
>
	<!-- Bauhaus Architectural Newsroom Strip -->
	<div class="rounded-md border border-[var(--cr-border)] bg-[var(--cr-chassis)] p-4 text-[var(--cr-text)] sm:p-5">
		<div class="grid grid-cols-1 items-center gap-5 lg:grid-cols-12">
			<!-- Left: Station Identity + Date Selector -->
			<div class="space-y-2.5 lg:col-span-5">
				<div class="flex flex-wrap items-center gap-2">
					<span
						aria-hidden="true"
						class="inline-block h-2.5 w-2.5 rounded-full"
						style="background-color: {radio.power === 'OFF'
							? '#78716c'
							: radio.power === 'WARMING_UP'
								? '#d99b66'
								: 'var(--cr-accent)'};"
					></span>
					<span class="font-mono text-xs font-semibold tracking-wider uppercase">
						{radio.activeStationMeta.callsign}
					</span>
					<span class="font-mono text-xs text-[var(--cr-muted)]">
						· {Math.round(radio.frequencyKHz)} kHz · {radio.activeStationMeta.location}
					</span>
				</div>

				<div class="font-editorial text-2xl font-semibold leading-tight tracking-tight">
					{formatCenturyDateLong(radio.broadcastDay.id)}
				</div>

				<HistoricalDateControl variant="desk" idPrefix="desk" section="navigator" />
			</div>

			<!-- Center: Compact Amber CRT Scope + Tuning Dial -->
			<div class="space-y-2 border-t border-[var(--cr-border)] pt-4 lg:col-span-4 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-5">
				<PhosphorOscilloscope variant="amber" />
				<div class="flex items-center gap-3">
					<label for="desk-tuning-slider" class="font-mono text-[10px] font-semibold tracking-wider text-[var(--cr-muted)] uppercase">
						Dial
					</label>
					<input
						id="desk-tuning-slider"
						type="range"
						min={AM_MIN_KHZ}
						max={AM_MAX_KHZ}
						step="1"
						value={Math.round(radio.frequencyKHz)}
						class="century-slider"
						style="--attr-min: {AM_MIN_KHZ}; --attr-max: {AM_MAX_KHZ}; --control-value: {radio.frequencyKHz};"
						oninput={(e) => radio.setFrequency(Number((e.currentTarget as HTMLInputElement).value), true)}
					/>
					<span class="shrink-0 font-mono text-xs font-bold">
						{Math.round(radio.frequencyKHz)}
					</span>
				</div>
			</div>

			<!-- Right: Power + Volume + Landmark Jump -->
			<div class="flex flex-col justify-between gap-2.5 border-t border-[var(--cr-border)] pt-4 lg:col-span-3 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-5">
				<PowerWarmupControl variant="desk" />
				<VolumeControl variant="desk" idPrefix="desk" />
				<HistoricalDateControl variant="desk" section="landmark" />
			</div>
		</div>

		<!-- Station Preset Band Strip -->
		<StationPresetStrip variant="desk" />
	</div>

	<!-- Two-Column Bauhaus Editorial Desk: Live Console + Press Wire / Schedule -->
	<div class="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
		<div class="lg:col-span-7">
			<LiveConsolePanel variant="desk" />
		</div>

		<aside
			aria-label="Archival Clippings and Program Guide"
			class="rounded-md border border-[var(--cr-border)] bg-[var(--cr-chassis)] lg:col-span-5"
		>
			<div class="century-tablist px-3 pt-1 font-mono uppercase" role="tablist" aria-label="Editorial Desk Views">
				<button
					bind:this={tabRefs.clippings}
					type="button"
					role="tab"
					id="desk-tab-clippings"
					aria-selected={activeTab === 'clippings'}
					tabindex={activeTab === 'clippings' ? 0 : -1}
					onclick={() => selectTab('clippings')}
					onkeydown={onTabKeydown}
				>
					Press Clippings ({radio.broadcastDay.clippings.length})
				</button>
				<button
					bind:this={tabRefs.schedule}
					type="button"
					role="tab"
					id="desk-tab-schedule"
					aria-selected={activeTab === 'schedule'}
					tabindex={activeTab === 'schedule' ? 0 : -1}
					onclick={() => selectTab('schedule')}
					onkeydown={onTabKeydown}
				>
					Program Guide ({stationMode === 'music_78' ? radio.kfoxPlaylist.length : radio.broadcastDay.segments.length})
				</button>
			</div>

			<!-- Tab Panel 1: Press Clippings -->
			<div
				role="tabpanel"
				aria-labelledby="desk-tab-clippings"
				hidden={activeTab !== 'clippings' ? 'until-found' : undefined}
				onbeforematch={() => selectTab('clippings')}
			>
				<div class="century-scroll max-h-[620px] divide-y divide-[var(--cr-border)] overflow-y-auto px-4 py-2">
					{#if radio.broadcastDay.clippings.length === 0}
						<p class="py-3 font-mono text-xs text-[var(--cr-muted)]">
							No archival clippings indexed for this date yet.
						</p>
					{:else}
						{#each radio.broadcastDay.clippings as clip, idx}
							{@const clipKey = clipKeys[idx]}
							<details
								class="century-accordion-item py-3"
								open={idx < 2}
							>
								<summary class="text-sm font-semibold leading-snug text-[var(--cr-text)]">
									<span class="flex-1">
										<span class="block font-mono text-[10px] font-semibold tracking-wider text-[var(--cr-accent)] uppercase">
											{clip.masthead} · {clip.date}
										</span>
										<span id="desk-clip-title-{clipKey}" class="font-editorial text-[0.98rem] font-semibold">{clip.headline}</span>
									</span>
								</summary>
								<div class="font-editorial mt-2 border-t border-[var(--cr-border)] pt-2 text-sm leading-relaxed text-[var(--cr-muted)]">
									<p>{clip.summary}</p>
									{#if clip.url}
										<a
											href={clip.url}
											target="_blank"
											rel="noreferrer"
											aria-labelledby="desk-clip-link-{clipKey} desk-clip-title-{clipKey}"
											class="century-tap mt-2 inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-[var(--cr-accent)] underline underline-offset-2"
										>
											<span id="desk-clip-link-{clipKey}">Read Original Primary Source</span>
											<ExternalLinkIcon />
										</a>
									{/if}
								</div>
							</details>
						{/each}
					{/if}
				</div>
			</div>

			<!-- Tab Panel 2: Program Guide -->
			<div
				role="tabpanel"
				aria-labelledby="desk-tab-schedule"
				hidden={activeTab !== 'schedule' ? 'until-found' : undefined}
				onbeforematch={() => selectTab('schedule')}
			>
				<div class="century-scroll max-h-[620px] space-y-2 overflow-y-auto p-4">
					{#if stationMode === 'music_78' && radio.kfoxPlaylist.length > 0}
						<div class="mb-2 font-mono text-[10px] font-semibold tracking-wider text-[var(--cr-muted)] uppercase">
							KFOX-78 Verified 1920s Turntable Rotation
						</div>
						{#each radio.kfoxPlaylist as tr, idx}
							{@const isSelected = idx === radio.kfoxIndex}
							<SelectableButton
								selectionMode="current"
								selected={isSelected}
								onclick={() => radio.selectKfoxTrack(idx)}
								activeClass="border-[var(--cr-accent)] bg-[var(--cr-accent)]/12 ring-1 ring-inset ring-[var(--cr-accent)]"
								inactiveClass="border-[var(--cr-border)] bg-[var(--cr-newsprint)] hover:border-[var(--cr-accent)]"
								class="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs"
							>
								<div class="min-w-0 flex-1">
									<div class="font-mono text-[10px] text-[var(--cr-muted)] uppercase">
										{tr.category} · {tr.year}{isSelected ? (radio.power === 'ON' ? ' · SPINNING NOW' : ' · CUED') : ''}
									</div>
									<div class="font-editorial truncate text-sm font-semibold">{tr.title}</div>
									<div class="truncate text-[11px] text-[var(--cr-muted)]">{tr.creator}</div>
								</div>
								<span class="shrink-0 font-mono text-[11px] text-[var(--cr-muted)]">
									{formatClockSec(tr.durationSec)}
								</span>
							</SelectableButton>
						{/each}
					{:else}
						<div class="mb-2 flex items-center justify-between font-mono text-[10px] font-semibold tracking-wider text-[var(--cr-muted)] uppercase">
							<span>{radio.broadcastDay.stationCallsign} Daily Continuity</span>
							<span>Total {formatClockSec(radio.broadcastDay.totalDurationSec)}</span>
						</div>
						{#each radio.broadcastDay.segments as seg, idx}
							{@const isCurrent = idx === radio.currentSegmentIndex}
							<SelectableButton
								selectionMode="current"
								selected={isCurrent}
								onclick={() => radio.selectSegment(idx)}
								activeClass="border-[var(--cr-accent)] bg-[var(--cr-accent)]/12 ring-1 ring-inset ring-[var(--cr-accent)]"
								inactiveClass="border-[var(--cr-border)] bg-[var(--cr-newsprint)] hover:border-[var(--cr-accent)]"
								class="flex w-full items-start justify-between gap-2.5 px-3 py-2.5 text-left text-xs"
							>
								<div class="min-w-0 flex-1">
									<div class="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
										<span class="font-semibold {isCurrent ? 'text-[var(--cr-accent)]' : 'text-[var(--cr-muted)]'}">
											{String(seg.order).padStart(2, '0')} · +{formatClockSec(seg.scheduledOffsetSec)}
										</span>
										<span class="text-[var(--cr-muted)]">· {seg.type.replace(/_/g, ' ')}</span>
										{#if isCurrent}
											<span
												class="rounded-sm px-1.5 py-0.5 text-[9px] font-semibold uppercase {radio.power === 'ON'
													? 'bg-[var(--cr-accent)] text-[var(--cr-accent-ink)]'
													: 'border border-[var(--cr-border-strong)] bg-[var(--cr-panel)] text-[var(--cr-muted)]'}"
											>
												{radio.power === 'ON' ? 'On Air' : 'Cued'}
											</span>
										{/if}
									</div>
									<div class="font-editorial mt-0.5 text-sm font-semibold leading-snug">{seg.title}</div>
									{#if seg.speakerRole}
										<div class="mt-0.5 font-mono text-[10px] text-[var(--cr-muted)]">
											{seg.speakerRole}
										</div>
									{/if}
								</div>
								<span class="shrink-0 font-mono text-[11px] text-[var(--cr-muted)]">
									{formatClockSec(seg.durationSec)}
								</span>
							</SelectableButton>
						{/each}
					{/if}
				</div>
			</div>
		</aside>
	</div>
</section>
