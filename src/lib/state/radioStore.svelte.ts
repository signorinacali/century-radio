import { CenturyAudioGraph, type StreamErrorReason } from '$lib/audio/dspGraph';
import { computeCenturyDate, createSampleBroadcastDay } from '$lib/data/sampleBroadcast';
import {
	computeSignalLock,
	DEFAULT_STATIONS,
	DialPhysicsController,
	SIGNAL_LOCK_THRESHOLD,
	type SignalLockResult
} from '$lib/physics/dialPhysics';
import type {
	ArchiveTrack,
	BroadcastDay,
	BroadcastSegment,
	StationId,
	StationPreset
} from '$lib/types/broadcast';
import { liveAnnouncer } from '$lib/state/liveAnnouncer.svelte';

export type PowerState = 'OFF' | 'WARMING_UP' | 'ON';
export type AudioPlaybackState =
	| 'idle'
	| 'buffering'
	| 'playing_voice'
	| 'playing_intro'
	| 'playing_78rpm'
	| 'fallback'
	| 'stream_error';

export interface KfoxStreamTrack extends ArchiveTrack {
	scheduledOffsetSec: number;
	audioUrl: string;
	archiveUrl: string;
}

export interface ActiveStationMeta {
	callsign: string;
	location: string;
	frequencyKHz: number;
	mode: StationPreset['programMode'] | 'static';
	locked: boolean;
}

class RadioStore {
	power = $state<PowerState>('OFF');
	warmupProgress = $state(0);
	frequencyKHz = $state(710);
	volume = $state(0.8);
	isMuted = $state(false);
	isPaused = $state(false);
	dayOffset = $state(0);
	yearOffset = $state(100);
	isLoadingBroadcast = $state(false);
	ttsStatus = $state<'idle' | 'streaming' | 'fallback'>('idle');
	audioState = $state<AudioPlaybackState>('idle');
	voiceNarration = $state(false);
	liveMode = $state(true);

	activeBroadcastStation = $state<StationId>('wcrn');
	private stationBroadcasts: Record<StationId, BroadcastDay> = $state({
		wcrn: createSampleBroadcastDay(computeCenturyDate(0, 100), 'wcrn'),
		wgn: createSampleBroadcastDay(computeCenturyDate(0, 100), 'wgn'),
		'2lo': createSampleBroadcastDay(computeCenturyDate(0, 100), '2lo')
	});
	private stationSegmentIndices: Record<StationId, number> = $state({
		wcrn: 0,
		wgn: 0,
		'2lo': 0
	});

	segmentElapsedSec = $state(0);
	activeTrackDurationSec = $state(0);

	// KFOX-78 Continuous Jukebox State
	kfoxPlaylist = $state<KfoxStreamTrack[]>([]);
	kfoxIndex = $state(0);
	kfoxElapsedSec = $state(0);
	kfoxLoading = $state(false);
	kfoxError = $state<string | null>(null);
	kfoxStreamError = $state<string | null>(null);

	private static readonly MAX_KFOX_CONSECUTIVE_ERRORS = 3;
	private kfoxConsecutiveErrors = 0;

	// WCC-MARCONI Live Decoded CW Tape
	morseTape = $state('');

	// NAA-TIME Live Naval Observatory Chronometer
	chronometerUtc = $state('');
	chronometerEst = $state('');
	naaPulseActive = $state(false);

	stations: StationPreset[] = DEFAULT_STATIONS;
	signalLock = $state<SignalLockResult>(computeSignalLock(710, DEFAULT_STATIONS));

	readonly audio = new CenturyAudioGraph();
	readonly dial = new DialPhysicsController(710, DEFAULT_STATIONS);

	private rafId: number | null = null;
	private chronometerTimer: number | null = null;
	private lastFrameMs = 0;
	private warmupTimer: number | null = null;
	private lastTriggeredKey: string | null = null;
	private activeSpeechKey: string | null = null;
	private activeUtterance: SpeechSynthesisUtterance | null = null;
	private lastClickBucket = Math.round(710 / 15);
	private loadedDates: Record<StationId, string | null> = { wcrn: null, wgn: null, '2lo': null };
	private loadedKfoxKey: string | null = null;
	private broadcastFetchControllers: Record<StationId, AbortController | null> = {
		wcrn: null,
		wgn: null,
		'2lo': null
	};
	private broadcastFetchSeq: Record<StationId, number> = { wcrn: 0, wgn: 0, '2lo': 0 };
	private kfoxFetchController: AbortController | null = null;
	private kfoxFetchSeq = 0;
	private segmentFallbackElapsedSec = 0;
	private kfoxFallbackElapsedSec = 0;
	private lastChronometerEpochSec = -1;

	constructor() {
		this.audio.setMorseCallback((ch) => {
			this.morseTape = (this.morseTape + ch).slice(-140);
		});
		if (this.signalLock.nearestStation?.programMode === 'time_signal') {
			this.updateChronometer();
		}
		if (typeof window !== 'undefined') {
			this.chronometerTimer = window.setInterval(() => {
				if (this.power === 'OFF' && this.signalLock.nearestStation?.programMode === 'time_signal') {
					this.updateChronometer();
				}
			}, 1000);
		}
	}

	private setSegmentElapsed(sec: number): void {
		this.segmentFallbackElapsedSec = sec;
		this.segmentElapsedSec = sec;
	}

	private setKfoxElapsed(sec: number): void {
		this.kfoxFallbackElapsedSec = sec;
		this.kfoxElapsedSec = sec;
	}

	private setAudioState(next: AudioPlaybackState, announce = true): void {
		const prev = this.audioState;
		this.audioState = next;
		if (next === 'buffering' && prev !== 'buffering' && announce && !this.dial.isDragging) {
			const isMusic78 = this.signalLock.nearestStation?.programMode === 'music_78';
			liveAnnouncer.announce(
				isMusic78 ? 'Buffering 78 RPM archive audio.' : 'Buffering broadcast audio.'
			);
		}
	}

