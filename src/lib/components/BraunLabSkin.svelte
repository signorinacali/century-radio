<script lang="ts">
	import { formatCenturyDateLong } from '$lib/data/sampleBroadcast';
	import { AM_MAX_KHZ, AM_MIN_KHZ } from '$lib/physics/dialPhysics';
	import { radio } from '$lib/state/radioStore.svelte';
	import { formatClockSec } from '$lib/utils/formatters';
	import {
		computeDialStationMarkers,
		frequencyToPercent,
		VERNIER_ANCHOR_TICKS,
		VERNIER_SCALE_TICKS
	} from '$lib/utils/dialLayout';
	import AnalogVuMeter from './AnalogVuMeter.svelte';
	import LiveConsolePanel from './LiveConsolePanel.svelte';
	import PhosphorOscilloscope from './PhosphorOscilloscope.svelte';
	import ExternalLinkIcon from './controls/ExternalLinkIcon.svelte';
	import HistoricalDateControl from './controls/HistoricalDateControl.svelte';
	import PowerWarmupControl from './controls/PowerWarmupControl.svelte';
	import StationPresetStrip from './controls/StationPresetStrip.svelte';
	import VolumeControl from './controls/VolumeControl.svelte';
	import SelectableButton from './ui/SelectableButton.svelte';

	let lastPointerX = 0;
	let lastPointerTime = 0;
	let pointerVelocity = 0;

	const dialPercent = $derived(frequencyToPercent(radio.frequencyKHz));
	const stationMarkers = $derived(computeDialStationMarkers(radio.stations));
	const upperStationMarkers = $derived(stationMarkers.filter((m) => !m.staggered));
	const staggeredStationMarkers = $derived(stationMarkers.filter((m) => m.staggered));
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

	function onVernierPointerDown(e: PointerEvent) {
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		radio.setDragging(true);
		lastPointerX = e.clientX;
		lastPointerTime = performance.now();
		pointerVelocity = 0;
	}

	function onVernierPointerMove(e: PointerEvent) {
		if (!radio.dial.isDragging) return;
		const now = performance.now();
		const dx = e.clientX - lastPointerX;
		const dt = Math.max(0.004, (now - lastPointerTime) / 1000);
		const deltaKHz = dx * 1.4;
		radio.setFrequency(radio.frequencyKHz + deltaKHz, true);
		pointerVelocity = deltaKHz / dt;
		lastPointerX = e.clientX;
		lastPointerTime = now;
	}

	function onVernierPointerUp() {
		if (!radio.dial.isDragging) return;
		radio.setDragging(false);
		radio.applyDialImpulse(pointerVelocity * 0.55);
	}

	function onVernierWheel(e: WheelEvent) {
		e.preventDefault();
		const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
		radio.applyDialImpulse(delta * 0.65);
	}
</script>

<section
	aria-label="Art Deco Listener Receiver"
	class="deco-cabinet relative mx-auto max-w-5xl rounded-xl border border-[var(--cr-border-strong)] bg-[var(--cr-chassis)] p-6 text-[var(--cr-text)] sm:p-9"
