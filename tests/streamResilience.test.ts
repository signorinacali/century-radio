import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	CenturyAudioGraph,
	STREAM_STALL_TIMEOUT_MS,
	type AudioPlayOptions
} from '../src/lib/audio/dspGraph';
import { DEFAULT_STATIONS } from '../src/lib/physics/dialPhysics';
import {
	radio,
	type AudioPlaybackState,
	type KfoxStreamTrack
} from '../src/lib/state/radioStore.svelte';
import { formatAudioStatusLabel } from '../src/lib/utils/formatters';

vi.mock('$lib/server/archive/great78', () => ({
	resolveArchiveMp3Url: vi.fn().mockResolvedValue('https://archive.org/download/test78/track.mp3')
}));

import { resolveArchiveMp3Url } from '$lib/server/archive/great78';
import {
	GET as archiveAudioGet,
	_UPSTREAM_HEADERS_TIMEOUT_MS as UPSTREAM_HEADERS_TIMEOUT_MS
} from '../src/routes/api/archive-audio/+server';

interface FakeStreamElement {
	src: string;
	crossOrigin: string;
	preload: string;
	currentTime: number;
	duration: number;
	paused: boolean;
	ended: boolean;
	onloadedmetadata: (() => void) | null;
	onended: (() => void) | null;
	onerror: (() => void) | null;
	onwaiting: (() => void) | null;
	onstalled: (() => void) | null;
	onplaying: (() => void) | null;
	oncanplay: (() => void) | null;
	play: ReturnType<typeof vi.fn>;
	pause: ReturnType<typeof vi.fn>;
	removeAttribute: ReturnType<typeof vi.fn>;
	load: ReturnType<typeof vi.fn>;
}

function createFakeStreamElement(): FakeStreamElement {
	const el: FakeStreamElement = {
		src: '',
		crossOrigin: '',
		preload: '',
		currentTime: 0,
		duration: 180,
		paused: true,
		ended: false,
		onloadedmetadata: null,
		onended: null,
		onerror: null,
		onwaiting: null,
		onstalled: null,
		onplaying: null,
		oncanplay: null,
		play: vi.fn(async () => {
			el.paused = false;
		}),
		pause: vi.fn(() => {
			el.paused = true;
		}),
		removeAttribute: vi.fn((attr: string) => {
			if (attr === 'src') el.src = '';
		}),
		load: vi.fn()
	};
	return el;
}

function createGraphWithFakeStream() {
	const graph = new CenturyAudioGraph();
	const streamEl = createFakeStreamElement();
	const internal = graph as unknown as Record<string, unknown>;
	internal.ctx = { currentTime: 0 };
	internal.isInitialized = true;
	internal.programBus = {};
	internal.streamElement = streamEl;
	return { graph, streamEl };
}

function makeKfoxTrack(idx: number): KfoxStreamTrack {
	return {
		identifier: `78_test_disc_${idx}`,
		title: `Shellac Rag #${idx}`,
		creator: 'Original Dixieland Band',
		year: 1926,
		durationSec: 180,
		mp3File: `track_${idx}.mp3`,
		category: 'jazz',
		moodTags: ['upbeat'],
		scheduledOffsetSec: idx * 180,
		audioUrl: `/api/archive-audio?id=78_test_disc_${idx}`,
		archiveUrl: `https://archive.org/details/78_test_disc_${idx}`
	};
}

