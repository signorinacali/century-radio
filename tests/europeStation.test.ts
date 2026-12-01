import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizeStationId } from '../src/lib/server/broadcastService';
import { pickTrackForBroadcast } from '../src/lib/server/archive/great78';
import { parseYearBullets, fetchEuropeanFacts } from '../src/lib/server/history/europeanSources';
import { buildDeterministicBroadcast } from '../src/lib/server/llm/scriptGenerator';
import catalog from '../src/lib/data/music-catalog.json';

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
		},
		detailedContext: 'Opened as a grand 3,664-seat movie palace on Times Square.',
		pressCitations: [
			{
				newspaper: 'The New York Times',
				headline: 'Brilliant Opening at New Paramount',
				date: 'July 20, 1926',
				url: 'https://www.nytimes.com/'
			}
		]
	},
	{
		kind: 'death' as const,
		year: 1926,
		date: '1926-07-19',
		text: 'Clement Shorter, 69, British journalist and editor of The Sphere.',
		source: {
			provider: 'wikipedia' as const,
			title: 'Clement Shorter — July 19, 1926',
			originalDate: '1926-07-19'
		},
		category: 'obituary'
	}
];

describe('2LO London station', () => {
	it('normalizes the 2lo station id explicitly', () => {
		expect(normalizeStationId('2lo')).toBe('2lo');
		expect(normalizeStationId('wgn')).toBe('wgn');
		expect(normalizeStationId('wcrn')).toBe('wcrn');
		expect(normalizeStationId('other')).toBe('wcrn');
		expect(normalizeStationId(null)).toBe('wcrn');
	});

	it('builds an 18-segment 2LO broadcast with London identity and EU 78rpm picks', () => {
		const day = buildDeterministicBroadcast('1926-07-19', sampleFacts, '2lo');

		expect(day.stationId).toBe('2lo');
		expect(day.stationCallsign).toBe('2LO');
		expect(day.stationLocation).toBe('London, England');
		expect(day.targetFrequencyKHz).toBe(830);
		expect(day.segments.length).toBe(18);

		const signOn = day.segments.find((s) => s.type === 'STATION_ID')!;
		expect(signOn.scriptText).toContain('Postmaster General');
		expect(signOn.scriptText).toContain('830 kilocycles');

		const market = day.segments.find((s) => s.type === 'MARKET_REPORT')!;
		expect(market.title).toContain('London Stock Exchange');
		expect(market.scriptText).toContain('Stock Exchange');

		const weather = day.segments.find((s) => s.type === 'WEATHER_REPORT')!;
		expect(weather.scriptText).toContain('Meteorological Office');

		// All archive-backed segments must pick European pressings for 2LO
		const archiveSegs = day.segments.filter((s) => s.audio.sourceType === 'internet_archive');
		expect(archiveSegs.length).toBe(5);
		const euIds = new Set(catalog.filter((t) => t.region === 'eu').map((t) => t.identifier));
		for (const seg of archiveSegs) {
			expect(euIds.has(seg.audio.archiveId!)).toBe(true);
		}
	});

	it('prefers European tracks when preferredRegion is eu, US otherwise', () => {
		const euTrack = pickTrackForBroadcast(1926, ['jazz'], 'seed-2lo', undefined, undefined, 'eu');
		expect(euTrack.region).toBe('eu');
		const usTrack = pickTrackForBroadcast(1926, ['jazz'], 'seed-wcrn', undefined, undefined, 'us');
		expect(usTrack.region ?? 'us').toBe('us');
	});
});

describe('European day-page parsing', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('extracts only the target year from localized wikitext bullets', () => {
		const section = [
			'* 1925: [[Frederic Vester]], deutscher Biochemiker',
			'* 1926: [[Ivano Fontana]], italienischer Boxer\n',
			'** 1926: Ein weiteres Ereignis in [[Berlin]]',
			'* 1927: [[Angelo Sodano]], italienischer Geistlicher'
		].join('\n');

		const events = parseYearBullets(section, 1926, 'event');
		expect(events.length).toBe(2);
		expect(events[0]).toContain('Ivano Fontana');
		expect(events[0]).not.toContain('[[');
		expect(events.some((t) => t.includes('Berlin'))).toBe(true);
	});

	it('fetches and parses European facts for an exact 1926 date from de/fr/nl day pages', async () => {
		const fixtures: Record<string, string> = {
			'de.wikipedia.org': [
				'== Ereignisse ==',
				'* 1925: Früheres Ereignis in [[München]].',
				'* 1926: In [[Berlin]] wird eine neue Rundfunkstation in Betrieb genommen.',
				'== Geboren ==',
				'* 1926: [[Ivano Fontana]], italienischer Boxer'
			].join('\n'),
			'fr.wikipedia.org': [
				'== Événements ==',
				'* 1926 : Ouverture de la conférence économique internationale à [[Paris]].',
				'== Décès ==',
				'* 1926 : [[André Antoine]], homme de théâtre français.'
			].join('\n'),
			'nl.wikipedia.org': [
				'== Gebeurtenissen ==',
				'* 1926 - In [[Amsterdam]] opent een nieuwe tentoonstelling voor radio-ontvangers.'
			].join('\n')
		};

		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: string | URL) => {
				const urlStr = String(input);
				const host = Object.keys(fixtures).find((h) => urlStr.includes(h));
				if (!host) {
					return { ok: false, status: 404, json: async () => ({}) };
				}
				return {
					ok: true,
					status: 200,
					json: async () => ({ parse: { wikitext: { '*': fixtures[host] } } })
				};
			})
		);

		const facts = await fetchEuropeanFacts('1926-11-23');
		expect(facts.length).toBeGreaterThan(0);
		const langs = new Set(facts.map((f) => (f.source.url ?? '').split('.')[0].split('//')[1]));
		expect(langs.has('de')).toBe(true);
		expect(langs.has('fr')).toBe(true);
		expect(langs.has('nl')).toBe(true);
		for (const f of facts) {
			expect(f.year).toBe(1926);
			expect(f.date).toBe('1926-11-23');
			expect(f.source.provider).toBe('wikipedia');
		}
	});
});
