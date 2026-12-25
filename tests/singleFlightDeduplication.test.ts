import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockEnv, blobMocks, serviceSpies } = vi.hoisted(() => {
	class MockBlobNotFoundError extends Error {
		constructor() {
			super('Vercel Blob: The requested blob does not exist');
			this.name = 'BlobNotFoundError';
		}
	}

	return {
		mockEnv: {} as Record<string, string | undefined>,
		blobMocks: {
			BlobNotFoundError: MockBlobNotFoundError,
			get: vi.fn(),
			head: vi.fn(),
			list: vi.fn(),
			put: vi.fn()
		},
		serviceSpies: {
			ingestHistoricalFacts: null as null | ReturnType<typeof vi.fn>,
			generateBroadcastDay: null as null | ReturnType<typeof vi.fn>,
			realIngest: null as null | ((isoDate: string) => Promise<unknown>),
			realGenerate: null as null | ((...args: unknown[]) => Promise<unknown>)
		}
	};
});

vi.mock('$env/dynamic/private', () => ({
	env: mockEnv
}));

vi.mock('@vercel/blob', () => ({
	BlobNotFoundError: blobMocks.BlobNotFoundError,
	get: blobMocks.get,
	head: blobMocks.head,
	list: blobMocks.list,
	put: blobMocks.put
}));

vi.mock('../src/lib/server/history/ingest', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../src/lib/server/history/ingest')>();
	serviceSpies.realIngest = actual.ingestHistoricalFacts as (isoDate: string) => Promise<unknown>;
	serviceSpies.ingestHistoricalFacts = vi.fn(actual.ingestHistoricalFacts);
	return {
		...actual,
		ingestHistoricalFacts: serviceSpies.ingestHistoricalFacts
	};
});

vi.mock('../src/lib/server/llm/scriptGenerator', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../src/lib/server/llm/scriptGenerator')>();
	serviceSpies.realGenerate = actual.generateBroadcastDay as (...args: unknown[]) => Promise<unknown>;
	serviceSpies.generateBroadcastDay = vi.fn(actual.generateBroadcastDay);
	return {
		...actual,
		generateBroadcastDay: serviceSpies.generateBroadcastDay
	};
});

import { getOrCreateBroadcastDay } from '../src/lib/server/broadcastService';
import {
	clearMemoryCaches,
	getCachedAudio,
	getCachedJson,
	getOrLoadCachedJson
} from '../src/lib/server/cache/blobCache';
import { ingestHistoricalFacts } from '../src/lib/server/history/ingest';
import type { StationId } from '../src/lib/types/broadcast';

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
	return new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(bytes);
			controller.close();
		}
	});
}

const MONTH_NOV_1926_WIKITEXT = `
==November 17, 1926 (Wednesday)==
*Aviation engineers inspected transcontinental airway beacons near [[Cleveland]].

==November 18, 1926 (Thursday)==
*Steamship schedules adjusted across [[North_Atlantic]] shipping lanes.

==November 19, 1926 (Friday)==
*Nine people were killed in a railway accident in [[Yorkshire]] near Parkgate.
*The [[Paramount_Theatre]] opened its grand auditorium in New York City.
*Wireless delegates met in [[Geneva]] to discuss European frequency allocations.
*Financial houses expanded telegraph tickers across [[Wall_Street]].

==November 20, 1926 (Saturday)==
*British broadcasters tested medium-wave relay masts in [[London]].
*Railroad officials opened a new freight depot in [[Chicago]].
*Aeronautics inspectors reviewed night mail routes over [[Pittsburgh]].
*Maritime authorities issued gale warnings along [[Cape_Cod]].
`;

const YEAR_RADIO_1926_WIKITEXT = `
==Events==
* November 15 – The National Broadcasting Company launches its coast-to-coast network from New York.
* November 20 – Engineers test short-wave relay transmissions across the Atlantic.
`;

const YEAR_US_1926_WIKITEXT = `
==Events==
* November 11 – U.S. Route 66 is formally numbered across eight states from Chicago to Los Angeles.
* November 19 – Federal commerce officials publish autumn industrial output totals.
`;

const EU_DAY_WIKITEXT = `
== Ereignisse ==
* 1926: European delegates convene in Berlin to coordinate continental telegraph rates.
== Événements ==
* 1926: French wireless engineers demonstrate long-wave reception in Paris.
== Gebeurtenissen ==
* 1926: Dutch maritime radio stations begin regular North Sea weather bulletins.
`;

interface MockInfra {
	blobStore: Map<string, Uint8Array>;
	blobGetsByKey: Map<string, number>;
	blobPutsByKey: Map<string, number>;
	httpCallsByUrl: Map<string, number>;
	totalBlobGets: () => number;
	totalBlobPuts: () => number;
	totalHttpCalls: () => number;
}

