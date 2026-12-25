import { performance } from 'node:perf_hooks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { cacheStore, getCachedJsonMock, setCachedJsonMock, cleanWikitextSpy } = vi.hoisted(() => {
	const store = new Map<string, string>();
	return {
		cacheStore: store,
		getCachedJsonMock: vi.fn(async <T>(key: string): Promise<T | null> => {
			const raw = store.get(key);
			return raw !== undefined ? (JSON.parse(raw) as T) : null;
		}),
		setCachedJsonMock: vi.fn(async <T>(key: string, value: T): Promise<void> => {
			store.set(key, JSON.stringify(value));
		}),
		cleanWikitextSpy: vi.fn()
	};
});

vi.mock('$lib/server/cache/blobCache', () => ({
	getCachedJson: getCachedJsonMock,
	setCachedJson: setCachedJsonMock
}));

vi.mock('../src/lib/server/history/wikiChronicle', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../src/lib/server/history/wikiChronicle')>();
	cleanWikitextSpy.mockImplementation(actual.cleanWikitext);
	return {
		...actual,
		cleanWikitext: cleanWikitextSpy
	};
});

import {
	fetchEuropeanFacts,
	parseYearBullets
} from '../src/lib/server/history/europeanSources';
import {
	extractMatchingItems,
	fetchWikimediaOnThisDay
} from '../src/lib/server/history/wikimedia';
import {
	extractMonthBulletsFromYearPage,
	fetchWikiYearContext
} from '../src/lib/server/history/wikiYearContext';

function makeWikimediaFeedFixture() {
	return {
		selected: [
			{
				year: 1926,
				text: 'The National Broadcasting Company begins coast-to-coast radio broadcasting.',
				pages: [
					{
						title: 'NBC',
						description: 'American radio network',
						extract: 'NBC was founded by RCA and launched its inaugural network broadcast in November 1926.',
						content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/NBC' } }
					}
				]
			},
			{
				year: 1889,
				text: 'Out-of-window nineteenth century event that should not be cached.',
				pages: [{ title: 'Brazil', extract: 'Out of window.' }]
			}
		],
		events: [
			{
				year: 1926,
				text: 'The National Broadcasting Company begins coast-to-coast radio broadcasting.', // duplicate of selected
				pages: [{ title: 'NBC' }]
			},
			{
				year: 1927,
				text: 'Leon Trotsky is expelled from the Soviet Communist Party.',
				pages: [
					{
						title: 'Leon_Trotsky',
						description: 'Russian revolutionary',
						extract: 'Leon Trotsky was a Marxist revolutionary and politician.',
						content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Leon_Trotsky' } }
					}
				]
			},
			{
				year: 1969,
				text: 'Out-of-window modern event that must not be cached.',
				pages: [{ title: 'Apollo_12', extract: 'Modern event.' }]
			}
		],
		births: [
			{
				year: 1926,
				text: 'Alfredo Rossi, Italian composer and conductor.',
				pages: [{ title: 'Alfredo_Rossi' }]
			},
			{
				year: 1927,
				text: 'Bill Nottingham, American jazz trumpeter.',
				pages: [{ title: 'Bill_Nottingham' }]
			}
		],
		deaths: [
			{
				year: 1926,
				text: 'Hiram Abrams, American film executive.',
				pages: [{ title: 'Hiram_Abrams', description: 'Film executive' }]
			},
			{
				year: 1940,
				text: 'Out-of-window 1940 death that must not be cached.',
				pages: [{ title: 'Out_Of_Range' }]
			}
		]
	};
}