	private formatTuningAnnouncement(): string {
		const freq = Math.round(this.frequencyKHz);
		if (this.isSignalLocked) {
			return `Tuned to ${this.activeStationMeta.callsign} at ${freq} kilohertz, ${this.broadcastDay.id}`;
		}
		return `Static at ${freq} kilohertz`;
	}

	private announceTuning(mode: 'debounced' | 'immediate'): void {
		const text = this.formatTuningAnnouncement();
		if (mode === 'immediate') {
			liveAnnouncer.announce(text);
		} else {
			liveAnnouncer.announceDebounced(text);
		}
	}

	get broadcastDay(): BroadcastDay {
		return this.stationBroadcasts[this.activeBroadcastStation];
	}

	get currentSegmentIndex(): number {
		return this.stationSegmentIndices[this.activeBroadcastStation];
	}

	get currentSegment(): BroadcastSegment {
		const list = this.broadcastDay.segments;
		return list[this.currentSegmentIndex] ?? list[0];
	}

	get currentKfoxTrack(): KfoxStreamTrack | null {
		return this.kfoxPlaylist[this.kfoxIndex] ?? null;
	}

	get upcomingKfoxTracks(): KfoxStreamTrack[] {
		if (this.kfoxPlaylist.length <= 1) return [];
		const out: KfoxStreamTrack[] = [];
		for (let i = 1; i <= Math.min(4, this.kfoxPlaylist.length - 1); i++) {
			out.push(this.kfoxPlaylist[(this.kfoxIndex + i) % this.kfoxPlaylist.length]);
		}
		return out;
	}

	get targetCenturyDate(): string {
		return computeCenturyDate(this.dayOffset, this.yearOffset);
	}

	get isSignalLocked(): boolean {
		return (
			this.signalLock.nearestStation !== null &&
			this.signalLock.signalStrength >= SIGNAL_LOCK_THRESHOLD
		);
	}

	get activeStationMeta(): ActiveStationMeta {
		if (this.isSignalLocked && this.signalLock.nearestStation) {
			const station = this.signalLock.nearestStation;
			return {
				callsign: station.callsign,
				location: station.location,
				frequencyKHz: station.frequencyKHz,
				mode: station.programMode,
				locked: true
			};
		}
		return {
			callsign: 'INTER-CARRIER',
			location: 'AM Band Static',
			frequencyKHz: Math.round(this.frequencyKHz),
			mode: 'static',
			locked: false
		};
	}

	private getStationIdFromLock(lock: SignalLockResult): StationId {
		if (lock.nearestStation?.id === 'wgn-midwest') return 'wgn';
		if (lock.nearestStation?.id === 'bbc-2lo') return '2lo';
		return 'wcrn';
	}

	private computeLivePosition(day: BroadcastDay): { index: number; offsetSec: number } {
		if (!day.segments.length || day.totalDurationSec <= 0) {
			return { index: 0, offsetSec: 0 };
		}
		const now = new Date();
		const secSinceMidnight = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
		const cyclePos = secSinceMidnight % day.totalDurationSec;

		for (let i = 0; i < day.segments.length; i++) {
			const seg = day.segments[i];
			if (cyclePos < seg.scheduledOffsetSec + seg.durationSec) {
				return {
					index: i,
					offsetSec: Math.max(0, cyclePos - seg.scheduledOffsetSec)
				};
			}
		}
		return { index: 0, offsetSec: 0 };
	}

	async loadBroadcastForDate(
		targetDate: string,
		stationId: StationId = this.activeBroadcastStation,
		options?: { announce?: boolean }
	): Promise<void> {
		this.broadcastFetchControllers[stationId]?.abort();
		const controller = new AbortController();
		this.broadcastFetchControllers[stationId] = controller;
		const seq = ++this.broadcastFetchSeq[stationId];

		this.isLoadingBroadcast = true;
		if (options?.announce !== false) {
			liveAnnouncer.announce(`Loading broadcast wire for ${targetDate}.`);
		}
		try {
			const res = await fetch(
				`/api/broadcast?date=${encodeURIComponent(targetDate)}&station=${encodeURIComponent(stationId)}`,
				{ signal: controller.signal }
			);
			if (res.ok) {
				const day = (await res.json()) as BroadcastDay;
				if (seq !== this.broadcastFetchSeq[stationId]) return;
				if (day?.segments?.length > 0) {
					this.stationBroadcasts[stationId] = day;
					this.loadedDates[stationId] = targetDate;

					if (stationId === this.activeBroadcastStation) {
						this.audio.setMorseText(day.morseDispatch);
						if (this.liveMode) {
							const pos = this.computeLivePosition(day);
							this.stationSegmentIndices[stationId] = pos.index;
							this.setSegmentElapsed(pos.offsetSec);
						} else {
							this.stationSegmentIndices[stationId] = 0;
							this.setSegmentElapsed(0);
						}
						this.lastTriggeredKey = null;
					}
				}
			}
		} catch {
			// Keep fallback broadcastDay if offline or aborted
		} finally {
			if (seq === this.broadcastFetchSeq[stationId]) {
				this.broadcastFetchControllers[stationId] = null;
				this.isLoadingBroadcast = false;
				if (this.power === 'ON' && stationId === this.activeBroadcastStation) {
					void this.triggerCurrentModeAudio(this.liveMode ? this.segmentElapsedSec : 0);
				}
			}
		}
	}