>
	<!-- Subtle Art Deco Corner Brass Rivets -->
	{#each ['left-4 top-4', 'right-4 top-4', 'left-4 bottom-4', 'right-4 bottom-4'] as pos}
		<span
			aria-hidden="true"
			class="pointer-events-none absolute {pos} flex h-2.5 w-2.5 items-center justify-center rounded-full border border-[var(--cr-accent)]/60 bg-[var(--cr-panel)]"
		>
			<span class="h-[1px] w-1.5 rotate-45 bg-[var(--cr-accent)]/70"></span>
		</span>
	{/each}

	<!-- Top Symmetrical Receiver Header -->
	<div class="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--cr-border)] pb-5">
		<div>
			<div class="flex items-center gap-2.5">
				<span
					aria-hidden="true"
					class="inline-block h-2.5 w-2.5 rounded-full transition-colors duration-300"
					style="background-color: {radio.power === 'OFF'
						? '#78716c'
						: radio.power === 'WARMING_UP'
							? '#d8ae56'
							: 'var(--cr-accent)'};"
				></span>
				<span class="font-mono text-xs tracking-[0.2em] text-[var(--cr-muted)] uppercase">
					Model CR-26 · {radio.activeStationMeta.callsign} · {radio.activeStationMeta.location}
				</span>
			</div>
			<h2 class="font-editorial mt-1.5 text-3xl font-semibold tracking-tight">
				{formatCenturyDateLong(radio.broadcastDay.id)}
			</h2>
		</div>

		<!-- Filament Tubes + Power Switch -->
		<PowerWarmupControl variant="lab" />
	</div>

	<!-- Telemetry Row: Oscilloscope + VU Meter -->
	<div class="mt-6 grid grid-cols-1 gap-4 md:grid-cols-3">
		<div class="md:col-span-2">
			<div class="mb-1.5 flex items-center justify-between font-mono text-[11px] tracking-wider text-[var(--cr-muted)] uppercase">
				<span>CRT Phosphor Monitor</span>
				<span>
					{radio.isSignalLocked
						? `LOCKED · ${radio.activeStationMeta.callsign}`
						: 'INTER-CARRIER STATIC'}
				</span>
			</div>
			<PhosphorOscilloscope variant="phosphor" />
		</div>
		<div>
			<div class="mb-1.5 flex items-center justify-between font-mono text-[11px] tracking-wider text-[var(--cr-muted)] uppercase">
				<span>Modulation</span>
				<span>{Math.round(radio.signalLock.signalStrength * 100)}% SIG</span>
			</div>
			<AnalogVuMeter />
		</div>
	</div>

	<!-- Vernier Drag Surface + Geometric Art Deco Frequency Scale -->
	<div class="mt-6 rounded-lg border border-[var(--cr-border-strong)] bg-[var(--cr-well)] p-4">
		<div class="mb-2 flex items-baseline justify-between">
			<div class="flex items-center gap-3">
				<span class="font-mono text-xs tracking-[0.18em] text-[var(--cr-muted)] uppercase">
					AM Broadcast Band
				</span>
				<div class="hidden items-center gap-1 sm:flex" title="Carrier signal lock" aria-hidden="true">
					{#each [0.2, 0.45, 0.7, 0.9] as thresh}
						<span
							class="h-1.5 w-3 rounded-xs transition-colors duration-150"
							style="background-color: {radio.power !== 'OFF' &&
							radio.signalLock.signalStrength >= thresh
								? 'var(--cr-accent)'
								: 'var(--cr-track)'};"
						></span>
					{/each}
				</div>
			</div>
			<span class="font-mono text-3xl font-bold tracking-tight">
				{Math.round(radio.frequencyKHz)}
				<span class="text-sm font-normal text-[var(--cr-muted)]">kHz</span>
			</span>
		</div>

		<div
			role="presentation"
			onpointerdown={onVernierPointerDown}
			onpointermove={onVernierPointerMove}
			onpointerup={onVernierPointerUp}
			onpointercancel={onVernierPointerUp}
			onwheel={onVernierWheel}
			class="vernier-dial relative mb-3 min-h-16 cursor-grab touch-pan-y select-none rounded-md border border-[var(--cr-border-strong)] bg-[var(--cr-dial-face)] px-4 active:cursor-grabbing"
		>
			<div class="relative py-2.5">
				<div class="relative h-4 font-mono text-[10px] tracking-wider text-[var(--cr-muted)]">
					{#each VERNIER_SCALE_TICKS as tick}
						{@const tickPos = frequencyToPercent(tick)}
						{@const isAnchor = VERNIER_ANCHOR_TICKS.has(tick)}
						<span
							class="absolute top-0 leading-none {isAnchor ? '' : 'vernier-tick-intermediate'} {tick ===
							AM_MIN_KHZ
								? 'left-0'
								: tick === AM_MAX_KHZ
									? 'right-0'
									: '-translate-x-1/2'}"
							style={tick === AM_MIN_KHZ || tick === AM_MAX_KHZ ? undefined : `left: ${tickPos}%;`}
						>
							{tick}
						</span>
					{/each}
				</div>

				<div class="vernier-station-labels mt-1.5">
					<div class="relative h-4 font-mono text-[10px] font-semibold">
						{#each upperStationMarkers as marker}
							{@const active = radio.signalLock.nearestStation?.id === marker.station.id}
							<span
								class="absolute top-0 -translate-x-1/2 leading-none {active
									? 'text-[var(--cr-accent)]'
									: 'text-[var(--cr-text)]'}"
								style="left: {marker.positionPercent}%;"
							>
								{marker.station.frequencyKHz}
							</span>
						{/each}
					</div>

					{#if staggeredStationMarkers.length > 0}
						<div class="relative h-4 font-mono text-[10px] font-semibold">
							{#each staggeredStationMarkers as marker}
								{@const active = radio.signalLock.nearestStation?.id === marker.station.id}
								<span
									class="absolute -top-0.5 flex -translate-x-1/2 flex-col items-center leading-none {active
										? 'text-[var(--cr-accent)]'
										: 'text-[var(--cr-text)]'}"
									style="left: {marker.positionPercent}%;"
								>
									<span aria-hidden="true" class="h-1.5 w-[1px] bg-[var(--cr-accent)]"></span>
									<span class="mt-0.5">{marker.station.frequencyKHz}</span>
								</span>
							{/each}
						</div>
					{/if}
				</div>

				<div class="vernier-station-ticks relative mt-2 h-3.5">
					{#each stationMarkers as marker}
						{@const active = radio.signalLock.nearestStation?.id === marker.station.id}
						<span
							aria-hidden="true"
							class="absolute top-0 -translate-x-1/2 rounded-full {active
								? 'h-3.5 w-[2px] bg-[var(--cr-accent)]'
								: 'h-2.5 w-[1.5px] bg-[var(--cr-accent)]/65'}"
							style="left: {marker.positionPercent}%;"
						></span>
					{/each}
				</div>

				<div class="vernier-compact-badge relative z-10 mt-1.5 w-full items-center justify-center">
					<span
						class="inline-flex items-center gap-1.5 rounded-sm border border-[var(--cr-border)] bg-[var(--cr-panel)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--cr-text)]"
					>
						<span class="text-[var(--cr-accent)]">{Math.round(radio.frequencyKHz)} kHz</span>
						<span class="text-[var(--cr-muted)]">·</span>
						<span>{radio.signalLock.nearestStation?.callsign ?? 'STATIC'}</span>
					</span>
				</div>

				<div
					class="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-[var(--cr-accent)]"
					style="left: {dialPercent}%;"
				></div>
			</div>
		</div>

		<div>
			<label for="braun-tuning-slider" class="visually-hidden">
				AM Tuning Frequency in Kilocycles
			</label>
			<input
				id="braun-tuning-slider"
				type="range"
				min={AM_MIN_KHZ}
				max={AM_MAX_KHZ}
				step="1"
				value={Math.round(radio.frequencyKHz)}
				aria-valuetext={`${Math.round(radio.frequencyKHz)} kilohertz`}
				class="century-slider"
				style="--attr-min: {AM_MIN_KHZ}; --attr-max: {AM_MAX_KHZ}; --control-value: {radio.frequencyKHz};"
				oninput={(e) => radio.setFrequency(Number((e.currentTarget as HTMLInputElement).value), true)}
			/>
		</div>
	</div>

	<!-- Asymmetric Instrument Control Strip (replaces 3-equal-card row) -->
	<div class="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-12">
		<div class="rounded-lg border border-[var(--cr-border)] bg-[var(--cr-panel)] p-4 lg:col-span-7">
			<StationPresetStrip variant="lab" />
			<VolumeControl variant="lab" idPrefix="braun" />
		</div>

		<div class="flex flex-col justify-between rounded-lg border border-[var(--cr-border)] bg-[var(--cr-panel)] p-4 lg:col-span-5">
			<HistoricalDateControl variant="lab" idPrefix="braun" />
		</div>
	</div>

	<!-- Station-Aware Live Program Surface -->
	<div class="mt-6">
		<LiveConsolePanel variant="lab" />
	</div>

	<!-- Collapsible Archival Clippings & Full Schedule Drawer -->
	<div class="mt-5 space-y-3">
		<details class="century-accordion-item rounded-lg border border-[var(--cr-border)] bg-[var(--cr-panel)] px-4 py-3">
			<summary class="century-tap font-mono text-xs font-semibold tracking-wider uppercase">
				<span>Archival Press Clippings &amp; Sources ({radio.broadcastDay.clippings.length})</span>
			</summary>
			<div class="century-scroll mt-3 max-h-72 space-y-2.5 overflow-y-auto pr-1">
				{#each radio.broadcastDay.clippings as clip, idx}
					{@const clipKey = clipKeys[idx]}
					<article class="rounded-sm border border-[var(--cr-border)] bg-[var(--cr-dial-face)] p-3.5">
						<div class="flex items-center justify-between gap-2 font-mono text-[10px] text-[var(--cr-muted)] uppercase">
							<span>{clip.masthead}</span>
							<span>{clip.date}</span>
						</div>
						<h4 id="braun-clip-title-{clipKey}" class="font-editorial mt-1 text-base font-semibold text-[var(--cr-text)]">{clip.headline}</h4>
						<p class="font-editorial mt-1 text-sm leading-relaxed text-[var(--cr-muted)]">{clip.summary}</p>
						{#if clip.url}
							<a
								href={clip.url}
								target="_blank"
								rel="noreferrer"
								aria-labelledby="braun-clip-link-{clipKey} braun-clip-title-{clipKey}"
								class="century-tap mt-2 inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-[var(--cr-accent)] underline underline-offset-2"
							>
								<span id="braun-clip-link-{clipKey}">Inspect Original Dispatch</span>
								<ExternalLinkIcon />
							</a>
						{/if}
					</article>
				{/each}
			</div>
		</details>

		<details class="century-accordion-item rounded-lg border border-[var(--cr-border)] bg-[var(--cr-panel)] px-4 py-3">
			<summary class="century-tap font-mono text-xs font-semibold tracking-wider uppercase">
				<span>Complete Broadcast Program Guide ({radio.broadcastDay.segments.length} Shows · {formatClockSec(radio.broadcastDay.totalDurationSec)})</span>
			</summary>
			<div class="century-scroll mt-3 max-h-72 space-y-1.5 overflow-y-auto pr-1">
				{#each radio.broadcastDay.segments as seg, idx}
					{@const active = idx === radio.currentSegmentIndex}
					<SelectableButton
						selectionMode="current"
						selected={active}
						onclick={() => radio.selectSegment(idx)}
						activeClass="border-[var(--cr-accent)] bg-[var(--cr-accent)]/12 ring-1 ring-inset ring-[var(--cr-accent)]"
						inactiveClass="border-[var(--cr-border)] bg-[var(--cr-dial-face)] hover:border-[var(--cr-accent)]"
						class="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-xs"
					>
						<div class="min-w-0 flex-1">
							<div class="flex items-center gap-2 font-mono text-[10px] text-[var(--cr-muted)]">
								<span>+{formatClockSec(seg.scheduledOffsetSec)}</span>
								<span>·</span>
								<span>{seg.type.replace(/_/g, ' ')}</span>
							</div>
							<div class="font-editorial truncate text-sm font-semibold text-[var(--cr-text)]">{seg.title}</div>
						</div>
						<span class="shrink-0 font-mono text-[11px] text-[var(--cr-muted)]">
							{formatClockSec(seg.durationSec)}
						</span>
					</SelectableButton>
				{/each}
			</div>
		</details>
	</div>
</section>