function makeEuropeanFixtures(): Record<string, string> {
	return {
		'de.wikipedia.org': [
			'== Ereignisse ==',
			'* 1880: Früheres Ereignis außerhalb des Fensters in [[München]].',
			'* 1926: Die [[National Broadcasting Company|NBC]] nimmt in [[New York City]] den Sendebetrieb auf.<ref>{{cite news|title=NBC}}</ref>',
			'* 1927: In [[Berlin]] wird ein neuer [[Rundfunk]]-Sender eröffnet.',
			'* 1955: Modernes Ereignis außerhalb des Fensters.',
			'== Geboren ==',
			'* 1926: [[Helmut Fischer]], deutscher Schauspieler',
			'* 1927: [[Gregor Breinburg]], niederländischer Musiker',
			'== Gestorben ==',
			'* 1926: [[Lafayette Young]], US-amerikanischer Politiker',
			'* 1927: [[Adolf Joffe]], sowjetischer Diplomat'
		].join('\n'),
		'fr.wikipedia.org': [
			'== Événements ==',
			'* 1926 : Ouverture de la première liaison radiophonique transatlantique à [[Paris]].',
			'* 1927 : Inauguration du nouveau pont ferroviaire près de [[Lyon]].',
			'== Naissances ==',
			'* 1926 : [[François Craenhals]], auteur belge de bande dessinée.',
			'== Décès ==',
			'* 1927 : [[Adolf Joffé]], diplomate et homme politique.'
		].join('\n'),
		'nl.wikipedia.org': [
			'== Gebeurtenissen ==',
			'* 1926 - In [[Amsterdam]] opent een grote [[radio]]-tentoonstelling.',
			'* 1927 - De nieuwe spoorlijn tussen [[Rotterdam]] en [[Utrecht]] wordt geopend.',
			'== Geboren ==',
			'* 1927 - [[Willem van der Meer]], Nederlands journalist.',
			'== Overleden ==',
			'* 1926 - [[Pieter Hendrik Schoute]], Nederlands wiskundige.'
		].join('\n')
	};
}

function makeYearContextFixtures(): Record<string, string> {
	return {
		'1926_in_radio': [
			'== Events ==',
			'* November 15 – The [[National Broadcasting Company]] launches its network with a gala broadcast from the [[Waldorf-Astoria]].<ref>{{cite web|title=NBC}}</ref>',
			'* November 20 – Experimental short-wave transmissions from [[Schenectady, New York|Schenectady]] reach stations across Europe.',
			'* December 1 – The [[BBC]] announces plans for its Royal Charter taking effect in the new year.',
			'* December 14 – High-power commercial transmitters begin evening concert relays from [[Chicago]].'
		].join('\n'),
		'1926_in_the_United_States': [
			'== Events ==',
			'* November 11 – The [[U.S. Route 66]] federal highway designation is formally adopted by highway officials.',
			'* November 15 – [[NBC]] broadcasts its inaugural coast-to-coast radio program across twenty-four stations.',
			'* December 4 – Winter gales disrupt shipping lanes along the [[Great Lakes]] and North Atlantic coast.',
			'* December 18 – Congressional committees convene in [[Washington, D.C.]] to review aviation mail contracts.'
		].join('\n')
	};
}