	async loadKfoxStream(
		targetDate: string,
		force = false,
		options?: { announce?: boolean }
	): Promise<void> {
		const year = Number(targetDate.slice(0, 4)) || 1926;
		const key = `${year}:${targetDate}`;
		if (!force && this.loadedKfoxKey === key && this.kfoxPlaylist.length > 0) return;

		this.kfoxFetchController?.abort();
		const controller = new AbortController();
		this.kfoxFetchController = controller;
		const seq = ++this.kfoxFetchSeq;

		this.kfoxLoading = true;
		this.kfoxError = null;
		if (options?.announce !== false) {
			liveAnnouncer.announce('Loading KFOX-78 archive playlist.');
		}
		try {
			const res = await fetch(
				`/api/music-stream?year=${encodeURIComponent(String(year))}&date=${encodeURIComponent(targetDate)}`,
				{ signal: controller.signal }
			);
			if (seq !== this.kfoxFetchSeq) return;
			if (res.ok) {
				const data = (await res.json()) as { tracks?: KfoxStreamTrack[]; totalDurationSec?: number };
				if (seq !== this.kfoxFetchSeq) return;
				if (data.tracks?.length) {
					this.kfoxPlaylist = data.tracks;
					this.loadedKfoxKey = key;
					this.kfoxError = null;
					this.kfoxStreamError = null;
					this.kfoxConsecutiveErrors = 0;

					if (this.liveMode && data.totalDurationSec && data.totalDurationSec > 0) {
						const now = new Date();
						const secSinceMidnight = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
						const cyclePos = secSinceMidnight % data.totalDurationSec;
						const foundIdx = data.tracks.findIndex(
							(t) => cyclePos < t.scheduledOffsetSec + t.durationSec
						);
						this.kfoxIndex = foundIdx >= 0 ? foundIdx : 0;
						const tr = data.tracks[this.kfoxIndex];
						this.setKfoxElapsed(Math.max(0, cyclePos - tr.scheduledOffsetSec));
					} else {
						this.kfoxIndex = 0;
						this.setKfoxElapsed(0);
					}
				} else {
					this.kfoxError = 'No 1920s Great 78 recordings were returned for this date.';
				}
			} else {
				this.kfoxError = `Great 78 Archive playlist unavailable (HTTP ${res.status}).`;
			}
		} catch (err) {
			const isAbort =
				controller.signal.aborted ||
				(err instanceof DOMException && err.name === 'AbortError') ||
				(err instanceof Error && err.name === 'AbortError');
			if (!isAbort && seq === this.kfoxFetchSeq) {
				this.kfoxError =
					'Unable to reach the Great 78 Archive catalog. Check your connection and try again.';
			}
		} finally {
			if (seq === this.kfoxFetchSeq) {
				this.kfoxFetchController = null;
				this.kfoxLoading = false;
				if (
					this.power === 'ON' &&
					this.isSignalLocked &&
					this.signalLock.nearestStation?.programMode === 'music_78' &&
					this.kfoxPlaylist.length > 0 &&
					!this.kfoxError
				) {
					void this.triggerKfoxTrack(this.liveMode ? this.kfoxElapsedSec : 0);
				}
			}
		}
	}

	async retryKfoxStream(): Promise<void> {
		this.kfoxConsecutiveErrors = 0;
		this.kfoxError = null;
		this.kfoxStreamError = null;
		this.lastTriggeredKey = null;

		if (this.kfoxPlaylist.length === 0) {
			this.loadedKfoxKey = null;
			await this.loadKfoxStream(this.targetCenturyDate, true);
			return;
		}

		if (this.power === 'ON' && this.signalLock.nearestStation?.programMode === 'music_78') {
			await this.triggerKfoxTrack(0);
		}
	}

	async togglePower(): Promise<void> {
		if (this.power === 'OFF') {
			this.power = 'WARMING_UP';
			this.warmupProgress = 0;
			this.isPaused = false;
			liveAnnouncer.announce('Receiver powering on. Tubes warming up.');
			await this.audio.setPower(true, this.isMuted ? 0 : this.volume);
			this.audio.updateTuning(this.signalLock);
			this.startLoop();

			const targetDate = this.targetCenturyDate;
			if (this.loadedDates[this.activeBroadcastStation] !== targetDate) {
				void this.loadBroadcastForDate(targetDate, this.activeBroadcastStation, { announce: false });
			} else if (this.liveMode) {
				const pos = this.computeLivePosition(this.broadcastDay);
				this.stationSegmentIndices[this.activeBroadcastStation] = pos.index;
				this.setSegmentElapsed(pos.offsetSec);
			}
			void this.loadKfoxStream(targetDate, false, { announce: false });

			const start = performance.now();
			const duration = 2400;
			const tickWarmup = () => {
				if (this.power !== 'WARMING_UP') return;
				const elapsed = performance.now() - start;
				this.warmupProgress = Math.min(1, elapsed / duration);
				if (this.warmupProgress >= 1) {
					this.power = 'ON';
					void this.triggerCurrentModeAudio(this.liveMode ? this.segmentElapsedSec : 0, {
						announceBuffering: false
					});
					liveAnnouncer.announce(`Receiver on air. ${this.formatTuningAnnouncement()}.`);
				} else {
					this.warmupTimer = window.setTimeout(tickWarmup, 40);
				}
			};
			tickWarmup();
		} else {
			if (this.warmupTimer !== null) {
				clearTimeout(this.warmupTimer);
				this.warmupTimer = null;
			}
			this.power = 'OFF';
			this.warmupProgress = 0;
			this.isPaused = false;
			this.ttsStatus = 'idle';
			this.audioState = 'idle';
			this.kfoxConsecutiveErrors = 0;
			this.kfoxStreamError = null;
			this.lastTriggeredKey = null;
			this.audio.stopCurrentAudio();
			this.stopSpeech();
			liveAnnouncer.announce('Receiver powered off. Standby.');
			await this.audio.setPower(false);
		}
	}

	setVolume(vol: number): void {
		this.volume = Math.max(0, Math.min(1, vol));
		if (this.volume > 0 && this.isMuted) {
			this.isMuted = false;
		}
		if (this.power !== 'OFF') {
			this.audio.setVolume(this.isMuted ? 0 : this.volume);
		}
	}

