<script lang="ts">
	import { formatCenturyDateLong } from '$lib/data/sampleBroadcast';
	import { radio } from '$lib/state/radioStore.svelte';
	import { formatAudioStatusLabel, formatClockSec } from '$lib/utils/formatters';

	let { variant = 'lab' }: { variant?: 'lab' | 'desk' } = $props();

	const stationMode = $derived(radio.activeStationMeta.mode);
	const isBroadcastLocked = $derived(radio.isSignalLocked && stationMode === 'broadcast');
	const isMusic78 = $derived(radio.isSignalLocked && stationMode === 'music_78');
	const isMorse = $derived(radio.isSignalLocked && stationMode === 'morse_code');
	const isTimeSignal = $derived(radio.isSignalLocked && stationMode === 'time_signal');
	const showVoiceRecoveryBanner = $derived(
		radio.power === 'ON' && isBroadcastLocked && radio.ttsStatus === 'fallback'
	);

	let supportsBrowserSpeech = $state(true);
	$effect(() => {
		supportsBrowserSpeech =
			typeof window !== 'undefined' &&
			'speechSynthesis' in window &&
			typeof SpeechSynthesisUtterance !== 'undefined';
	});

	const activeDuration = $derived(
		radio.activeTrackDurationSec > 0 ? radio.activeTrackDurationSec : radio.currentSegment.durationSec
	);
	const activeDurationSec = $derived(Math.floor(activeDuration));
	const activeSliderMax = $derived(Math.max(1, activeDurationSec));
	const activeElapsedSec = $derived(
		Math.max(0, Math.min(activeDurationSec, Math.floor(radio.segmentElapsedSec)))
	);
	const activeElapsedLabel = $derived(formatClockSec(activeElapsedSec));
	const activeDurationLabel = $derived(formatClockSec(activeDuration));

	const kfoxDuration = $derived(
		radio.activeTrackDurationSec > 0
			? radio.activeTrackDurationSec
			: (radio.currentKfoxTrack?.durationSec ?? 180)
	);
	const kfoxDurationSec = $derived(Math.floor(kfoxDuration));
	const kfoxSliderMax = $derived(Math.max(1, kfoxDurationSec));
	const kfoxElapsedSec = $derived(
		Math.max(0, Math.min(kfoxDurationSec, Math.floor(radio.kfoxElapsedSec)))
	);
	const kfoxElapsedLabel = $derived(formatClockSec(kfoxElapsedSec));
	const kfoxDurationLabel = $derived(formatClockSec(kfoxDuration));
</script>

<div
	class="border border-[var(--cr-border)] p-5 sm:p-6 {variant === 'desk'
		? 'rounded-md bg-[var(--cr-newsprint)]'
		: 'rounded-lg bg-[var(--cr-card)]'}"