describe('CenturyAudioGraph stream error decoupling & stall timer', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it('routes el.onerror to onError("error") instead of onEnded', async () => {
		const { graph, streamEl } = createGraphWithFakeStream();
		const onEnded = vi.fn();
		const onError = vi.fn();
		const onBufferingChange = vi.fn();

		const started = await graph.playStreamUrl('/api/archive-audio?id=bad', {
			onEnded,
			onError,
			onBufferingChange
		});
		expect(started).toBe(true);

		streamEl.onerror?.();

		expect(onError).toHaveBeenCalledTimes(1);
		expect(onError).toHaveBeenCalledWith('error');
		expect(onEnded).not.toHaveBeenCalled();
	});

	it('triggers onError("stalled") after 12 seconds when stream stalls mid-playback', async () => {
		const { graph, streamEl } = createGraphWithFakeStream();
		const onError = vi.fn();
		const onBufferingChange = vi.fn();

		await graph.playStreamUrl('/api/archive-audio?id=stalled', {
			onError,
			onBufferingChange
		});

		streamEl.onwaiting?.();
		expect(onBufferingChange).toHaveBeenCalledWith(true);

		vi.advanceTimersByTime(STREAM_STALL_TIMEOUT_MS - 100);
		expect(onError).not.toHaveBeenCalled();

		// Repeated stalled events must not reset the deadline indefinitely
		streamEl.onstalled?.();
		vi.advanceTimersByTime(100);

		expect(onError).toHaveBeenCalledTimes(1);
		expect(onError).toHaveBeenCalledWith('stalled');
		expect(onBufferingChange).toHaveBeenLastCalledWith(false);
	});

	it('clears the stall timer when playing or canplay fires', async () => {
		const { graph, streamEl } = createGraphWithFakeStream();
		const onError = vi.fn();
		const onBufferingChange = vi.fn();

		await graph.playStreamUrl('/api/archive-audio?id=slow-but-ok', {
			onError,
			onBufferingChange
		});

		streamEl.onwaiting?.();
		vi.advanceTimersByTime(5_000);
		streamEl.onplaying?.();
		expect(onBufferingChange).toHaveBeenLastCalledWith(false);

		vi.advanceTimersByTime(STREAM_STALL_TIMEOUT_MS * 2);
		expect(onError).not.toHaveBeenCalled();
	});

	it('clears stall timer on pausePlayback and ignores stale events after stopCurrentAudio', async () => {
		const { graph, streamEl } = createGraphWithFakeStream();
		const onError = vi.fn();

		await graph.playStreamUrl('/api/archive-audio?id=pausable', { onError });
		const staleErrorHandler = streamEl.onerror;

		streamEl.onwaiting?.();
		graph.pausePlayback();
		vi.advanceTimersByTime(STREAM_STALL_TIMEOUT_MS * 2);
		expect(onError).not.toHaveBeenCalled();

		graph.stopCurrentAudio();
		staleErrorHandler?.();
		expect(onError).not.toHaveBeenCalled();
	});
});

describe('/api/archive-audio headers-only timeout & Range forwarding', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.mocked(resolveArchiveMp3Url).mockResolvedValue('https://archive.org/download/test78/track.mp3');
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it('clears header timeout after headers arrive so a 45-second slow stream completes without aborting', async () => {
		let capturedSignal: AbortSignal | undefined;

		const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
			capturedSignal = init?.signal ?? undefined;
			const body = new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(new Uint8Array([1, 2, 3]));
					setTimeout(() => {
						if (capturedSignal?.aborted) {
							controller.error(new Error('Aborted mid-stream'));
							return;
						}
						controller.enqueue(new Uint8Array([4, 5, 6]));
						controller.close();
					}, 45_000);
				}
			});
			return new Response(body, {
				status: 206,
				headers: {
					'Content-Type': 'audio/mpeg',
					'Accept-Ranges': 'bytes',
					'Content-Length': '6',
					'Content-Range': 'bytes 0-5/100'
				}
			});
		});

		vi.stubGlobal('fetch', fetchMock);

		const req = new Request('http://localhost/api/archive-audio?id=78_slow_disc', {
			headers: { Range: 'bytes=0-5' }
		});
		const res = await archiveAudioGet({
			url: new URL(req.url),
			request: req
		} as Parameters<typeof archiveAudioGet>[0]);

		expect(res.status).toBe(206);
		expect(res.headers.get('Content-Range')).toBe('bytes 0-5/100');
		expect(res.headers.get('Accept-Ranges')).toBe('bytes');
		expect(fetchMock).toHaveBeenCalledWith(
			'https://archive.org/download/test78/track.mp3',
			expect.objectContaining({
				headers: expect.objectContaining({ Range: 'bytes=0-5' })
			})
		);

		const readPromise = res.arrayBuffer();
		await vi.advanceTimersByTimeAsync(45_000);
		const buf = await readPromise;

		expect(capturedSignal?.aborted).toBe(false);
		expect(new Uint8Array(buf)).toEqual(new Uint8Array([1, 2, 3, 4, 5, 6]));
	});

	it('aborts with HTTP 503 if upstream headers time out after 15 seconds', async () => {
		const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
			return new Promise<Response>((_resolve, reject) => {
				init?.signal?.addEventListener('abort', () => {
					reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
				});
			});
		});
		vi.stubGlobal('fetch', fetchMock);

		const req = new Request('http://localhost/api/archive-audio?id=78_hanging_headers');
		const promise = archiveAudioGet({
			url: new URL(req.url),
			request: req
		} as Parameters<typeof archiveAudioGet>[0]);

		const expectation = expect(promise).rejects.toMatchObject({ status: 503 });
		await vi.advanceTimersByTimeAsync(UPSTREAM_HEADERS_TIMEOUT_MS);
		await expectation;
	});

	it('forwards client request.signal aborts to the upstream fetch', async () => {
		let capturedSignal: AbortSignal | undefined;
		const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
			capturedSignal = init?.signal ?? undefined;
			return new Response(new ReadableStream(), {
				status: 200,
				headers: { 'Content-Type': 'audio/mpeg' }
			});
		});
		vi.stubGlobal('fetch', fetchMock);

		const clientAbort = new AbortController();
		const req = new Request('http://localhost/api/archive-audio?id=78_disconnect', {
			signal: clientAbort.signal
		});

		const res = await archiveAudioGet({
			url: new URL(req.url),
			request: req
		} as Parameters<typeof archiveAudioGet>[0]);

		expect(res.status).toBe(200);
		expect(capturedSignal?.aborted).toBe(false);

		clientAbort.abort();
		expect(capturedSignal?.aborted).toBe(true);
	});
});

