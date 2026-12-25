import { afterEach, describe, expect, it, vi } from 'vitest';
import { CenturyAudioGraph } from '../src/lib/audio/dspGraph';

function createFakeAudioGraph() {
	const graph = new CenturyAudioGraph();
	const createdSources: Array<{
		buffer: AudioBuffer | null;
		onended: (() => void) | null;
		connect: ReturnType<typeof vi.fn>;
		start: ReturnType<typeof vi.fn>;
		stop: ReturnType<typeof vi.fn>;
		disconnect: ReturnType<typeof vi.fn>;
	}> = [];

	const fakeBuffer = { duration: 12.5 } as AudioBuffer;
	const decodeAudioData = vi.fn(async () => fakeBuffer);
	const createBufferSource = vi.fn(() => {
		const source = {
			buffer: null as AudioBuffer | null,
			onended: null as (() => void) | null,
			connect: vi.fn(),
			start: vi.fn(),
			stop: vi.fn(),
			disconnect: vi.fn()
		};
		createdSources.push(source);
		return source;
	});

	const internal = graph as unknown as {
		ctx: {
			currentTime: number;
			decodeAudioData: typeof decodeAudioData;
			createBufferSource: typeof createBufferSource;
		};
		isInitialized: boolean;
		programBus: Record<string, unknown>;
		decodedCache: Map<string, AudioBuffer>;
		prefetchInFlight: Map<string, Promise<void>>;
	};

	internal.ctx = {
		currentTime: 0,
		decodeAudioData,
		createBufferSource
	};
	internal.isInitialized = true;
	internal.programBus = {};

	return { graph, internal, fakeBuffer, decodeAudioData, createBufferSource, createdSources };
}

describe('CenturyAudioGraph prefetch reuse in playAudioUrl', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('reuses an active prefetchAudioUrl request in playAudioUrl with only 1 fetch call', async () => {
		const { graph, decodeAudioData, createdSources } = createFakeAudioGraph();
		const url = '/api/tts?date=1926-07-19&station=wcrn&segment=seg-02-news';

		let resolveFetch!: (res: Response) => void;
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
			() =>
				new Promise<Response>((resolve) => {
					resolveFetch = resolve;
				})
		);

		const onLoaded = vi.fn();

		void graph.prefetchAudioUrl(url);
		expect(fetchSpy).toHaveBeenCalledTimes(1);

		const playPromise = graph.playAudioUrl(url, { onLoaded });

		// Calling playAudioUrl while prefetch is pending must NOT issue a second fetch
		await Promise.resolve();
		expect(fetchSpy).toHaveBeenCalledTimes(1);

		resolveFetch(new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }));
		const started = await playPromise;

		expect(started).toBe(true);
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		expect(decodeAudioData).toHaveBeenCalledTimes(1);
		expect(onLoaded).toHaveBeenCalledWith(12.5);
		expect(createdSources).toHaveLength(1);
		expect(createdSources[0].start).toHaveBeenCalledWith(0, 0);
	});

	it('honors stopCurrentAudio abort immediately while awaiting an in-flight prefetch without breaking prefetch cleanup', async () => {
		const { graph, internal, createdSources } = createFakeAudioGraph();
		const url = '/api/tts?date=1926-07-19&station=wcrn&segment=seg-03-sports';

		let resolveFetch!: (res: Response) => void;
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
			() =>
				new Promise<Response>((resolve) => {
					resolveFetch = resolve;
				})
		);

		void graph.prefetchAudioUrl(url);
		expect(internal.prefetchInFlight.has(url)).toBe(true);

		const playPromise = graph.playAudioUrl(url);

		// Stop playback before the prefetch fetch resolves
		graph.stopCurrentAudio();
		const started = await playPromise;

		expect(started).toBe(false);
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		expect(createdSources).toHaveLength(0);
		// Background prefetch is still tracked until it finishes
		expect(internal.prefetchInFlight.has(url)).toBe(true);

		// Completing the background prefetch later cleans up prefetchInFlight cleanly
		const inflight = internal.prefetchInFlight.get(url);
		resolveFetch(new Response(new Uint8Array([5, 6, 7, 8]), { status: 200 }));
		await inflight;

		expect(internal.prefetchInFlight.has(url)).toBe(false);
		expect(internal.decodedCache.has(url)).toBe(true);
	});

	it('falls back to a fresh fetch in playAudioUrl if the awaited prefetch fails', async () => {
		const { graph, decodeAudioData, createdSources } = createFakeAudioGraph();
		const url = '/api/tts?date=1926-07-19&station=wcrn&segment=seg-04-weather';

		let resolvePrefetchFetch!: (res: Response) => void;
		const fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementationOnce(
				() =>
					new Promise<Response>((resolve) => {
						resolvePrefetchFetch = resolve;
					})
			)
			.mockResolvedValueOnce(new Response(new Uint8Array([9, 10, 11, 12]), { status: 200 }));

		void graph.prefetchAudioUrl(url);
		const playPromise = graph.playAudioUrl(url);

		// Fail the background prefetch with 503
		resolvePrefetchFetch(new Response('unavailable', { status: 503 }));

		const started = await playPromise;
		expect(started).toBe(true);
		expect(fetchSpy).toHaveBeenCalledTimes(2);
		expect(decodeAudioData).toHaveBeenCalledTimes(1);
		expect(createdSources).toHaveLength(1);
	});
});