function setupMockInfra(asyncDelayMs = 8): MockInfra {
	const blobStore = new Map<string, Uint8Array>();
	const blobGetsByKey = new Map<string, number>();
	const blobPutsByKey = new Map<string, number>();
	const httpCallsByUrl = new Map<string, number>();

	blobMocks.get.mockImplementation(async (key: string) => {
		blobGetsByKey.set(key, (blobGetsByKey.get(key) ?? 0) + 1);
		await delay(asyncDelayMs);
		const stored = blobStore.get(key);
		if (!stored) {
			throw new blobMocks.BlobNotFoundError();
		}
		return {
			statusCode: 200,
			stream: makeStream(stored)
		};
	});

	blobMocks.put.mockImplementation(async (key: string, body: string | Buffer) => {
		blobPutsByKey.set(key, (blobPutsByKey.get(key) ?? 0) + 1);
		await delay(asyncDelayMs);
		const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : new Uint8Array(body);
		blobStore.set(key, bytes);
		return { url: `https://blob.example/${key}` };
	});

	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: string | URL) => {
			const url = String(input);
			httpCallsByUrl.set(url, (httpCallsByUrl.get(url) ?? 0) + 1);
			await delay(asyncDelayMs);

			if (url.includes('/w/api.php')) {
				const parsed = new URL(url);
				const page = parsed.searchParams.get('page') ?? '';
				let wikitext = EU_DAY_WIKITEXT;
				if (page === 'November_1926') wikitext = MONTH_NOV_1926_WIKITEXT;
				else if (page === '1926_in_radio') wikitext = YEAR_RADIO_1926_WIKITEXT;
				else if (page === '1926_in_the_United_States') wikitext = YEAR_US_1926_WIKITEXT;
				return {
					ok: true,
					status: 200,
					json: async () => ({ parse: { wikitext: { '*': wikitext } } })
				};
			}

			if (url.includes('/api/rest_v1/page/summary/')) {
				const title = decodeURIComponent(url.split('/page/summary/')[1] ?? 'Topic');
				return {
					ok: true,
					status: 200,
					json: async () => ({
						type: 'standard',
						extract: `${title.replace(/_/g, ' ')} was a prominent historical subject covered extensively by 1926 wire dispatches.`
					})
				};
			}

			if (url.includes('api.wikimedia.org/feed/v1/wikipedia/en/onthisday/all/')) {
				return {
					ok: true,
					status: 200,
					json: async () => ({
						events: [
							{
								year: 1926,
								text: `On this day in 1926 (${url.slice(-5)}), international wire services filed dispatches.`,
								pages: [
									{
										title: 'Associated_Press',
										description: 'News agency',
										extract: 'The Associated Press is an American not-for-profit news agency.'
									}
								]
							}
						]
					})
				};
			}

			return {
				ok: false,
				status: 404,
				json: async () => ({})
			};
		})
	);

	return {
		blobStore,
		blobGetsByKey,
		blobPutsByKey,
		httpCallsByUrl,
		totalBlobGets: () => Array.from(blobGetsByKey.values()).reduce((a, b) => a + b, 0),
		totalBlobPuts: () => Array.from(blobPutsByKey.values()).reduce((a, b) => a + b, 0),
		totalHttpCalls: () => Array.from(httpCallsByUrl.values()).reduce((a, b) => a + b, 0)
	};
}