>
	{#if radio.power === 'OFF'}
		<div class="mb-4 flex flex-wrap items-center justify-between gap-3 border border-[var(--cr-border-strong)] bg-[var(--cr-panel)] px-4 py-3 {variant === 'desk' ? 'rounded-sm' : 'rounded-md'}">
			<div class="min-w-0 flex-1">
				<p class="font-mono text-[11px] font-semibold tracking-wider text-[var(--cr-text)] uppercase">
					Receiver in Standby
				</p>
				<p class="mt-0.5 text-xs text-[var(--cr-muted)]">
					Warm up the vacuum tubes to hear live {radio.broadcastDay.id.slice(0, 4)} AM audio, Morse telegraphy, and 78rpm records.
				</p>
			</div>
			<button
				type="button"
				onclick={() => void radio.togglePower()}
				class="century-control century-tap inline-flex items-center gap-2 rounded-sm border border-[var(--cr-accent)] bg-[var(--cr-accent)] px-3.5 py-2 font-mono text-xs font-semibold tracking-wide text-[var(--cr-accent-ink)] uppercase"
			>
				<svg aria-hidden="true" viewBox="0 0 16 16" class="h-3.5 w-3.5 fill-none stroke-current" stroke-width="1.6">
					<path d="M8 2v6" stroke-linecap="round" />
					<path d="M4.6 4.2a5 5 0 1 0 6.8 0" stroke-linecap="round" />
				</svg>
				<span>Power On Receiver</span>
			</button>
		</div>
	{/if}

	{#if isMorse}
		<!-- WCC-MARCONI: Live Decoded CW Telegraph Console -->
		<div class="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--cr-border)] pb-3">
			<div>
				<span class="font-mono text-[11px] font-semibold tracking-widest text-[var(--cr-accent)] uppercase">
					{radio.activeStationMeta.frequencyKHz} kHz · {radio.activeStationMeta.callsign} · {radio.activeStationMeta.location}
				</span>
				<h3 class="font-editorial mt-1 text-xl font-semibold leading-snug">
					Transatlantic Marine &amp; Press Continuous-Wave Telegraphy
				</h3>
			</div>
			<span class="rounded-sm border border-[var(--cr-border)] bg-[var(--cr-panel)] px-2.5 py-1 font-mono text-[10px] font-semibold tracking-wider uppercase">
				{radio.power === 'ON' ? 'CW Keying · 750 Hz' : 'Receiver Standby'}
			</span>
		</div>

		<div class="mt-4 rounded-sm border border-[var(--cr-border)] bg-[#0c140e] p-4 font-mono text-xs text-emerald-300 shadow-inner">
			<div class="mb-1.5 flex items-center justify-between text-[10px] tracking-wider text-emerald-300/80 uppercase">
				<span>Live Decoded Paper Tape</span>
				<span>17 WPM ITU CW</span>
			</div>
			<p class="min-h-14 break-words leading-relaxed tracking-wider">
				{radio.power === 'ON'
					? radio.morseTape || 'LISTENING FOR CARRIER KEYING...'
					: 'POWER ON RECEIVER TO COPY LIVE CHATHAM MARINE WIRE DISPATCHES.'}
			</p>
		</div>

		<details class="century-accordion-item mt-3 rounded-sm border border-[var(--cr-border)] bg-[var(--cr-panel)] px-3.5 py-2.5 text-xs">
			<summary class="century-tap font-mono font-semibold text-[var(--cr-text)]">
				<span>Full Transmitted Wire Text ({radio.broadcastDay.id})</span>
			</summary>
			<p class="mt-2 break-words font-mono text-[11px] leading-relaxed text-[var(--cr-muted)]">
				{radio.broadcastDay.morseDispatch}
			</p>
		</details>

	{:else if isTimeSignal}
		<!-- NAA-TIME: U.S. Naval Observatory Chronometer -->
		<div class="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--cr-border)] pb-3">
			<div>
				<span class="font-mono text-[11px] font-semibold tracking-widest text-[var(--cr-accent)] uppercase">
					{radio.activeStationMeta.frequencyKHz} kHz · {radio.activeStationMeta.callsign} · {radio.activeStationMeta.location}
				</span>
				<h3 class="font-editorial mt-1 text-xl font-semibold leading-snug">
					United States Naval Observatory Standard Time Signal
				</h3>
			</div>
			<span class="inline-flex items-center gap-1.5 rounded-sm border border-[var(--cr-border)] bg-[var(--cr-panel)] px-2.5 py-1 font-mono text-[10px] font-semibold tracking-wider uppercase">
				<span
					aria-hidden="true"
					class="inline-block h-2 w-2 rounded-full transition-opacity duration-75"
					style="background-color: {radio.power === 'ON' && radio.naaPulseActive
						? '#22c55e'
						: '#78716c'}; opacity: {radio.power === 'ON' && radio.naaPulseActive ? 1 : 0.45};"
				></span>
				{radio.power === 'ON' ? '1 Hz Arlington Sync' : 'Standby'}
			</span>
		</div>

		<div class="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
			<div class="rounded-sm border border-[var(--cr-border)] bg-[var(--cr-panel)] p-3">
				<div class="font-mono text-[10px] tracking-wider text-[var(--cr-muted)] uppercase">Historical Date</div>
				<div class="font-editorial mt-1 text-base font-semibold">{formatCenturyDateLong(radio.broadcastDay.id)}</div>
			</div>
			<div class="rounded-sm border border-[var(--cr-border)] bg-[var(--cr-panel)] p-3">
				<div class="font-mono text-[10px] tracking-wider text-[var(--cr-muted)] uppercase">75th Meridian (EST)</div>
				<div class="mt-1 font-mono text-2xl font-bold tracking-tight">{radio.chronometerEst || '--:--:--'}</div>
			</div>
			<div class="rounded-sm border border-[var(--cr-border)] bg-[var(--cr-panel)] p-3">
				<div class="font-mono text-[10px] tracking-wider text-[var(--cr-muted)] uppercase">Greenwich Mean (UTC)</div>
				<div class="mt-1 font-mono text-2xl font-bold tracking-tight">{radio.chronometerUtc || '--:--:--'}</div>
			</div>
		</div>

		<p class="font-editorial mt-4 max-w-[65ch] text-sm leading-relaxed text-[var(--cr-muted)]">
			Station NAA transmits standardized Naval Observatory pulses every second except the 29th and seconds 55 through 59, culminating in a long 1000 Hz tone on the exact minute mark used by mariners, telegraphers, and jewelers across North America.
		</p>

	{:else if isMusic78}
		<!-- KFOX-78: Non-Stop Great 78 Project Stream -->
		<div class="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--cr-border)] pb-3">
			<div class="min-w-0 flex-1">
				<span class="font-mono text-[11px] font-semibold tracking-widest text-[var(--cr-accent)] uppercase">
					{radio.activeStationMeta.frequencyKHz} kHz · {radio.activeStationMeta.callsign} · {radio.activeStationMeta.location}
				</span>
				<h3 class="font-editorial mt-1 text-2xl font-semibold leading-snug">
					{#if radio.currentKfoxTrack}
						{radio.currentKfoxTrack.title}
					{:else if radio.kfoxError}
						Great 78 Archive Unavailable
					{:else if radio.kfoxLoading}
						Loading 1920s Great 78 Archive...
					{:else}
						1920s Great 78 Archive Standby
					{/if}
				</h3>
				{#if radio.currentKfoxTrack}
					<p class="mt-0.5 font-mono text-xs text-[var(--cr-muted)]">
						{radio.currentKfoxTrack.creator} · Recorded {radio.currentKfoxTrack.year} · {radio.currentKfoxTrack.category.toUpperCase()}
					</p>
				{/if}
			</div>

			<div class="flex flex-wrap items-center gap-1.5">
				<button
					type="button"
					onclick={() => radio.prevKfoxTrack()}
					disabled={radio.kfoxPlaylist.length === 0}
					class="century-control century-tap inline-flex items-center gap-1.5 rounded-sm border border-[var(--cr-border)] bg-[var(--cr-panel)] px-2.5 py-1.5 font-mono text-[11px] font-semibold hover:border-[var(--cr-accent)] disabled:cursor-not-allowed disabled:opacity-50"
				>
					<svg aria-hidden="true" viewBox="0 0 12 12" class="h-3 w-3 fill-current">
						<path d="M2 2h1.5v8H2V2zm2.5 4L10 2.5v7L4.5 6z" />
					</svg>
					<span>Prev Disc</span>
				</button>
				<button
					type="button"
					onclick={() => radio.togglePause()}
					disabled={radio.power !== 'ON' || !radio.currentKfoxTrack}
					aria-pressed={radio.isPaused}
					class="century-control century-tap inline-flex items-center gap-1.5 rounded-sm border border-[var(--cr-border)] bg-[var(--cr-panel)] px-2.5 py-1.5 font-mono text-[11px] font-semibold hover:border-[var(--cr-accent)] disabled:cursor-not-allowed disabled:opacity-50"
				>
					{#if radio.isPaused}
						<svg aria-hidden="true" viewBox="0 0 12 12" class="h-3 w-3 fill-current">
							<path d="M3 2l7 4-7 4V2z" />
						</svg>
						<span>Resume</span>
					{:else}
						<svg aria-hidden="true" viewBox="0 0 12 12" class="h-3 w-3 fill-current">
							<path d="M2.5 2h2.5v8H2.5V2zm4.5 0h2.5v8H7V2z" />
						</svg>
						<span>Pause</span>
					{/if}
				</button>
				<button
					type="button"
					onclick={() => radio.nextKfoxTrack()}
					disabled={radio.kfoxPlaylist.length === 0}
					class="century-control century-tap inline-flex items-center gap-1.5 rounded-sm border border-[var(--cr-border)] bg-[var(--cr-panel)] px-2.5 py-1.5 font-mono text-[11px] font-semibold hover:border-[var(--cr-accent)] disabled:cursor-not-allowed disabled:opacity-50"
				>
					<span>Next Disc</span>
					<svg aria-hidden="true" viewBox="0 0 12 12" class="h-3 w-3 fill-current">
						<path d="M8.5 2H10v8H8.5V2zM2 2.5L7.5 6 2 9.5v-7z" />
					</svg>
				</button>
				<button
					type="button"
					onclick={() => radio.syncToLive()}
					aria-pressed={radio.liveMode}
					class="century-control century-tap inline-flex items-center gap-1.5 rounded-sm border px-2.5 py-1.5 font-mono text-[11px] font-semibold {radio.liveMode
						? 'border-[var(--cr-accent)] bg-[var(--cr-accent)] text-[var(--cr-accent-ink)]'
						: 'border-[var(--cr-border)] bg-[var(--cr-panel)] text-[var(--cr-text)] hover:border-[var(--cr-accent)]'}"
				>
					<span aria-hidden="true" class="h-1.5 w-1.5 rounded-full bg-current"></span>
					<span>Live Sync</span>
				</button>
			</div>
		</div>

		{#if radio.kfoxError}
			<div
				role="alert"
				class="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-sm border border-[var(--cr-accent)]/60 bg-[var(--cr-panel)] px-3.5 py-3"
			>
				<div class="min-w-0 flex-1">
					<p class="font-mono text-[11px] font-semibold tracking-wider text-[var(--cr-accent)] uppercase">
						Archive Playlist Unavailable
					</p>
					<p class="mt-0.5 text-xs text-[var(--cr-muted)]">
						{radio.kfoxError}
					</p>
				</div>
				<button
					type="button"
					onclick={() => void radio.retryKfoxStream()}
					disabled={radio.kfoxLoading}
					class="century-control century-tap inline-flex items-center gap-1.5 rounded-sm border border-[var(--cr-accent)] bg-[var(--cr-accent)] px-3 py-1.5 font-mono text-[11px] font-semibold tracking-wide text-[var(--cr-accent-ink)] uppercase disabled:cursor-not-allowed disabled:opacity-50"
				>
					<span>{radio.kfoxLoading ? 'Retrying…' : 'Retry Archive'}</span>
				</button>
			</div>
		{:else if radio.kfoxStreamError || radio.audioState === 'stream_error'}
			<div
				role="alert"
				class="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-sm border border-[var(--cr-accent)]/60 bg-[var(--cr-panel)] px-3.5 py-3"
			>
				<div class="min-w-0 flex-1">
					<p class="font-mono text-[11px] font-semibold tracking-wider text-[var(--cr-accent)] uppercase">
						78rpm Stream Interrupted
					</p>
					<p class="mt-0.5 text-xs text-[var(--cr-muted)]">
						{radio.kfoxStreamError ?? 'Great 78 Archive audio stream is temporarily unavailable.'}
					</p>
				</div>
				<button
					type="button"
					onclick={() => void radio.retryKfoxStream()}
					class="century-control century-tap inline-flex items-center gap-1.5 rounded-sm border border-[var(--cr-accent)] bg-[var(--cr-accent)] px-3 py-1.5 font-mono text-[11px] font-semibold tracking-wide text-[var(--cr-accent-ink)] uppercase"
				>
					<span>Retry Archive</span>
				</button>
			</div>
		{/if}

		<div class="mt-3">
			<div class="mb-1 flex items-center justify-between font-mono text-[11px] text-[var(--cr-muted)]">
				<span>
					{#if radio.isPaused}
						PAUSED
					{:else if radio.kfoxError && !radio.currentKfoxTrack}
						ARCHIVE UNAVAILABLE
					{:else if radio.kfoxLoading && !radio.currentKfoxTrack}
						LOADING ARCHIVE…
					{:else}
						{formatAudioStatusLabel(radio.power, radio.audioState, radio.isSignalLocked, 'music_78')}
					{/if}
				</span>
				<span>{kfoxElapsedLabel} / {kfoxDurationLabel}</span>
			</div>
			{#if radio.audioState === 'buffering' || (radio.kfoxLoading && !radio.currentKfoxTrack)}
				<progress
					class="century-progress"
					aria-label="78rpm record buffering"
					max={Math.max(1, kfoxDuration)}
				></progress>
			{:else}
				<input
					type="range"
					min="0"
					max={kfoxSliderMax}
					step="1"
					value={kfoxElapsedSec}
					disabled={radio.power !== 'ON' || !radio.currentKfoxTrack || radio.audioState === 'stream_error'}
					aria-label="Seek 78rpm record position"
					aria-valuetext={`${kfoxElapsedLabel} of ${kfoxDurationLabel}`}
					class="century-slider century-scrubber"
					style="--attr-min: 0; --attr-max: {kfoxSliderMax}; --control-value: {kfoxElapsedSec};"
					oninput={(e) => radio.seekTo(Number((e.currentTarget as HTMLInputElement).value))}
				/>
			{/if}
		</div>

		{#if radio.currentKfoxTrack}
			<div class="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
				<div class="flex flex-wrap gap-1.5">
					{#each radio.currentKfoxTrack.moodTags as tag}
						<span class="rounded-sm border border-[var(--cr-border)] bg-[var(--cr-panel)] px-2 py-0.5 font-mono text-[10px] uppercase">
							{tag}
						</span>
					{/each}
				</div>
				<a
					href={radio.currentKfoxTrack.archiveUrl}
					target="_blank"
					rel="noreferrer"
					class="century-tap inline-flex items-center gap-1 font-mono text-[11px] font-medium underline decoration-[var(--cr-border-strong)] underline-offset-2 hover:text-[var(--cr-accent)]"
				>
					<span>Inspect Great 78 Item</span>
					<svg aria-hidden="true" viewBox="0 0 12 12" class="h-3 w-3 fill-none stroke-current" stroke-width="1.5">
						<path d="M3.5 8.5L8.5 3.5M4.5 3.5h4v4" stroke-linecap="round" stroke-linejoin="round" />
					</svg>
				</a>
			</div>
		{/if}

		{#if radio.upcomingKfoxTracks.length > 0}
			<div class="mt-4 border-t border-[var(--cr-border)] pt-3">
				<div class="mb-1.5 font-mono text-[10px] font-semibold tracking-wider text-[var(--cr-muted)] uppercase">
					Up Next on Turntable
				</div>
				<ul class="space-y-1.5 text-xs">
					{#each radio.upcomingKfoxTracks as up}
						<li class="flex items-center justify-between gap-2 font-mono text-[11px]">
							<span class="truncate">{up.title} · <span class="text-[var(--cr-muted)]">{up.creator}</span></span>
							<span class="shrink-0 text-[var(--cr-muted)]">{up.year}</span>
						</li>
					{/each}
				</ul>
			</div>
		{/if}

	{:else}
		<!-- WCRN-AM / 2LO / WGN-MIDWEST Broadcast Console -->
		<div class="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--cr-border)] pb-3.5">
			<div class="min-w-0 flex-1">
				<div class="flex flex-wrap items-center gap-2 font-mono text-[11px]">
					<span class="font-semibold tracking-wider text-[var(--cr-accent)] uppercase">
						{radio.broadcastDay.stationCallsign} · {radio.broadcastDay.targetFrequencyKHz} kHz · {radio.broadcastDay.stationLocation}
					</span>
					<span class="rounded-sm border border-[var(--cr-border)] bg-[var(--cr-panel)] px-1.5 py-0.5 text-[10px] font-semibold uppercase">
						{radio.currentSegment.type.replace(/_/g, ' ')}
					</span>
					{#if !showVoiceRecoveryBanner}
						<span class="rounded-sm border border-[var(--cr-border)] bg-[var(--cr-panel)] px-1.5 py-0.5 text-[10px] text-[var(--cr-muted)] uppercase">
							{formatAudioStatusLabel(radio.power, radio.audioState, radio.isSignalLocked)}
						</span>
					{/if}
				</div>
				<h3 class="font-editorial mt-1.5 text-2xl font-semibold leading-snug tracking-tight">
					{radio.currentSegment.title}
				</h3>
				{#if radio.currentSegment.showName || radio.currentSegment.speakerRole}
					<p class="mt-1 font-mono text-[11px] text-[var(--cr-muted)]">
						{#if radio.currentSegment.showName}
							<span>{radio.currentSegment.showName}</span>
						{/if}
						{#if radio.currentSegment.showName && radio.currentSegment.speakerRole}
							<span> · </span>
						{/if}
						{#if radio.currentSegment.speakerRole}
							<span>{radio.currentSegment.speakerRole}</span>
						{/if}
					</p>
				{/if}
			</div>

			<div class="flex flex-wrap items-center gap-1.5">
				<button
					type="button"
					onclick={() => radio.prevSegment()}
					aria-label="Previous broadcast segment"
					class="century-control century-tap inline-flex items-center gap-1.5 rounded-sm border border-[var(--cr-border)] bg-[var(--cr-panel)] px-2.5 py-1.5 font-mono text-[11px] font-semibold hover:border-[var(--cr-accent)]"
				>
					<svg aria-hidden="true" viewBox="0 0 12 12" class="h-3 w-3 fill-current">
						<path d="M2 2h1.5v8H2V2zm2.5 4L10 2.5v7L4.5 6z" />
					</svg>
					<span>Prev</span>
				</button>
				<button
					type="button"
					onclick={() => radio.togglePause()}
					disabled={radio.power !== 'ON'}
					aria-pressed={radio.isPaused}
					class="century-control century-tap inline-flex items-center gap-1.5 rounded-sm border border-[var(--cr-border)] bg-[var(--cr-panel)] px-2.5 py-1.5 font-mono text-[11px] font-semibold hover:border-[var(--cr-accent)] disabled:cursor-not-allowed disabled:opacity-50"
				>
					{#if radio.isPaused}
						<svg aria-hidden="true" viewBox="0 0 12 12" class="h-3 w-3 fill-current">
							<path d="M3 2l7 4-7 4V2z" />
						</svg>
						<span>Resume</span>
					{:else}
						<svg aria-hidden="true" viewBox="0 0 12 12" class="h-3 w-3 fill-current">
							<path d="M2.5 2h2.5v8H2.5V2zm4.5 0h2.5v8H7V2z" />
						</svg>
						<span>Pause</span>
					{/if}
				</button>
				<button
					type="button"
					onclick={() => radio.nextSegment()}
					aria-label="Next broadcast segment"
					class="century-control century-tap inline-flex items-center gap-1.5 rounded-sm border border-[var(--cr-border)] bg-[var(--cr-panel)] px-2.5 py-1.5 font-mono text-[11px] font-semibold hover:border-[var(--cr-accent)]"
				>
					<span>Next</span>
					<svg aria-hidden="true" viewBox="0 0 12 12" class="h-3 w-3 fill-current">
						<path d="M8.5 2H10v8H8.5V2zM2 2.5L7.5 6 2 9.5v-7z" />
					</svg>
				</button>
				<button
					type="button"
					onclick={() => radio.syncToLive()}
					aria-pressed={radio.liveMode}
					class="century-control century-tap inline-flex items-center gap-1.5 rounded-sm border px-2.5 py-1.5 font-mono text-[11px] font-semibold {radio.liveMode
						? 'border-[var(--cr-accent)] bg-[var(--cr-accent)] text-[var(--cr-accent-ink)]'
						: 'border-[var(--cr-border)] bg-[var(--cr-panel)] text-[var(--cr-text)] hover:border-[var(--cr-accent)]'}"
				>
					<span aria-hidden="true" class="h-1.5 w-1.5 rounded-full bg-current"></span>
					<span>Live Sync</span>
				</button>
			</div>
		</div>

		{#if !isBroadcastLocked && !radio.isSignalLocked}
			<div class="mt-3 rounded-sm border border-[var(--cr-accent)]/40 bg-[var(--cr-panel)] px-3 py-2 font-mono text-xs text-[var(--cr-muted)]">
				Inter-carrier static at {Math.round(radio.frequencyKHz)} kHz. Tune to 710 kHz (WCRN-AM), 830 kHz (2LO London), or 870 kHz (WGN-MIDWEST) for clear broadcast reception.
			</div>
		{/if}

		{#if variant === 'lab'}
			<div class="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Broadcast Segments">
				{#each radio.broadcastDay.segments as seg, idx}
					{@const isCurrent = idx === radio.currentSegmentIndex}
					<button
						type="button"
						onclick={() => radio.selectSegment(idx)}
						class="century-control century-tap rounded-sm border px-2 py-1 font-mono text-[11px] font-semibold {isCurrent
							? 'border-[var(--cr-accent)] bg-[var(--cr-accent)] text-[var(--cr-accent-ink)]'
							: 'border-[var(--cr-border)] bg-[var(--cr-panel)] text-[var(--cr-muted)] hover:border-[var(--cr-accent)] hover:text-[var(--cr-text)]'}"
					>
						{String(seg.order).padStart(2, '0')} · {seg.type.replace(/_/g, ' ')}
					</button>
				{/each}
			</div>
		{/if}

		{#if showVoiceRecoveryBanner}
			<div
				role="alert"
				data-purpose="voice-recovery-banner"
				class="mt-3.5 flex flex-col justify-between gap-3 rounded-r-sm border border-[var(--cr-border)] border-l-4 border-l-[var(--cr-accent)] bg-[color-mix(in_srgb,var(--cr-accent)_8%,var(--cr-panel))] px-4 py-3 sm:flex-row sm:items-center"
			>
				<div class="min-w-0">
					<div class="flex items-center gap-1.5 font-mono text-[11px] font-bold tracking-wider text-[var(--cr-accent)] uppercase">
						<svg aria-hidden="true" viewBox="0 0 24 24" class="h-3.5 w-3.5 shrink-0 fill-none stroke-current" stroke-width="2.2">
							<path d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" stroke-linecap="round" stroke-linejoin="round" />
						</svg>
						<span>Studio Voice Unavailable</span>
					</div>
					<p class="font-editorial mt-0.5 text-[13.5px] leading-snug text-[var(--cr-text)]">
						{#if !supportsBrowserSpeech}
							Live narration could not connect. Retry studio audio or read the transcript below. Browser voice is unavailable in this browser.
						{:else if radio.voiceNarration}
							Studio narration could not connect. Reading this broadcast aloud with your browser voice.
						{:else}
							Live narration could not connect. Retry studio audio or switch to browser voice.
						{/if}
					</p>
				</div>
				<div class="flex shrink-0 flex-wrap items-center gap-2">
					<button
						type="button"
						onclick={() => radio.retryCurrentVoice()}
						class="century-control century-tap rounded-sm border border-[var(--cr-accent)] bg-[var(--cr-accent)] px-3 py-1.5 font-mono text-[11px] font-semibold text-[var(--cr-accent-ink)]"
					>
						Retry Voice
					</button>
					{#if supportsBrowserSpeech}
						<button
							type="button"
							onclick={() => radio.toggleVoiceNarration()}
							aria-pressed={radio.voiceNarration}
							class="century-control century-tap rounded-sm border px-3 py-1.5 font-mono text-[11px] font-semibold {radio.voiceNarration
								? 'border-[var(--cr-accent)] bg-[var(--cr-panel)] text-[var(--cr-text)] hover:bg-[var(--cr-dial-face)]'
								: 'border-[var(--cr-accent)]/50 bg-[var(--cr-dial-face)] text-[var(--cr-accent)] hover:border-[var(--cr-accent)] hover:bg-[var(--cr-panel)]'}"
						>
							{radio.voiceNarration ? 'Stop Browser Voice' : 'Use Browser Voice'}
						</button>
					{:else}
						<button
							type="button"
							disabled
							aria-disabled="true"
							title="Browser speech synthesis is not supported in this browser"
							class="century-control rounded-sm border border-[var(--cr-border)] bg-[var(--cr-panel)] px-3 py-1.5 font-mono text-[11px] font-medium text-[var(--cr-muted)] opacity-60 cursor-not-allowed"
						>
							Use Browser Voice
						</button>
					{/if}
				</div>
			</div>
		{/if}

		<div class="mt-3.5">
			<div class="mb-1 flex items-center justify-between font-mono text-[11px] text-[var(--cr-muted)]">
				<span>
					Segment {String(radio.currentSegment.order).padStart(2, '0')} of {radio.broadcastDay.segments.length}{radio.isPaused ? ' · PAUSED' : ''}
				</span>
				<span>{activeElapsedLabel} / {activeDurationLabel}</span>
			</div>
			{#if radio.audioState === 'buffering'}
				<progress
					class="century-progress"
					aria-label="Broadcast segment buffering"
					max={Math.max(1, activeDuration)}
				></progress>
			{:else}
				<input
					type="range"
					min="0"
					max={activeSliderMax}
					step="1"
					value={activeElapsedSec}
					disabled={radio.power !== 'ON'}
					aria-label="Seek broadcast segment position"
					aria-valuetext={`${activeElapsedLabel} of ${activeDurationLabel}`}
					class="century-slider century-scrubber"
					style="--attr-min: 0; --attr-max: {activeSliderMax}; --control-value: {activeElapsedSec};"
					oninput={(e) => radio.seekTo(Number((e.currentTarget as HTMLInputElement).value))}
				/>
			{/if}
		</div>

		<div class="font-editorial mt-4 max-w-[65ch] space-y-3.5 text-[1.03rem] leading-[1.72] text-[var(--cr-text)]">
			{#each radio.currentSegment.scriptText.split(/\n\s*\n/) as para}
				<p>{para}</p>
			{/each}
		</div>

		{#if radio.currentSegment.sources.length > 0}
			<ul class="mt-5 flex flex-wrap gap-x-4 gap-y-2 border-t border-[var(--cr-border)] pt-3 font-mono text-[11px] text-[var(--cr-muted)]">
				{#each radio.currentSegment.sources as src}
					<li>
						{#if src.url}
							<a
								href={src.url}
								target="_blank"
								rel="noreferrer"
								class="century-tap inline-flex items-center gap-1 underline decoration-[var(--cr-border-strong)] underline-offset-2 hover:text-[var(--cr-accent)]"
							>
								<span>Source: {src.title}</span>
								<svg aria-hidden="true" viewBox="0 0 12 12" class="h-3 w-3 fill-none stroke-current" stroke-width="1.5">
									<path d="M3.5 8.5L8.5 3.5M4.5 3.5h4v4" stroke-linecap="round" stroke-linejoin="round" />
								</svg>
							</a>
						{:else}
							<span>Source: {src.title}</span>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
	{/if}
</div>