describe('Compact parsed source indexes', () => {
	beforeEach(() => {
		cacheStore.clear();
		getCachedJsonMock.mockClear();
		setCachedJsonMock.mockClear();
		cleanWikitextSpy.mockClear();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('caches Wikimedia On This Day under wiki-onthisday/v1/{mm}-{dd}.json across years with zero repeat fetches', async () => {
		const feed = makeWikimediaFeedFixture();
		const mockFetch = vi.fn(async () => ({
			ok: true,
			status: 200,
			json: async () => feed
		}));
		vi.stubGlobal('fetch', mockFetch);

		const facts1926 = await fetchWikimediaOnThisDay('1926-11-15');
		const facts1927 = await fetchWikimediaOnThisDay('1927-11-15');

		expect(mockFetch).toHaveBeenCalledTimes(1);
		expect(cacheStore.has('wiki-onthisday/v1/11-15.json')).toBe(true);

		const cachedIndex = JSON.parse(cacheStore.get('wiki-onthisday/v1/11-15.json')!);
		expect(Object.keys(cachedIndex).sort()).toEqual(['1926', '1927']);
		expect(cachedIndex['1889']).toBeUndefined();
		expect(cachedIndex['1940']).toBeUndefined();
		expect(cachedIndex['1969']).toBeUndefined();

		// Exact equivalence with extractMatchingItems(...).slice(0, 8)
		expect(facts1926).toEqual(extractMatchingItems(feed, 1926, '1926-11-15').slice(0, 8));
		expect(facts1927).toEqual(extractMatchingItems(feed, 1927, '1927-11-15').slice(0, 8));
	});

	it('caps Wikimedia cached facts at 8 per year and skips out-of-window dates', async () => {
		const feed = {
			events: Array.from({ length: 12 }, (_, idx) => ({
				year: 1926,
				text: `Historical event #${idx + 1} on November 15, 1926.`,
				pages: [{ title: `Event_${idx + 1}` }]
			}))
		};
		const mockFetch = vi.fn(async () => ({
			ok: true,
			status: 200,
			json: async () => feed
		}));
		vi.stubGlobal('fetch', mockFetch);

		expect(await fetchWikimediaOnThisDay('1899-11-15')).toEqual([]);
		expect(await fetchWikimediaOnThisDay('1940-11-15')).toEqual([]);
		expect(mockFetch).not.toHaveBeenCalled();

		const facts = await fetchWikimediaOnThisDay('1926-11-15');
		expect(facts).toHaveLength(8);
		const cachedIndex = JSON.parse(cacheStore.get('wiki-onthisday/v1/11-15.json')!);
		expect(cachedIndex['1926']).toHaveLength(8);
	});

	it('does not cache Wikimedia errors or timeouts and retries on subsequent request', async () => {
		const feed = makeWikimediaFeedFixture();
		const mockFetch = vi
			.fn()
			.mockRejectedValueOnce(new DOMException('Timeout', 'TimeoutError'))
			.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) })
			.mockResolvedValueOnce({ ok: true, status: 200, json: async () => feed });
		vi.stubGlobal('fetch', mockFetch);

		expect(await fetchWikimediaOnThisDay('1926-11-15')).toEqual([]);
		expect(cacheStore.size).toBe(0);

		expect(await fetchWikimediaOnThisDay('1926-11-15')).toEqual([]);
		expect(cacheStore.size).toBe(0);

		const facts = await fetchWikimediaOnThisDay('1926-11-15');
		expect(facts.length).toBeGreaterThan(0);
		expect(mockFetch).toHaveBeenCalledTimes(3);
		expect(cacheStore.has('wiki-onthisday/v1/11-15.json')).toBe(true);
	});

	it('re-keys European day pages to wiki-day-eu/v2/{lang}/{mm}-{dd}.json, stores no raw wikitext, and skips cleanWikitext on cache hits', async () => {
		const fixtures = makeEuropeanFixtures();
		const mockFetch = vi.fn(async (input: string | URL) => {
			const urlStr = String(input);
			const host = Object.keys(fixtures).find((h) => urlStr.includes(h));
			if (!host) return { ok: false, status: 404, json: async () => ({}) };
			return {
				ok: true,
				status: 200,
				json: async () => ({ parse: { wikitext: { '*': fixtures[host] } } })
			};
		});
		vi.stubGlobal('fetch', mockFetch);

		const facts1926 = await fetchEuropeanFacts('1926-11-15');
		expect(mockFetch).toHaveBeenCalledTimes(3);
		expect(cleanWikitextSpy).toHaveBeenCalled();

		// Regression guard: only v2 MM-DD keys must be written, never year-specific keys
		const storedKeys = Array.from(cacheStore.keys()).sort();
		expect(storedKeys).toEqual([
			'wiki-day-eu/v2/de/11-15.json',
			'wiki-day-eu/v2/fr/11-15.json',
			'wiki-day-eu/v2/nl/11-15.json'
		]);
		for (const key of storedKeys) {
			expect(key).not.toMatch(/1926-11-15/);
			const rawJson = cacheStore.get(key)!;
			const parsed = JSON.parse(rawJson);
			expect(parsed.wikitext).toBeUndefined();
			expect(rawJson).not.toContain('[[');
			expect(rawJson).not.toContain('{{');
			expect(rawJson).not.toContain('<ref');
			expect(parsed['1880']).toBeUndefined();
			expect(parsed['1955']).toBeUndefined();
		}

		// Warm hit for a different year on the same MM-DD: zero upstream fetches and zero cleanWikitext calls
		cleanWikitextSpy.mockClear();
		const facts1927 = await fetchEuropeanFacts('1927-11-15');
		expect(mockFetch).toHaveBeenCalledTimes(3);
		expect(cleanWikitextSpy).not.toHaveBeenCalled();

		expect(facts1926.length).toBeGreaterThan(0);
		expect(facts1927.length).toBeGreaterThan(0);
		expect(facts1926.every((f) => f.year === 1926 && f.date === '1926-11-15')).toBe(true);
		expect(facts1927.every((f) => f.year === 1927 && f.date === '1927-11-15')).toBe(true);

		// Verify exact text parity with parseYearBullets for German events in 1926
		const deEventSection = fixtures['de.wikipedia.org'].split('== Geboren ==')[0];
		const expectedDeEvents = parseYearBullets(deEventSection, 1926, 'event').slice(0, 6);
		const actualDeEvents = facts1926
			.filter((f) => f.source.url?.includes('de.wikipedia.org') && f.kind === 'event')
			.map((f) => f.text);
		expect(actualDeEvents).toEqual(expectedDeEvents);
	});

	it('does not cache failed European language fetches and retries only the failed language', async () => {
		const fixtures = makeEuropeanFixtures();
		let failFrench = true;

		const mockFetch = vi.fn(async (input: string | URL) => {
			const urlStr = String(input);
			if (urlStr.includes('fr.wikipedia.org') && failFrench) {
				return { ok: false, status: 503, json: async () => ({}) };
			}
			const host = Object.keys(fixtures).find((h) => urlStr.includes(h));
			if (!host) return { ok: false, status: 404, json: async () => ({}) };
			return {
				ok: true,
				status: 200,
				json: async () => ({ parse: { wikitext: { '*': fixtures[host] } } })
			};
		});
		vi.stubGlobal('fetch', mockFetch);

		const first = await fetchEuropeanFacts('1926-11-15');
		expect(first.some((f) => f.source.url?.includes('de.wikipedia.org'))).toBe(true);
		expect(first.some((f) => f.source.url?.includes('fr.wikipedia.org'))).toBe(false);
		expect(cacheStore.has('wiki-day-eu/v2/de/11-15.json')).toBe(true);
		expect(cacheStore.has('wiki-day-eu/v2/nl/11-15.json')).toBe(true);
		expect(cacheStore.has('wiki-day-eu/v2/fr/11-15.json')).toBe(false);

		failFrench = false;
		const second = await fetchEuropeanFacts('1927-11-15');
		// 3 calls on first run + only 1 retry for French on second run
		expect(mockFetch).toHaveBeenCalledTimes(4);
		expect(second.some((f) => f.source.url?.includes('fr.wikipedia.org'))).toBe(true);
		expect(cacheStore.has('wiki-day-eu/v2/fr/11-15.json')).toBe(true);
	});

	it('caches pre-parsed monthly bullets in wikiYearContext under wiki-year/v2/{year}_*.json with zero cleanWikitext on cache hits', async () => {
		const fixtures = makeYearContextFixtures();
		const mockFetch = vi.fn(async (input: string | URL) => {
			const urlStr = String(input);
			const page = Object.keys(fixtures).find((p) => urlStr.includes(p));
			if (!page) return { ok: false, status: 404, json: async () => ({}) };
			return {
				ok: true,
				status: 200,
				json: async () => ({ parse: { wikitext: { '*': fixtures[page] } } })
			};
		});
		vi.stubGlobal('fetch', mockFetch);

		const novFacts = await fetchWikiYearContext('1926-11-15');
		expect(mockFetch).toHaveBeenCalledTimes(2);
		expect(cleanWikitextSpy).toHaveBeenCalled();

		const storedKeys = Array.from(cacheStore.keys()).sort();
		expect(storedKeys).toEqual([
			'wiki-year/v2/1926_in_radio.json',
			'wiki-year/v2/1926_in_the_United_States.json'
		]);
		for (const key of storedKeys) {
			const rawJson = cacheStore.get(key)!;
			const parsed = JSON.parse(rawJson);
			expect(parsed.wikitext).toBeUndefined();
			expect(rawJson).not.toContain('[[');
			expect(rawJson).not.toContain('<ref');
			expect(parsed['11'].length).toBeGreaterThan(0);
			expect(parsed['12'].length).toBeGreaterThan(0);
		}

		// Warm hit for another month in the same cached year: zero fetches and zero cleanWikitext calls
		cleanWikitextSpy.mockClear();
		const decFacts = await fetchWikiYearContext('1926-12-01');
		expect(mockFetch).toHaveBeenCalledTimes(2);
		expect(cleanWikitextSpy).not.toHaveBeenCalled();

		// Exact equivalence with extractMonthBulletsFromYearPage
		const expectedNovRadio = extractMonthBulletsFromYearPage(
			fixtures['1926_in_radio'],
			1926,
			11,
			'1926-11-15',
			'1926 in Radio',
			'https://en.wikipedia.org/wiki/1926_in_radio'
		).map((f) => ({ ...f, category: 'culture' }));
		const expectedNovUs = extractMonthBulletsFromYearPage(
			fixtures['1926_in_the_United_States'],
			1926,
			11,
			'1926-11-15',
			'1926 in the United States',
			'https://en.wikipedia.org/wiki/1926_in_the_United_States'
		);
		expect(novFacts).toEqual([...expectedNovRadio, ...expectedNovUs].slice(0, 6));

		const expectedDecRadio = extractMonthBulletsFromYearPage(
			fixtures['1926_in_radio'],
			1926,
			12,
			'1926-12-01',
			'1926 in Radio',
			'https://en.wikipedia.org/wiki/1926_in_radio'
		).map((f) => ({ ...f, category: 'culture' }));
		const expectedDecUs = extractMonthBulletsFromYearPage(
			fixtures['1926_in_the_United_States'],
			1926,
			12,
			'1926-12-01',
			'1926 in the United States',
			'https://en.wikipedia.org/wiki/1926_in_the_United_States'
		);
		expect(decFacts).toEqual([...expectedDecRadio, ...expectedDecUs].slice(0, 6));
	});

	it('does not cache failed wikiYearContext upstream responses and retries later', async () => {
		const fixtures = makeYearContextFixtures();
		let failUs = true;

		const mockFetch = vi.fn(async (input: string | URL) => {
			const urlStr = String(input);
			if (urlStr.includes('1926_in_the_United_States') && failUs) {
				throw new DOMException('Timed out', 'TimeoutError');
			}
			const page = Object.keys(fixtures).find((p) => urlStr.includes(p));
			if (!page) return { ok: false, status: 404, json: async () => ({}) };
			return {
				ok: true,
				status: 200,
				json: async () => ({ parse: { wikitext: { '*': fixtures[page] } } })
			};
		});
		vi.stubGlobal('fetch', mockFetch);

		const first = await fetchWikiYearContext('1926-11-15');
		expect(first.length).toBe(2); // radio only
		expect(cacheStore.has('wiki-year/v2/1926_in_radio.json')).toBe(true);
		expect(cacheStore.has('wiki-year/v2/1926_in_the_United_States.json')).toBe(false);

		failUs = false;
		const second = await fetchWikiYearContext('1926-12-01');
		expect(mockFetch).toHaveBeenCalledTimes(3); // 2 initial + 1 retry for US page
		expect(second.length).toBe(4);
		expect(cacheStore.has('wiki-year/v2/1926_in_the_United_States.json')).toBe(true);
	});

	it('benchmarks cold raw parsing vs warm compact index lookup on realistic 1926-11-15 fixtures', async () => {
		// Build realistic multi-century 1926-11-15 fixtures matching production scale
		const wikimediaFeed = {
			selected: makeWikimediaFeedFixture().selected,
			events: Array.from({ length: 380 }, (_, idx) => {
				const y = 1640 + idx;
				return {
					year: y,
					text: `Historical event recorded on November 15, ${y} involving international treaties and broadcasting milestones.`,
					pages: [
						{
							title: `Historical_Topic_${y}`,
							description: `Encyclopedic entry for ${y}`,
							extract: `Detailed multi-sentence historical summary for event ${idx + 1} in year ${y}. `.repeat(6),
							content_urls: { desktop: { page: `https://en.wikipedia.org/wiki/Historical_Topic_${y}` } }
						}
					]
				};
			}),
			births: Array.from({ length: 20 }, (_, idx) => ({
				year: 1910 + idx,
				text: `Notable figure #${idx + 1} born on November 15, ${1910 + idx}.`,
				pages: [{ title: `Figure_${idx + 1}`, extract: 'Biographical summary text.'.repeat(4) }]
			})),
			deaths: Array.from({ length: 10 }, (_, idx) => ({
				year: 1920 + idx,
				text: `Notable figure #${idx + 1} died on November 15, ${1920 + idx}.`,
				pages: [{ title: `Obituary_${idx + 1}`, extract: 'Obituary summary text.'.repeat(4) }]
			}))
		};

		const buildLargeEuWikitext = (lang: string, eventHeading: string, birthHeading: string, deathHeading: string) => {
			const lines: string[] = [`== ${eventHeading} ==`];
			for (let y = 1500; y <= 2024; y++) {
				lines.push(
					`* ${y}: In [[City_${lang}_${y}|City ${y}]] wird ein Ereignis {{convert|120|km|mi}} dokumentiert.<ref>{{cite news|title=Report ${y}|work=Daily ${lang}}}</ref>`
				);
			}
			lines.push(`== ${birthHeading} ==`);
			for (let y = 1850; y <= 2000; y++) {
				lines.push(`* ${y}: [[Person_${lang}_${y}]], historischer Autor und Musiker.`);
			}
			lines.push(`== ${deathHeading} ==`);
			for (let y = 1850; y <= 2000; y++) {
				lines.push(`* ${y}: [[Scholar_${lang}_${y}]], bedeutender Wissenschaftler.`);
			}
			return lines.join('\n');
		};

		const euFixtures: Record<string, string> = {
			'de.wikipedia.org': buildLargeEuWikitext('de', 'Ereignisse', 'Geboren', 'Gestorben'),
			'fr.wikipedia.org': buildLargeEuWikitext('fr', 'Événements', 'Naissances', 'Décès'),
			'nl.wikipedia.org': buildLargeEuWikitext('nl', 'Gebeurtenissen', 'Geboren', 'Overleden')
		};

		const months = [
			'January', 'February', 'March', 'April', 'May', 'June',
			'July', 'August', 'September', 'October', 'November', 'December'
		];
		const buildLargeYearWikitext = (label: string) => {
			const lines: string[] = ['== Events =='];
			for (let i = 0; i < 360; i++) {
				const month = months[i % 12];
				const day = (i % 28) + 1;
				lines.push(
					`* ${month} ${day} – [[${label}_Event_${i}|${label} milestone ${i}]] expands {{convert|50|kW|hp}} across regional stations.<ref>{{cite news|title=Chronicle ${i}}}</ref>`
				);
			}
			return lines.join('\n');
		};

		const yearFixtures: Record<string, string> = {
			'1926_in_radio': buildLargeYearWikitext('Radio'),
			'1926_in_the_United_States': buildLargeYearWikitext('US')
		};

		// Measure baseline raw payload bytes (full Wikimedia JSON + raw wikitext blobs)
		const rawBaselineBytes =
			Buffer.byteLength(JSON.stringify(wikimediaFeed), 'utf8') +
			Object.values(euFixtures).reduce((sum, w) => sum + Buffer.byteLength(JSON.stringify({ wikitext: w }), 'utf8'), 0) +
			Object.values(yearFixtures).reduce((sum, w) => sum + Buffer.byteLength(JSON.stringify({ wikitext: w }), 'utf8'), 0);

		const mockFetch = vi.fn(async (input: string | URL) => {
			const urlStr = String(input);
			if (urlStr.includes('api.wikimedia.org')) {
				return { ok: true, status: 200, json: async () => wikimediaFeed };
			}
			const euHost = Object.keys(euFixtures).find((h) => urlStr.includes(h));
			if (euHost) {
				return { ok: true, status: 200, json: async () => ({ parse: { wikitext: { '*': euFixtures[euHost] } } }) };
			}
			const yearPage = Object.keys(yearFixtures).find((p) => urlStr.includes(p));
			if (yearPage) {
				return { ok: true, status: 200, json: async () => ({ parse: { wikitext: { '*': yearFixtures[yearPage] } } }) };
			}
			return { ok: false, status: 404, json: async () => ({}) };
		});
		vi.stubGlobal('fetch', mockFetch);

		// Populate compact caches with a single cold run for 1926-11-15
		await Promise.all([
			fetchWikimediaOnThisDay('1926-11-15'),
			fetchEuropeanFacts('1926-11-15'),
			fetchWikiYearContext('1926-11-15')
		]);
		expect(mockFetch).toHaveBeenCalledTimes(6);

		const compactCachedBytes = Array.from(cacheStore.values()).reduce(
			(sum, json) => sum + Buffer.byteLength(json, 'utf8'),
			0
		);

		const iterations = 25;

		// Measure baseline cold raw parsing time (re-scanning raw payloads every run)
		const rawStart = performance.now();
		for (let i = 0; i < iterations; i++) {
			extractMatchingItems(wikimediaFeed, 1926, '1926-11-15').slice(0, 8);
			for (const wikitext of Object.values(euFixtures)) {
				parseYearBullets(wikitext, 1926, 'event').slice(0, 6);
			}
			extractMonthBulletsFromYearPage(
				yearFixtures['1926_in_radio'],
				1926,
				11,
				'1926-11-15',
				'1926 in Radio',
				'https://en.wikipedia.org/wiki/1926_in_radio'
			);
			extractMonthBulletsFromYearPage(
				yearFixtures['1926_in_the_United_States'],
				1926,
				11,
				'1926-11-15',
				'1926 in the United States',
				'https://en.wikipedia.org/wiki/1926_in_the_United_States'
			);
		}
		const baselineParseMs = (performance.now() - rawStart) / iterations;

		// Measure warm compact index lookup time across 1927-11-15 (and 1926-12-01 for year context)
		cleanWikitextSpy.mockClear();
		const warmStart = performance.now();
		for (let i = 0; i < iterations; i++) {
			await Promise.all([
				fetchWikimediaOnThisDay('1927-11-15'),
				fetchEuropeanFacts('1927-11-15'),
				fetchWikiYearContext('1926-12-01')
			]);
		}
		const warmLookupMs = (performance.now() - warmStart) / iterations;

		// Zero additional upstream fetches and zero cleanWikitext calls during all warm lookups
		expect(mockFetch).toHaveBeenCalledTimes(6);
		expect(cleanWikitextSpy).not.toHaveBeenCalled();

		const byteReductionPct = Number((((rawBaselineBytes - compactCachedBytes) / rawBaselineBytes) * 100).toFixed(1));
		console.log(
			'[benchmark:1926-11-15-compact-indexes]',
			JSON.stringify({
				rawBaselineBytes,
				compactCachedBytes,
				byteReductionPct,
				baselineParseMs: Number(baselineParseMs.toFixed(3)),
				warmLookupMs: Number(warmLookupMs.toFixed(3)),
				cacheKeys: Array.from(cacheStore.keys()).sort()
			})
		);

		expect(compactCachedBytes).toBeLessThan(rawBaselineBytes * 0.25);
		expect(warmLookupMs).toBeLessThan(baselineParseMs);
	});
});
