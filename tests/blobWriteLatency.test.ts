import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	get: vi.fn(),
	head: vi.fn(),
	list: vi.fn(),
	put: vi.fn(),
	waitUntil: vi.fn(),
	ingestHistoricalFacts: vi.fn(),
	synthesizeBroadcastScript: vi.fn(),
	synthesizeDeepgramSpeech: vi.fn()
}));

vi.mock('@vercel/blob', () => ({
	BlobNotFoundError: class MockBlobNotFoundError extends Error {
		constructor() {
			super('Not found');
			this.name = 'BlobNotFoundError';
		}
	},
	get: mocks.get,
	head: mocks.head,
	list: mocks.list,
	put: mocks.put
}));

vi.mock('@vercel/functions', () => ({
	waitUntil: mocks.waitUntil
}));

vi.mock('$lib/server/history/ingest', () => ({
	ingestHistoricalFacts: mocks.ingestHistoricalFacts
}));

vi.mock('$lib/server/tts/deepgram', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/server/tts/deepgram')>();
	return {
		...actual,
		synthesizeBroadcastScript: mocks.synthesizeBroadcastScript,
		synthesizeDeepgramSpeech: mocks.synthesizeDeepgramSpeech
	};
});

import { getOrCreateBroadcastDay } from '../src/lib/server/broadcastService';
import { clearMemoryCaches, flushPendingBlobWrites } from '../src/lib/server/cache/blobCache';
import { buildDeterministicBroadcast } from '../src/lib/server/llm/scriptGenerator';
import { listTtsRequestsForDay, resolveTtsAudio } from '../src/lib/server/tts/prewarm';

const sampleFacts = [
	{
		kind: 'event' as const,
		year: 1926,
		date: '1926-07-19',
		text: 'The Paramount Theatre opened its summer stage in New York.',
		source: {
			provider: 'wikipedia' as const,
			title: 'Paramount Theatre — July 19, 1926',
			url: 'https://en.wikipedia.org/wiki/Paramount_Theatre_(New_York_City)',
			originalDate: '1926-07-19'
		}
	}
];

describe('cold broadcast and TTS latency with background Blob writes', () => {
	beforeEach(() => {
		clearMemoryCaches();
		mocks.get.mockReset().mockResolvedValue(null);
		mocks.head.mockReset();
		mocks.list.mockReset();
		mocks.put.mockReset();
		mocks.waitUntil.mockReset();
		mocks.ingestHistoricalFacts.mockReset().mockResolvedValue(sampleFacts);
		mocks.synthesizeBroadcastScript.mockReset().mockResolvedValue(new Uint8Array([0x49, 0x44, 0x33, 0x04]));
		mocks.synthesizeDeepgramSpeech.mockReset().mockResolvedValue(new Uint8Array([0x49, 0x44, 0x33, 0x05]));
		process.env.BLOB_READ_WRITE_TOKEN = 'test-rw-token';
	});

	afterEach(async () => {
		await flushPendingBlobWrites();
		delete process.env.BLOB_READ_WRITE_TOKEN;
		vi.restoreAllMocks();
	});

	it('benchmarks cold getOrCreateBroadcastDay (250ms JSON put) and cold resolveTtsAudio (450ms audio put) without blocking response latency', async () => {
		const JSON_PUT_DELAY_MS = 250;
		const AUDIO_PUT_DELAY_MS = 450;

		let jsonPutFinished = false;
		let audioPutFinished = false;

		mocks.put.mockImplementation((key: string, _body: unknown, options?: { contentType?: string }) => {
			const delay = options?.contentType === 'application/json' ? JSON_PUT_DELAY_MS : AUDIO_PUT_DELAY_MS;
			return new Promise((resolve) => {
				setTimeout(() => {
					if (options?.contentType === 'application/json') {
						jsonPutFinished = true;
					} else {
						audioPutFinished = true;
					}
					resolve({ url: `https://blob.example/${key}` });
				}, delay);
			});
		});

		// 1. Cold getOrCreateBroadcastDay with 250ms remote JSON put()
		const broadcastStart = performance.now();
		const day = await getOrCreateBroadcastDay('1926-07-19', 'wcrn');
		const broadcastWallMs = performance.now() - broadcastStart;

		expect(day.id).toBe('1926-07-19');
		expect(jsonPutFinished).toBe(false);
		expect(broadcastWallMs).toBeLessThan(JSON_PUT_DELAY_MS);

		// 2. Cold resolveTtsAudio with 450ms remote audio put()
		const firstMain = listTtsRequestsForDay(buildDeterministicBroadcast('1926-07-19', sampleFacts, 'wcrn')).find(
			(r) => r.part === 'main'
		)!;

		const ttsStart = performance.now();
		const ttsResult = await resolveTtsAudio(firstMain, { day });
		const ttsWallMs = performance.now() - ttsStart;

		expect(ttsResult.ok).toBe(true);
		if (ttsResult.ok) {
			expect(ttsResult.fromCache).toBe(false);
			expect(Array.from(ttsResult.bytes!)).toEqual([0x49, 0x44, 0x33, 0x04]);
		}
		expect(audioPutFinished).toBe(false);
		expect(ttsWallMs).toBeLessThan(AUDIO_PUT_DELAY_MS);
		expect(mocks.waitUntil).toHaveBeenCalledTimes(2);

		// Flushing waits for both delayed uploads to complete
		await flushPendingBlobWrites();
		expect(jsonPutFinished).toBe(true);
		expect(audioPutFinished).toBe(true);

		console.info(
			'[benchmark:cold-blob-writes]',
			JSON.stringify({
				jsonPutDelayMs: JSON_PUT_DELAY_MS,
				coldBroadcastWallMs: Number(broadcastWallMs.toFixed(2)),
				audioPutDelayMs: AUDIO_PUT_DELAY_MS,
				coldTtsWallMs: Number(ttsWallMs.toFixed(2))
			})
		);
	});
});