describe('RadioStore KFOX-78 bounded retries, playlist errors, and broadcast interludes', () => {
	const kfoxStation = DEFAULT_STATIONS.find((s) => s.programMode === 'music_78')!;
	const wcrnStation = DEFAULT_STATIONS.find((s) => s.programMode === 'broadcast')!;

	afterEach(() => {
		vi.restoreAllMocks();
		radio.power = 'OFF';
		radio.audioState = 'idle';
		radio.ttsStatus = 'idle';
		radio.kfoxPlaylist = [];
		radio.kfoxIndex = 0;
		radio.kfoxLoading = false;
		radio.kfoxError = null;
		radio.kfoxStreamError = null;
		radio.tuneToStation(wcrnStation);
	});

	it('halts KFOX-78 after at most 3 consecutive track failures and recovers on retryKfoxStream', async () => {
		radio.kfoxPlaylist = [makeKfoxTrack(0), makeKfoxTrack(1), makeKfoxTrack(2), makeKfoxTrack(3)];
		radio.kfoxIndex = 0;
		radio.tuneToStation(kfoxStation);
		radio.power = 'ON';

		let attempts = 0;
		let shouldSucceed = false;

		const audio = await radio.ensureAudioGraph();
		vi.spyOn(audio, 'playVinylNeedleDrop').mockImplementation(() => {});
		vi.spyOn(audio, 'stopCurrentAudio').mockImplementation(() => {});
		const playStreamSpy = vi
			.spyOn(audio, 'playStreamUrl')
			.mockImplementation(async (_url: string, opts: AudioPlayOptions = {}) => {
				attempts++;
				if (shouldSucceed) {
					opts.onLoaded?.(180);
					return true;
				}
				opts.onError?.('error');
				return false;
			});

		await radio.retryKfoxStream();
		// Allow chained microtasks to settle
		await Promise.resolve();
		await Promise.resolve();
		await Promise.resolve();

		expect(attempts).toBe(3);
		expect(playStreamSpy).toHaveBeenCalledTimes(3);
		expect(radio.audioState).toBe('stream_error');
		expect(radio.kfoxStreamError).toBeTruthy();

		// Clicking Retry Archive resets failure counter and plays successfully
		shouldSucceed = true;
		await radio.retryKfoxStream();

		expect(attempts).toBe(4);
		expect(radio.audioState).toBe('playing_78rpm');
		expect(radio.kfoxStreamError).toBeNull();
	});

	it('resets consecutive failure counter when onLoaded fires on a subsequent track', async () => {
		radio.kfoxPlaylist = [makeKfoxTrack(0), makeKfoxTrack(1), makeKfoxTrack(2), makeKfoxTrack(3)];
		radio.kfoxIndex = 0;
		radio.tuneToStation(kfoxStation);
		radio.power = 'ON';

		let callNum = 0;
		let activeOpts: AudioPlayOptions | undefined;

		const audio = await radio.ensureAudioGraph();
		vi.spyOn(audio, 'playVinylNeedleDrop').mockImplementation(() => {});
		vi.spyOn(audio, 'stopCurrentAudio').mockImplementation(() => {});
		vi.spyOn(audio, 'playStreamUrl').mockImplementation(
			async (_url: string, opts: AudioPlayOptions = {}) => {
				callNum++;
				activeOpts = opts;
				if (callNum <= 2) {
					opts.onError?.('error');
					return false;
				}
				opts.onLoaded?.(180);
				return true;
			}
		);

		await radio.retryKfoxStream();
		await Promise.resolve();
		await Promise.resolve();

		// Track 0 and 1 failed, Track 2 loaded and reset consecutive errors to 0
		expect(callNum).toBe(3);
		expect(radio.audioState).toBe('playing_78rpm');
		expect(radio.kfoxStreamError).toBeNull();

		// A later single error should advance rather than immediately hitting the cap
		activeOpts?.onError?.('stalled');
		await Promise.resolve();
		expect(callNum).toBe(4);
		expect(radio.audioState).toBe('playing_78rpm');
	});

	it('records kfoxError on /api/music-stream HTTP 500, empty playlist, or network failure while ignoring aborts', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue({
				ok: false,
				status: 500
			})
		);
		await radio.loadKfoxStream('1926-11-15', true);
		expect(radio.kfoxError).toContain('500');
		expect(radio.kfoxLoading).toBe(false);

		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue({
				ok: true,
				json: async () => ({ tracks: [] })
			})
		);
		await radio.loadKfoxStream('1926-11-15', true);
		expect(radio.kfoxError).toBeTruthy();

		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network offline')));
		await radio.loadKfoxStream('1926-11-15', true);
		expect(radio.kfoxError).toBeTruthy();

		// Intentional abort should not leave an error message
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new DOMException('Aborted', 'AbortError')));
		await radio.loadKfoxStream('1926-11-15', true);
		expect(radio.kfoxError).toBeNull();
	});

	it('transitions failed broadcast internet_archive interludes out of buffering into fallback', async () => {
		radio.tuneToStation(wcrnStation);
		const customDay = {
			...radio.broadcastDay,
			id: '1926-11-15',
			segments: [
				{
					...radio.broadcastDay.segments[0],
					id: 'seg-music-interlude',
					order: 1,
					type: 'MUSIC_INTERLUDE' as const,
					title: 'Evening 78rpm Interlude',
					introAudioUrl: undefined,
					audio: {
						sourceType: 'internet_archive' as const,
						url: '/api/archive-audio?id=78_interlude_fail'
					}
				}
			]
		};
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue({
				ok: true,
				json: async () => customDay
			})
		);
		await radio.loadBroadcastForDate('1926-11-15', 'wcrn');

		radio.power = 'ON';

		const audio = await radio.ensureAudioGraph();
		vi.spyOn(audio, 'playVinylNeedleDrop').mockImplementation(() => {});
		vi.spyOn(audio, 'stopCurrentAudio').mockImplementation(() => {});
		vi.spyOn(audio, 'playStreamUrl').mockImplementation(
			async (_url: string, opts: AudioPlayOptions = {}) => {
				opts.onError?.('stalled');
				return false;
			}
		);

		radio.selectSegment(0);
		await Promise.resolve();
		await Promise.resolve();
		await Promise.resolve();

		expect(radio.audioState).toBe('fallback');
		expect(radio.ttsStatus).toBe('fallback');
	});
});

describe('formatAudioStatusLabel', () => {
	it('never displays TRANSCRIPT / SPEECH for KFOX-78 (music_78)', () => {
		const states: AudioPlaybackState[] = [
			'idle',
			'buffering',
			'playing_voice',
			'playing_intro',
			'playing_78rpm',
			'fallback',
			'stream_error'
		];
		for (const state of states) {
			const label = formatAudioStatusLabel('ON', state, true, 'music_78');
			expect(label).not.toBe('TRANSCRIPT / SPEECH');
		}
		expect(formatAudioStatusLabel('ON', 'stream_error', true, 'music_78')).toBe('ARCHIVE UNAVAILABLE');
		expect(formatAudioStatusLabel('ON', 'fallback', true, 'music_78')).toBe('ARCHIVE UNAVAILABLE');
	});

	it('preserves TRANSCRIPT / SPEECH for spoken-word broadcast stations', () => {
		expect(formatAudioStatusLabel('ON', 'fallback', true, 'broadcast')).toBe('TRANSCRIPT / SPEECH');
		expect(formatAudioStatusLabel('ON', 'fallback')).toBe('TRANSCRIPT / SPEECH');
	});
});