	toggleMute(): void {
		this.isMuted = !this.isMuted;
		if (this.power !== 'OFF') {
			this.audio.setVolume(this.isMuted ? 0 : this.volume);
		}
		liveAnnouncer.announce(
			this.isMuted ? 'Audio muted.' : `Audio unmuted, ${Math.round(this.volume * 100)} percent.`
		);
	}

	togglePause(): void {
		if (this.power !== 'ON') return;
		const mode = this.isSignalLocked ? this.signalLock.nearestStation?.programMode : null;
		if (mode !== 'broadcast' && mode !== 'music_78') return;

		if (!this.isPaused) {
			this.isPaused = true;
			this.liveMode = false;
			this.audio.pausePlayback();
			if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
				window.speechSynthesis.pause();
			}
			liveAnnouncer.announce('Playback paused.');
		} else {
			this.isPaused = false;
			void this.audio.resumePlayback();
			if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
				window.speechSynthesis.resume();
			}
			liveAnnouncer.announce('Playback resumed.');
		}
	}

	seekTo(targetSec: number): void {
		if (this.power !== 'ON') return;
		const mode = this.isSignalLocked ? this.signalLock.nearestStation?.programMode : null;
		if (mode !== 'broadcast' && mode !== 'music_78') return;

		this.liveMode = false;
		const maxDur =
			mode === 'music_78'
				? this.activeTrackDurationSec > 0
					? this.activeTrackDurationSec
					: (this.currentKfoxTrack?.durationSec ?? 0)
				: this.activeTrackDurationSec > 0
					? this.activeTrackDurationSec
					: this.currentSegment.durationSec;

		if (maxDur <= 0) return;
		const clamped = Math.max(0, Math.min(maxDur, targetSec));
		const sought = this.audio.seekPlayback(clamped);

		if (sought || this.audioState === 'fallback') {
			if (mode === 'music_78') {
				this.setKfoxElapsed(clamped);
			} else {
				this.setSegmentElapsed(clamped);
			}
		}
	}

	setFrequency(freqKHz: number, fromUserSlider = false): void {
		const next = this.dial.setFrequency(freqKHz, fromUserSlider);
		this.syncFrequency(next, 'debounced');
	}

	applyDialImpulse(deltaKHzPerSec: number): void {
		this.dial.applyImpulse(deltaKHzPerSec);
		this.startLoop();
	}

	setDragging(dragging: boolean): void {
		this.dial.setDragging(dragging);
		if (!dragging) {
			this.startLoop();
		}
	}

	tuneToStation(station: StationPreset): void {
		this.dial.setFrequency(station.frequencyKHz, true);
		this.syncFrequency(station.frequencyKHz, 'immediate');
		if (this.power !== 'OFF') {
			this.audio.playMechanicalDetentClick();
		}
	}

	shiftDay(delta: number): void {
		this.dayOffset += delta;
		this.reloadForCurrentOffsets();
	}

	setYearOffset(offset: number): void {
		if (this.yearOffset === offset) return;
		this.yearOffset = offset;
		this.reloadForCurrentOffsets();
	}

	setExactDate(isoDate: string): void {
		const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
		if (!match) return;
		const year = Number(match[1]);
		const month = Number(match[2]);
		const day = Number(match[3]);
		const target = new Date(year, month - 1, day);
		if (Number.isNaN(target.getTime())) return;

		const today = new Date();
		const targetYearOffset = today.getFullYear() - year;
		const shiftedToday = new Date(year, today.getMonth(), today.getDate());
		const diffDays = Math.round((target.getTime() - shiftedToday.getTime()) / 86400000);

		this.yearOffset = targetYearOffset;
		this.dayOffset = diffDays;
		this.reloadForCurrentOffsets();
	}

	private reloadForCurrentOffsets(): void {
		const targetDate = this.targetCenturyDate;
		this.isPaused = false;
		this.stationBroadcasts.wcrn = createSampleBroadcastDay(targetDate, 'wcrn');
		this.stationBroadcasts.wgn = createSampleBroadcastDay(targetDate, 'wgn');
		this.stationBroadcasts['2lo'] = createSampleBroadcastDay(targetDate, '2lo');
		this.stationSegmentIndices.wcrn = 0;
		this.stationSegmentIndices.wgn = 0;
		this.stationSegmentIndices['2lo'] = 0;
		this.loadedDates = { wcrn: null, wgn: null, '2lo': null };
		this.loadedKfoxKey = null;
		this.kfoxError = null;
		this.kfoxStreamError = null;
		this.kfoxConsecutiveErrors = 0;
		this.setSegmentElapsed(0);
		this.kfoxFallbackElapsedSec = 0;
		this.lastTriggeredKey = null;
		this.ttsStatus = 'idle';
		this.audioState = 'idle';
		this.morseTape = '';
		this.audio.stopCurrentAudio();
		this.stopSpeech();
		const isMusic78 =
			this.isSignalLocked && this.signalLock.nearestStation?.programMode === 'music_78';
		void this.loadBroadcastForDate(targetDate, this.activeBroadcastStation, {
			announce: !isMusic78
		});
		void this.loadKfoxStream(targetDate, false, { announce: isMusic78 });
	}

	syncToLive(): void {
		this.liveMode = true;
		const mode = this.isSignalLocked ? this.signalLock.nearestStation?.programMode : null;
		if (mode === 'music_78' && this.kfoxPlaylist.length > 0) {
			const total = this.kfoxPlaylist.reduce((sum, t) => sum + t.durationSec, 0);
			if (total > 0) {
				const now = new Date();
				const cyclePos = (now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds()) % total;
				const idx = this.kfoxPlaylist.findIndex((t) => cyclePos < t.scheduledOffsetSec + t.durationSec);
				this.kfoxIndex = idx >= 0 ? idx : 0;
				const tr = this.kfoxPlaylist[this.kfoxIndex];
				this.setKfoxElapsed(Math.max(0, cyclePos - tr.scheduledOffsetSec));
				this.kfoxConsecutiveErrors = 0;
				this.kfoxStreamError = null;
				this.lastTriggeredKey = null;
				if (this.power === 'ON') {
					void this.triggerKfoxTrack(this.kfoxElapsedSec);
				}
			}
			return;
		}

		const pos = this.computeLivePosition(this.broadcastDay);
		this.stationSegmentIndices[this.activeBroadcastStation] = pos.index;
		this.setSegmentElapsed(pos.offsetSec);
		this.lastTriggeredKey = null;
		if (this.power === 'ON') {
			void this.triggerCurrentModeAudio(pos.offsetSec);
		}
	}

	selectSegment(index: number): void {
		if (index < 0 || index >= this.broadcastDay.segments.length) return;
		this.liveMode = false;
		this.stationSegmentIndices[this.activeBroadcastStation] = index;
		this.setSegmentElapsed(0);
		this.lastTriggeredKey = null;
		if (this.power === 'ON') {
			void this.triggerCurrentModeAudio(0);
		}
	}

	nextSegment(): void {
		const nextIdx = (this.currentSegmentIndex + 1) % this.broadcastDay.segments.length;
		this.selectSegment(nextIdx);
	}

	prevSegment(): void {
		const len = this.broadcastDay.segments.length;
		const prevIdx = (this.currentSegmentIndex - 1 + len) % len;
		this.selectSegment(prevIdx);
	}

	selectKfoxTrack(index: number): void {
		if (index < 0 || index >= this.kfoxPlaylist.length) return;
		this.liveMode = false;
		this.kfoxIndex = index;
		this.setKfoxElapsed(0);
		this.kfoxConsecutiveErrors = 0;
		this.kfoxStreamError = null;
		this.lastTriggeredKey = null;
		if (this.power === 'ON') {
			void this.triggerKfoxTrack(0);
		}
	}

	nextKfoxTrack(): void {
		if (this.kfoxPlaylist.length === 0) return;
		this.liveMode = false;
		this.kfoxIndex = (this.kfoxIndex + 1) % this.kfoxPlaylist.length;
		this.setKfoxElapsed(0);
		this.kfoxConsecutiveErrors = 0;
		this.kfoxStreamError = null;
		this.lastTriggeredKey = null;
		if (this.power === 'ON') {
			void this.triggerKfoxTrack(0);
		}
	}

	prevKfoxTrack(): void {
		if (this.kfoxPlaylist.length === 0) return;
		this.liveMode = false;
		this.kfoxIndex = (this.kfoxIndex - 1 + this.kfoxPlaylist.length) % this.kfoxPlaylist.length;
		this.setKfoxElapsed(0);
		this.kfoxConsecutiveErrors = 0;
		this.kfoxStreamError = null;
		this.lastTriggeredKey = null;
		if (this.power === 'ON') {
			void this.triggerKfoxTrack(0);
		}
	}

	retryCurrentVoice(): void {
		if (this.power !== 'ON') return;
		if (this.signalLock.nearestStation?.programMode !== 'broadcast') return;
		this.isPaused = false;
		this.stopSpeech();
		this.lastTriggeredKey = null;
		void this.triggerCurrentModeAudio(this.segmentElapsedSec);
	}

	toggleVoiceNarration(): void {
		this.voiceNarration = !this.voiceNarration;
		if (!this.voiceNarration) {
			this.stopSpeech();
			return;
		}
		if (
			this.power === 'ON' &&
			this.signalLock.nearestStation?.programMode === 'broadcast' &&
			this.ttsStatus === 'fallback'
		) {
			this.isPaused = false;
			const seg = this.currentSegment;
			const key = `${this.activeBroadcastStation}:${this.broadcastDay.id}:${seg.id}`;
			this.lastTriggeredKey = key;
			this.maybeSpeakFallback(seg, key);
		}
	}

	private syncFrequency(nextFreq: number, announceMode: 'debounced' | 'immediate' = 'debounced'): void {
		const prevLockedStationId = this.isSignalLocked
			? (this.signalLock.nearestStation?.id ?? null)
			: null;
		this.frequencyKHz = nextFreq;
		this.signalLock = computeSignalLock(nextFreq, this.stations);
		this.audio.updateTuning(this.signalLock);

		const bucket = Math.round(nextFreq / 15);
		if (bucket !== this.lastClickBucket && this.power !== 'OFF') {
			this.lastClickBucket = bucket;
			this.audio.playMechanicalDetentClick();
		}

		if (!this.isSignalLocked) {
			this.isPaused = false;
			this.stopSpeech();
			if (this.audioState !== 'idle' || this.ttsStatus !== 'idle') {
				this.audio.stopCurrentAudio();
				this.audioState = 'idle';
				this.ttsStatus = 'idle';
				this.lastTriggeredKey = null;
			}
			this.announceTuning(announceMode);
			return;
		}

		const nextStation = this.signalLock.nearestStation;
		const nextLockedStationId = nextStation?.id ?? null;

		if (nextStation?.programMode === 'time_signal') {
			this.updateChronometer();
		}

		// Update active broadcast station when tuning between WCRN (710), 2LO (830), and WGN (870)
		if (nextStation?.programMode === 'broadcast') {
			const mapped = this.getStationIdFromLock(this.signalLock);
			if (mapped !== this.activeBroadcastStation) {
				this.activeBroadcastStation = mapped;
				this.setSegmentElapsed(0);
				this.lastTriggeredKey = null;
				this.stopSpeech();
				const targetDate = this.targetCenturyDate;
				if (this.loadedDates[mapped] !== targetDate) {
					void this.loadBroadcastForDate(targetDate, mapped, { announce: false });
				} else if (this.liveMode) {
					const pos = this.computeLivePosition(this.broadcastDay);
					this.stationSegmentIndices[mapped] = pos.index;
					this.setSegmentElapsed(pos.offsetSec);
				}
			}
		}

		if (nextLockedStationId !== prevLockedStationId && this.power === 'ON') {
			this.kfoxConsecutiveErrors = 0;
			this.kfoxStreamError = null;
			this.lastTriggeredKey = null;
			void this.triggerCurrentModeAudio(this.liveMode ? this.segmentElapsedSec : 0, {
				announceBuffering: false
			});
		}

		this.announceTuning(announceMode);
	}

	private startLoop(): void {
		if (this.rafId !== null || typeof requestAnimationFrame === 'undefined') return;
		this.lastFrameMs = performance.now();

		const frame = (now: number) => {
			const dtSec = Math.min(0.1, (now - this.lastFrameMs) / 1000);
			this.lastFrameMs = now;

			const dialMoved = this.dial.step(dtSec);
			if (dialMoved) {
				this.syncFrequency(this.dial.frequencyKHz);
			}

			if (this.power !== 'OFF') {
				if (this.signalLock.nearestStation?.programMode === 'time_signal') {
					this.updateChronometer();
				}
				if (this.power === 'ON') {
					this.advanceSchedule(dtSec);
				}
				this.rafId = requestAnimationFrame(frame);
			} else if (dialMoved || this.dial.isDragging || Math.abs(this.dial.velocityKHzPerSec) > 0) {
				this.rafId = requestAnimationFrame(frame);
			} else {
				this.rafId = null;
			}
		};

		this.rafId = requestAnimationFrame(frame);
	}

	private updateChronometer(): void {
		if (this.signalLock.nearestStation?.programMode !== 'time_signal') return;
		const nowMs = Date.now();
		const totalSec = Math.floor(nowMs / 1000);
		const ms = ((nowMs % 1000) + 1000) % 1000;
		const utcSec = ((totalSec % 60) + 60) % 60;
		const pulseActive = utcSec !== 29 && utcSec < 55 && ms < 160;
		if (pulseActive !== this.naaPulseActive) {
			this.naaPulseActive = pulseActive;
		}

		if (totalSec !== this.lastChronometerEpochSec) {
			this.lastChronometerEpochSec = totalSec;
			const utcSecOfDay = ((totalSec % 86400) + 86400) % 86400;
			const utcH = Math.floor(utcSecOfDay / 3600);
			const utcM = Math.floor((utcSecOfDay % 3600) / 60);
			const utcS = utcSecOfDay % 60;
			const estH = (utcH + 19) % 24;
			const mm = String(utcM).padStart(2, '0');
			const ss = String(utcS).padStart(2, '0');
			this.chronometerUtc = `${String(utcH).padStart(2, '0')}:${mm}:${ss}`;
			this.chronometerEst = `${String(estH).padStart(2, '0')}:${mm}:${ss}`;
		}
	}

	private advanceSchedule(dtSec: number): void {
		if (this.isPaused) return;
		const mode = this.isSignalLocked ? this.signalLock.nearestStation?.programMode : null;
		const progress = this.audio.getPlaybackProgress();

		if (mode === 'music_78') {
			if (progress) {
				const floored = Math.floor(progress.currentTime);
				if (floored !== this.kfoxElapsedSec) {
					this.kfoxElapsedSec = floored;
				}
				if (progress.duration > 0 && progress.duration !== this.activeTrackDurationSec) {
					this.activeTrackDurationSec = progress.duration;
				}
			} else if (this.currentKfoxTrack && this.audioState === 'fallback') {
				this.kfoxFallbackElapsedSec += dtSec;
				if (this.kfoxFallbackElapsedSec >= this.currentKfoxTrack.durationSec) {
					this.nextKfoxTrack();
				} else {
					const floored = Math.floor(this.kfoxFallbackElapsedSec);
					if (floored !== this.kfoxElapsedSec) {
						this.kfoxElapsedSec = floored;
					}
				}
			}
			return;
		}

		if (mode !== 'broadcast') return;

		if (progress && this.audioState !== 'fallback') {
			const floored = Math.floor(progress.currentTime);
			if (floored !== this.segmentElapsedSec) {
				this.segmentElapsedSec = floored;
			}
			if (progress.duration > 0 && progress.duration !== this.activeTrackDurationSec) {
				this.activeTrackDurationSec = progress.duration;
			}
			return;
		}

		// Only use estimated timer advance when operating in silent fallback mode
		// Pause timer advancement while browser speech is actively speaking so utterances are not cut off early
		if (this.audioState === 'fallback') {
			if (
				this.voiceNarration &&
				this.activeSpeechKey !== null &&
				this.activeSpeechKey === this.lastTriggeredKey
			) {
				return;
			}
			const seg = this.currentSegment;
			this.segmentFallbackElapsedSec += dtSec;
			if (this.segmentFallbackElapsedSec >= seg.durationSec) {
				this.advanceToNextSegment();
			} else {
				const floored = Math.floor(this.segmentFallbackElapsedSec);
				if (floored !== this.segmentElapsedSec) {
					this.segmentElapsedSec = floored;
				}
			}
		}
	}

	private advanceToNextSegment(): void {
		const nextIdx = (this.currentSegmentIndex + 1) % this.broadcastDay.segments.length;
		const nextSeg = this.broadcastDay.segments[nextIdx];
		this.stationSegmentIndices[this.activeBroadcastStation] = nextIdx;
		this.setSegmentElapsed(0);
		this.activeTrackDurationSec = 0;
		this.lastTriggeredKey = null;

		if (
			nextSeg &&
			['STATION_ID', 'RADIO_DRAMA', 'VARIETY_HOUR', 'CONCERT_HALL', 'NEWS_BULLETIN'].includes(nextSeg.type)
		) {
			this.audio.playStationChime();
		}
		void this.triggerCurrentModeAudio(0);
	}

	private prefetchNextSegment(): void {
		const list = this.broadcastDay.segments;
		if (list.length <= 1) return;
		const nextSeg = list[(this.currentSegmentIndex + 1) % list.length];
		if (!nextSeg) return;
		const warmUrl = nextSeg.introAudioUrl || (nextSeg.audio.sourceType === 'tts_blob' ? nextSeg.audio.url : null);
		if (warmUrl && warmUrl.startsWith('/api/tts')) {
			void this.audio.prefetchAudioUrl(warmUrl);
		}
	}

	private async triggerKfoxTrack(
		startOffsetSec = 0,
		options?: { announceBuffering?: boolean }
	): Promise<void> {
		if (this.power !== 'ON') return;
		this.isPaused = false;
		if (this.kfoxPlaylist.length === 0) {
			if (!this.kfoxLoading && !this.kfoxError) {
				await this.loadKfoxStream(this.targetCenturyDate);
			}
			return;
		}
		const track = this.currentKfoxTrack;
		if (!track) return;

		const key = `kfox:${track.identifier}:${this.kfoxIndex}`;
		if (this.lastTriggeredKey === key) return;
		this.lastTriggeredKey = key;

		this.kfoxStreamError = null;
		this.stopSpeech();
		this.audio.stopCurrentAudio();
		this.ttsStatus = 'streaming';
		this.setAudioState('buffering', options?.announceBuffering !== false);
		this.activeTrackDurationSec = track.durationSec;

		if (startOffsetSec < 1) {
			this.audio.playVinylNeedleDrop();
		}

		let errorHandled = false;
		const handleStreamFailure = (reason: StreamErrorReason) => {
			if (errorHandled) return;
			if (
				this.power !== 'ON' ||
				this.signalLock.nearestStation?.programMode !== 'music_78' ||
				this.lastTriggeredKey !== key
			) {
				return;
			}
			errorHandled = true;
			this.kfoxConsecutiveErrors += 1;

			if (this.kfoxConsecutiveErrors >= RadioStore.MAX_KFOX_CONSECUTIVE_ERRORS) {
				this.audio.stopCurrentAudio();
				this.audioState = 'stream_error';
				this.ttsStatus = 'fallback';
				this.kfoxStreamError =
					reason === 'stalled'
						? 'Great 78 Archive stream stalled across multiple discs. Retry when the archive responds.'
						: 'Great 78 Archive audio is temporarily unavailable after 3 failed discs.';
				return;
			}

			this.kfoxIndex = (this.kfoxIndex + 1) % this.kfoxPlaylist.length;
			this.kfoxElapsedSec = 0;
			this.lastTriggeredKey = null;
			void this.triggerKfoxTrack(0);
		};

		const started = await this.audio.playStreamUrl(track.audioUrl, {
			startOffsetSec,
			onLoaded: (dur) => {
				if (this.lastTriggeredKey !== key) return;
				this.kfoxConsecutiveErrors = 0;
				this.kfoxStreamError = null;
				this.activeTrackDurationSec = dur;
				this.audioState = 'playing_78rpm';
			},
			onBufferingChange: (buffering) => {
				if (this.power !== 'ON' || this.lastTriggeredKey !== key) return;
				if (buffering) {
					this.setAudioState('buffering');
				} else if (this.audioState === 'buffering') {
					this.audioState = 'playing_78rpm';
				}
			},
			onEnded: () => {
				if (
					this.power === 'ON' &&
					this.isSignalLocked &&
					this.signalLock.nearestStation?.programMode === 'music_78' &&
					this.lastTriggeredKey === key
				) {
					this.kfoxConsecutiveErrors = 0;
					this.kfoxIndex = (this.kfoxIndex + 1) % this.kfoxPlaylist.length;
					this.setKfoxElapsed(0);
					this.lastTriggeredKey = null;
					void this.triggerKfoxTrack(0);
				}
			},
			onError: (reason) => {
				handleStreamFailure(reason);
			}
		});

		if (this.power !== 'ON' || this.lastTriggeredKey !== key) {
			return;
		}
		if (started) {
			this.audioState = 'playing_78rpm';
		} else if (!errorHandled) {
			handleStreamFailure('error');
		}
	}

	private async triggerCurrentModeAudio(
		startOffsetSec = 0,
		options?: { announceBuffering?: boolean }
	): Promise<void> {
		if (this.power !== 'ON') return;
		this.isPaused = false;
		const mode = this.signalLock.nearestStation?.programMode;
		if (!mode || !this.isSignalLocked) {
			return;
		}

		if (mode === 'morse_code') {
			this.audio.setMorseText(this.broadcastDay.morseDispatch);
			this.audio.stopCurrentAudio();
			this.stopSpeech();
			this.ttsStatus = 'idle';
			this.audioState = 'idle';
			return;
		}

		if (mode === 'time_signal') {
			this.audio.stopCurrentAudio();
			this.stopSpeech();
			this.ttsStatus = 'idle';
			this.audioState = 'idle';
			return;
		}

		if (mode === 'music_78') {
			await this.triggerKfoxTrack(startOffsetSec, options);
			return;
		}

		// Broadcast mode (WCRN-AM or WGN-MIDWEST)
		const seg = this.currentSegment;
		const key = `${this.activeBroadcastStation}:${this.broadcastDay.id}:${seg.id}`;
		if (this.lastTriggeredKey === key) return;
		this.lastTriggeredKey = key;

		this.stopSpeech();
		this.audio.stopCurrentAudio();
		this.activeTrackDurationSec = seg.durationSec;

		if (seg.audio.sourceType === 'internet_archive') {
			this.ttsStatus = 'streaming';
			const playArchivePart = async (archiveOffset = 0) => {
				if (this.power !== 'ON' || this.lastTriggeredKey !== key) return;
				this.setAudioState('buffering', options?.announceBuffering !== false);
				if (archiveOffset < 1) {
					this.audio.playVinylNeedleDrop();
				}
				let archiveFailed = false;
				const handleArchiveFailure = () => {
					if (archiveFailed || this.power !== 'ON' || this.lastTriggeredKey !== key) return;
					archiveFailed = true;
					this.audio.stopCurrentAudio();
					this.audioState = 'fallback';
					this.ttsStatus = 'fallback';
				};

				const streamed = await this.audio.playStreamUrl(seg.audio.url, {
					startOffsetSec: archiveOffset,
					onLoaded: (dur) => {
						if (this.lastTriggeredKey !== key) return;
						this.activeTrackDurationSec = dur;
						this.audioState = 'playing_78rpm';
					},
					onBufferingChange: (buffering) => {
						if (this.power !== 'ON' || this.lastTriggeredKey !== key) return;
						if (buffering) {
							this.setAudioState('buffering');
						} else if (this.audioState === 'buffering') {
							this.audioState = 'playing_78rpm';
						}
					},
					onEnded: () => {
						if (this.power === 'ON' && this.lastTriggeredKey === key) {
							this.advanceToNextSegment();
						}
					},
					onError: () => {
						handleArchiveFailure();
					}
				});
				if (this.power !== 'ON' || this.lastTriggeredKey !== key) {
					return;
				}
				if (streamed) {
					this.audioState = 'playing_78rpm';
					this.prefetchNextSegment();
				} else if (!archiveFailed) {
					handleArchiveFailure();
				}
			};

			// Play announcer intro before spinning the 78rpm record unless seeking past intro
			if (seg.introAudioUrl && startOffsetSec < 14) {
				this.setAudioState('buffering', options?.announceBuffering !== false);
				const playedIntro = await this.audio.playAudioUrl(seg.introAudioUrl, {
					startOffsetSec,
					onLoaded: (dur) => {
						if (this.power === 'ON' && this.lastTriggeredKey === key) {
							this.activeTrackDurationSec = dur;
							this.audioState = 'playing_intro';
						}
					},
					onEnded: () => {
						if (this.power === 'ON' && this.lastTriggeredKey === key) {
							void playArchivePart(0);
						}
					}
				});
				if (this.power !== 'ON' || this.lastTriggeredKey !== key) {
					return;
				}
				if (playedIntro) {
					this.audioState = 'playing_intro';
					return;
				}
			}

			await playArchivePart(Math.max(0, startOffsetSec - 14));
			return;
		}

		if (seg.audio.sourceType === 'tts_blob' && seg.audio.url.startsWith('/api/tts')) {
			this.ttsStatus = 'streaming';
			this.setAudioState('buffering', options?.announceBuffering !== false);
			const played = await this.audio.playAudioUrl(seg.audio.url, {
				startOffsetSec,
				onLoaded: (dur) => {
					if (this.power === 'ON' && this.lastTriggeredKey === key) {
						this.activeTrackDurationSec = dur;
						this.audioState = 'playing_voice';
					}
				},
				onEnded: () => {
					if (this.power === 'ON' && this.lastTriggeredKey === key) {
						this.advanceToNextSegment();
					}
				}
			});
			if (this.power !== 'ON' || this.lastTriggeredKey !== key) {
				return;
			}
			if (played) {
				this.audioState = 'playing_voice';
				this.prefetchNextSegment();
				return;
			}
		}

		if (this.power !== 'ON' || this.lastTriggeredKey !== key) {
			return;
		}

		this.ttsStatus = 'fallback';
		this.audioState = 'fallback';
		console.warn(
			`[century-radio] TTS narration unavailable for segment ${seg.id} — degrading to transcript/static mode`
		);
		this.maybeSpeakFallback(seg, key);
	}

	private maybeSpeakFallback(seg: BroadcastSegment, key: string): void {
		if (
			!this.voiceNarration ||
			this.power !== 'ON' ||
			this.lastTriggeredKey !== key ||
			this.isPaused ||
			typeof window === 'undefined' ||
			!('speechSynthesis' in window) ||
			typeof SpeechSynthesisUtterance === 'undefined'
		) {
			return;
		}
		this.stopSpeech();
		const utterance = new SpeechSynthesisUtterance(seg.scriptText);
		utterance.rate = 0.94;
		utterance.pitch = 0.85;
		this.activeUtterance = utterance;
		this.activeSpeechKey = key;

		utterance.onend = () => {
			if (this.activeUtterance !== utterance) return;
			this.activeUtterance = null;
			this.activeSpeechKey = null;
			if (
				this.power === 'ON' &&
				this.lastTriggeredKey === key &&
				this.voiceNarration &&
				!this.isPaused
			) {
				this.advanceToNextSegment();
			}
		};

		utterance.onerror = () => {
			if (this.activeUtterance !== utterance) return;
			this.activeUtterance = null;
			this.activeSpeechKey = null;
		};

		window.speechSynthesis.speak(utterance);
	}

	private stopSpeech(): void {
		this.activeUtterance = null;
		this.activeSpeechKey = null;
		if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
			window.speechSynthesis.cancel();
		}
	}

	destroy(): void {
		if (this.rafId !== null) {
			cancelAnimationFrame(this.rafId);
			this.rafId = null;
		}
		if (this.chronometerTimer !== null) {
			clearInterval(this.chronometerTimer);
			this.chronometerTimer = null;
		}
		if (this.warmupTimer !== null) {
			clearTimeout(this.warmupTimer);
		}
		for (const key of Object.keys(this.broadcastFetchControllers) as StationId[]) {
			this.broadcastFetchControllers[key]?.abort();
			this.broadcastFetchControllers[key] = null;
		}
		this.kfoxFetchController?.abort();
		this.kfoxFetchController = null;
		liveAnnouncer.destroy();
		this.stopSpeech();
		this.audio.destroy();
	}
}

export const radio = new RadioStore();