describe('single-flight deduplication across cache and broadcast layers', () => {
	beforeEach(() => {
		clearMemoryCaches();
		blobMocks.get.mockReset();
		blobMocks.head.mockReset();
		blobMocks.list.mockReset();
		blobMocks.put.mockReset();
		mockEnv.BLOB_READ_WRITE_TOKEN = 'test-rw-token';
		delete mockEnv.DEEPSEEK_API_KEY;
		delete mockEnv.GEMINI_API_KEY;
		serviceSpies.ingestHistoricalFacts?.mockClear();
		serviceSpies.generateBroadcastDay?.mockClear();
	});

	afterEach(() => {
		delete mockEnv.BLOB_READ_WRITE_TOKEN;
		vi.unstubAllGlobals();
	});

	it('coalesces 5 concurrent cold getOrCreateBroadcastDay calls for the same (date, station)', async () => {
		const infra = setupMockInfra(10);

		const results = await Promise.all(
			Array.from({ length: 5 }, () => getOrCreateBroadcastDay('1926-11-19', 'wcrn'))
		);

		expect(results).toHaveLength(5);
		for (const day of results) {
			expect(day.id).toBe('1926-11-19');
			expect(day.stationId).toBe('wcrn');
		}

		const broadcastKey = 'broadcasts/wcrn/1926-11-19.v3.json';
		console.log(
			'[benchmark:5x-identical]',
			JSON.stringify({
				broadcastBlobGets: infra.blobGetsByKey.get(broadcastKey) ?? 0,
				broadcastBlobPuts: infra.blobPutsByKey.get(broadcastKey) ?? 0,
				ingestCalls: serviceSpies.ingestHistoricalFacts?.mock.calls.length ?? 0,
				generateCalls: serviceSpies.generateBroadcastDay?.mock.calls.length ?? 0,
				totalHttpCalls: infra.totalHttpCalls()
			})
		);

		expect(infra.blobGetsByKey.get(broadcastKey)).toBe(1);
		expect(infra.blobPutsByKey.get(broadcastKey)).toBe(1);
		expect(serviceSpies.ingestHistoricalFacts).toHaveBeenCalledTimes(1);
		expect(serviceSpies.generateBroadcastDay).toHaveBeenCalledTimes(1);
	});

	it('coalesces a cold 2-date x 3-station same-month cron run to <= 19 HTTP calls and 1 fetch per shared key', async () => {
		const infra = setupMockInfra(10);
		const dates = ['1926-11-19', '1926-11-20'];
		const stations: StationId[] = ['wcrn', 'wgn', '2lo'];

		const results = await Promise.all(
			dates.flatMap((date) => stations.map((station) => getOrCreateBroadcastDay(date, station)))
		);

		expect(results).toHaveLength(6);

		const onThisDayCalls = Array.from(infra.httpCallsByUrl.entries())
			.filter(([url]) => url.includes('/onthisday/all/'))
			.reduce((sum, [, count]) => sum + count, 0);
		const monthHttpCalls = Array.from(infra.httpCallsByUrl.entries())
			.filter(([url]) => url.includes('page=November_1926'))
			.reduce((sum, [, count]) => sum + count, 0);
		const radioYearHttpCalls = Array.from(infra.httpCallsByUrl.entries())
			.filter(([url]) => url.includes('page=1926_in_radio'))
			.reduce((sum, [, count]) => sum + count, 0);
		const usYearHttpCalls = Array.from(infra.httpCallsByUrl.entries())
			.filter(([url]) => url.includes('page=1926_in_the_United_States'))
			.reduce((sum, [, count]) => sum + count, 0);

		console.log(
			'[benchmark:6-pair-cold-cron]',
			JSON.stringify({
				totalHttpCalls: infra.totalHttpCalls(),
				totalBlobGets: infra.totalBlobGets(),
				totalBlobPuts: infra.totalBlobPuts(),
				onThisDayCalls,
				monthHttpCalls,
				radioYearHttpCalls,
				usYearHttpCalls,
				monthBlobPuts: infra.blobPutsByKey.get('wiki-month/1926-11.json') ?? 0,
				radioYearBlobPuts: infra.blobPutsByKey.get('wiki-year/1926_in_radio.json') ?? 0,
				usYearBlobPuts: infra.blobPutsByKey.get('wiki-year/1926_in_the_United_States.json') ?? 0
			})
		);

		expect(onThisDayCalls).toBe(2);
		expect(monthHttpCalls).toBe(1);
		expect(radioYearHttpCalls).toBe(1);
		expect(usYearHttpCalls).toBe(1);
		expect(infra.blobPutsByKey.get('wiki-month/1926-11.json')).toBe(1);
		expect(infra.blobPutsByKey.get('wiki-year/1926_in_radio.json')).toBe(1);
		expect(infra.blobPutsByKey.get('wiki-year/1926_in_the_United_States.json')).toBe(1);
		expect(infra.totalHttpCalls()).toBeLessThanOrEqual(19);
	});

	it('coalesces concurrent getCachedJson and getCachedAudio reads per key', async () => {
		const infra = setupMockInfra(10);
		infra.blobStore.set('json/shared.json', new TextEncoder().encode(JSON.stringify({ ok: true })));
		infra.blobStore.set('tts/shared.mp3', new Uint8Array([1, 2, 3, 4]));

		const jsonResults = await Promise.all(
			Array.from({ length: 4 }, () => getCachedJson<{ ok: boolean }>('json/shared.json'))
		);
		const audioResults = await Promise.all(
			Array.from({ length: 4 }, () => getCachedAudio('tts/shared.mp3'))
		);

		expect(jsonResults).toEqual([{ ok: true }, { ok: true }, { ok: true }, { ok: true }]);
		expect(audioResults.every((b) => b && b.byteLength === 4)).toBe(true);
		expect(infra.blobGetsByKey.get('json/shared.json')).toBe(1);
		expect(infra.blobGetsByKey.get('tts/shared.mp3')).toBe(1);
	});

	it('coalesces concurrent ingestHistoricalFacts calls for the same date and returns defensive copies', async () => {
		const infra = setupMockInfra(10);

		const [a, b, c] = await Promise.all([
			ingestHistoricalFacts('1926-11-19'),
			ingestHistoricalFacts('1926-11-19'),
			ingestHistoricalFacts('1926-11-19')
		]);

		expect(a.length).toBeGreaterThan(0);
		expect(b).toEqual(a);
		expect(c).toEqual(a);

		// Mutating one caller's result must not affect others
		a[0].text = 'MUTATED';
		expect(b[0].text).not.toBe('MUTATED');
		expect(c[0].text).not.toBe('MUTATED');

		const onThisDayCalls = Array.from(infra.httpCallsByUrl.entries())
			.filter(([url]) => url.includes('/onthisday/all/'))
			.reduce((sum, [, count]) => sum + count, 0);
		expect(onThisDayCalls).toBe(1);
	});

	it('coalesces getOrLoadCachedJson cold misses across Blob read, loader, and Blob write', async () => {
		const infra = setupMockInfra(10);
		const loader = vi.fn(async () => {
			await delay(10);
			return { wikitext: '== November 19, 1926 ==' };
		});

		const results = await Promise.all(
			Array.from({ length: 6 }, () =>
				getOrLoadCachedJson<{ wikitext: string }>('wiki-month/1926-11.json', loader)
			)
		);

		expect(results).toHaveLength(6);
		for (const item of results) {
			expect(item).toEqual({ wikitext: '== November 19, 1926 ==' });
		}
		expect(loader).toHaveBeenCalledTimes(1);
		expect(infra.blobGetsByKey.get('wiki-month/1926-11.json')).toBe(1);
		expect(infra.blobPutsByKey.get('wiki-month/1926-11.json')).toBe(1);
	});

	it('never caches null or rejected promises in getOrLoadCachedJson and retries cleanly', async () => {
		const infra = setupMockInfra(5);

		// 1. Null loader result must not be cached in memory or Blob
		const nullLoader = vi.fn(async () => null);
		const firstNull = await getOrLoadCachedJson<{ wikitext: string }>('wiki-month/1926-12.json', nullLoader);
		const secondNull = await getOrLoadCachedJson<{ wikitext: string }>('wiki-month/1926-12.json', nullLoader);
		expect(firstNull).toBeNull();
		expect(secondNull).toBeNull();
		expect(nullLoader).toHaveBeenCalledTimes(2);
		expect(infra.blobPutsByKey.get('wiki-month/1926-12.json')).toBeUndefined();

		// 2. Rejected loader removes in-flight entry so subsequent call retries and succeeds
		let attempt = 0;
		const flakyLoader = vi.fn(async () => {
			attempt += 1;
			await delay(5);
			if (attempt === 1) {
				throw new Error('Upstream Wikipedia 503');
			}
			return { wikitext: 'recovered payload' };
		});

		await expect(
			Promise.all([
				getOrLoadCachedJson<{ wikitext: string }>('wiki-month/1926-10.json', flakyLoader),
				getOrLoadCachedJson<{ wikitext: string }>('wiki-month/1926-10.json', flakyLoader)
			])
		).rejects.toThrow('Upstream Wikipedia 503');
		expect(flakyLoader).toHaveBeenCalledTimes(1);

		const recovered = await getOrLoadCachedJson<{ wikitext: string }>('wiki-month/1926-10.json', flakyLoader);
		expect(recovered).toEqual({ wikitext: 'recovered payload' });
		expect(flakyLoader).toHaveBeenCalledTimes(2);
		expect(infra.blobPutsByKey.get('wiki-month/1926-10.json')).toBe(1);
	});

	it('cleans up in-flight maps after Blob errors and broadcast generation failures so retries succeed', async () => {
		const infra = setupMockInfra(5);

		// Transient Blob error on getCachedJson -> returns null and cleans up in-flight entry
		blobMocks.get.mockRejectedValueOnce(new Error('Transient Blob network error'));
		const failedRead = await getCachedJson<{ ok: boolean }>('json/retry-key.json');
		expect(failedRead).toBeNull();

		infra.blobStore.set('json/retry-key.json', new TextEncoder().encode(JSON.stringify({ ok: true })));
		const retriedRead = await getCachedJson<{ ok: boolean }>('json/retry-key.json');
		expect(retriedRead).toEqual({ ok: true });

		// Transient broadcast generation failure -> removes inFlightBroadcasts entry so next call succeeds
		serviceSpies.generateBroadcastDay!.mockRejectedValueOnce(new Error('Temporary script generator failure'));
		await expect(getOrCreateBroadcastDay('1926-11-19', 'wcrn')).rejects.toThrow(
			'Temporary script generator failure'
		);

		const recoveredBroadcast = await getOrCreateBroadcastDay('1926-11-19', 'wcrn');
		expect(recoveredBroadcast.id).toBe('1926-11-19');
		expect(recoveredBroadcast.stationId).toBe('wcrn');
	});
});
