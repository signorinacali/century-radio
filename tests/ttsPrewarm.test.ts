import { afterEach, describe, expect, it } from 'vitest';
import { buildDeterministicBroadcast } from '../src/lib/server/llm/scriptGenerator';
import {
	buildTtsCacheKey,
	listTtsRequestsForDay,
	prewarmBroadcastDayTts
} from '../src/lib/server/tts/prewarm';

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
		detailedContext:
			'Opened as a grand 3,664-seat movie palace and showcase theater on Times Square in Midtown Manhattan.',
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

describe('TTS pre-warm', () => {
	afterEach(() => {
		// Restore in case a test mutated the environment
		process.env.BLOB_READ_WRITE_TOKEN = '';
	});

	it('builds cache keys byte-identical to the /api/tts format for main and intro parts', () => {
		expect(
			buildTtsCacheKey({ stationId: 'wcrn', date: '1926-07-19', segmentId: 'seg-01-id', part: 'main' })
		).toBe('tts/v3/wcrn/1926-07-19/seg-01-id.mp3');
		expect(
			buildTtsCacheKey({ stationId: 'wgn', date: '1926-11-15', segmentId: 'seg-07-ads', part: 'intro' })
		).toBe('tts/v3/wgn/1926-11-15/seg-07-ads-intro.mp3');
		// Unrecognized station IDs normalize to wcrn exactly like /api/tts does
		expect(
			buildTtsCacheKey({ stationId: 'bogus', date: '1926-07-19', segmentId: 'seg-02-news', part: 'main' })
		).toBe('tts/v3/wcrn/1926-07-19/seg-02-news.mp3');
	});

	it('lists one main request per tts_blob segment and one intro request per introAudioUrl, with no duplicate pairs', () => {
		const day = buildDeterministicBroadcast('1926-07-19', sampleFacts, 'wcrn');
		const requests = listTtsRequestsForDay(day);

		const ttsSegments = day.segments.filter(
			(s) => s.audio.sourceType === 'tts_blob' && s.audio.url.startsWith('/api/tts')
		);
		const introSegments = day.segments.filter(
			(s) => s.introAudioUrl && s.introAudioUrl.startsWith('/api/tts') && s.introAudioUrl.includes('part=intro')
		);

		const mainRequests = requests.filter((r) => r.part === 'main');
		const introRequests = requests.filter((r) => r.part === 'intro');

		expect(mainRequests.length).toBe(ttsSegments.length);
		expect(mainRequests.length).toBeGreaterThan(0);
		expect(introRequests.length).toBe(introSegments.length);
		expect(introRequests.length).toBeGreaterThan(0);

		// Every request carries the day id and station id, and the segment id from its URL
		for (const r of requests) {
			expect(r.date).toBe(day.id);
			expect(r.stationId).toBe(day.stationId);
			expect(r.segmentId.length).toBeGreaterThan(0);
		}
		expect(mainRequests.map((r) => r.segmentId).sort()).toEqual(
			ttsSegments.map((s) => s.id).sort()
		);
		expect(introRequests.map((r) => r.segmentId).sort()).toEqual(
			introSegments.map((s) => s.id).sort()
		);

		// No duplicate segment:part pairs
		const pairs = requests.map((r) => `${r.segmentId}:${r.part}`);
		expect(new Set(pairs).size).toBe(pairs.length);
	});

	it('skips all synthesis with reason no_blob_token when BLOB_READ_WRITE_TOKEN is unset', async () => {
		delete process.env.BLOB_READ_WRITE_TOKEN;

		const result = await prewarmBroadcastDayTts('1926-07-19', 'wcrn');

		expect(result.ok).toBe(true);
		expect(result.reason).toBe('no_blob_token');
		expect(result.items).toEqual([]);
		expect(result.synthesized).toBe(0);
		expect(result.cached).toBe(0);
		expect(result.failed).toBe(0);
		expect(result.incomplete).toBe(false);
	});

	it('skips with reason no_broadcast instead of triggering cold generation when the day is not cached', async () => {
		// Any token value works: the broadcast cache lookup fails (uncached key),
		// and pre-warm must return without calling getOrCreateBroadcastDay.
		process.env.BLOB_READ_WRITE_TOKEN = 'test-token-unused-for-uncached-key';

		const result = await prewarmBroadcastDayTts('1926-07-19', 'wcrn');

		expect(result.ok).toBe(true);
		expect(result.reason).toBe('no_broadcast');
		expect(result.items).toEqual([]);
		expect(result.synthesized).toBe(0);
		expect(result.failed).toBe(0);

		delete process.env.BLOB_READ_WRITE_TOKEN;
	});
});
