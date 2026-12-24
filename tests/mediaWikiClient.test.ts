import { afterEach, describe, expect, it, vi } from 'vitest';
import { setCachedJson } from '../src/lib/server/cache/blobCache';
import { ENGLISH_MONTH_NAMES, fetchCachedWikitext } from '../src/lib/server/history/mediaWikiClient';

describe('mediaWikiClient', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it('exports all 12 English month names in calendar order', () => {
		expect(ENGLISH_MONTH_NAMES).toEqual([
			'January',
			'February',
			'March',
			'April',
			'May',
			'June',
			'July',
			'August',
			'September',
			'October',
			'November',
			'December'
		]);
	});

	it('returns cached wikitext on cache hit without calling fetch', async () => {
		const cacheKey = 'test-mediawiki/cache-hit.json';
		await setCachedJson(cacheKey, { wikitext: '== Cached Section ==\n* 1926 event' });

		const mockFetch = vi.fn();
		vi.stubGlobal('fetch', mockFetch);

		const result = await fetchCachedWikitext('November_1926', cacheKey);
		expect(result).toBe('== Cached Section ==\n* 1926 event');
		expect(mockFetch).not.toHaveBeenCalled();
	});

	it('fetches from en.wikipedia.org on cache miss with CenturyRadio headers and caches result', async () => {
		const cacheKey = 'test-mediawiki/cache-miss.json';
		const mockFetch = vi.fn(async () => ({
			ok: true,
			status: 200,
			json: async () => ({ parse: { wikitext: { '*': '== November 19, 1926 ==\n* Live item' } } })
		}));
		vi.stubGlobal('fetch', mockFetch);

		const first = await fetchCachedWikitext('November_1926', cacheKey);
		expect(first).toBe('== November 19, 1926 ==\n* Live item');
		expect(mockFetch).toHaveBeenCalledTimes(1);

		const [calledUrl, calledInit] = mockFetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(calledUrl).toBe(
			'https://en.wikipedia.org/w/api.php?action=parse&page=November_1926&prop=wikitext&format=json'
		);
		const headers = calledInit.headers as Record<string, string>;
		expect(headers['User-Agent']).toContain('CenturyRadio/1.0');
		expect(headers.Accept).toBe('application/json');
		expect(calledInit.signal).toBeDefined();

		// Subsequent call hits cache without another network request
		const second = await fetchCachedWikitext('November_1926', cacheKey);
		expect(second).toBe('== November 19, 1926 ==\n* Live item');
		expect(mockFetch).toHaveBeenCalledTimes(1);
	});

	it('routes requests to the requested Wikipedia language subdomain', async () => {
		const capturedUrls: string[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: string | URL) => {
				capturedUrls.push(String(input));
				return {
					ok: true,
					status: 200,
					json: async () => ({ parse: { wikitext: { '*': '* 1926: Localized event' } } })
				};
			})
		);

		const deText = await fetchCachedWikitext('23. November', 'test-mediawiki/lang-de.json', 'de');
		const frText = await fetchCachedWikitext('23 novembre', 'test-mediawiki/lang-fr.json', 'fr');

		expect(deText).toBe('* 1926: Localized event');
		expect(frText).toBe('* 1926: Localized event');
		expect(capturedUrls[0]).toBe(
			'https://de.wikipedia.org/w/api.php?action=parse&page=23.%20November&prop=wikitext&format=json'
		);
		expect(capturedUrls[1]).toBe(
			'https://fr.wikipedia.org/w/api.php?action=parse&page=23%20novembre&prop=wikitext&format=json'
		);
	});

	it('returns null and skips caching when MediaWiki responds with a data.error payload', async () => {
		const cacheKey = 'test-mediawiki/api-error.json';
		const mockFetch = vi.fn(async () => ({
			ok: true,
			status: 200,
			json: async () => ({
				error: { code: 'missingtitle', info: "The page you specified doesn't exist." },
				parse: { wikitext: { '*': 'should be ignored' } }
			})
		}));
		vi.stubGlobal('fetch', mockFetch);

		const first = await fetchCachedWikitext('Nonexistent_Page', cacheKey);
		expect(first).toBeNull();

		// Not cached, so a second attempt still calls fetch
		const second = await fetchCachedWikitext('Nonexistent_Page', cacheKey);
		expect(second).toBeNull();
		expect(mockFetch).toHaveBeenCalledTimes(2);
	});

	it('returns null on HTTP error or network/timeout failure', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => ({
				ok: false,
				status: 503,
				json: async () => ({})
			}))
		);
		expect(await fetchCachedWikitext('November_1926', 'test-mediawiki/http-error.json')).toBeNull();

		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				throw new DOMException('The operation timed out.', 'TimeoutError');
			})
		);
		expect(await fetchCachedWikitext('November_1926', 'test-mediawiki/timeout.json', 'en', 50)).toBeNull();
	});
});
