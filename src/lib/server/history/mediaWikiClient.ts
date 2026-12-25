import { getCachedJson, setCachedJson } from '$lib/server/cache/blobCache';

export const ENGLISH_MONTH_NAMES = [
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
] as const;

export async function fetchWikitext(
	pageTitle: string,
	lang = 'en',
	timeoutMs = 6000
): Promise<string | null> {
	const url = `https://${lang}.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(
		pageTitle
	)}&prop=wikitext&format=json`;

	try {
		const res = await fetch(url, {
			headers: {
				'User-Agent': 'CenturyRadio/1.0 (https://century-radio.vercel.app)',
				Accept: 'application/json'
			},
			signal: AbortSignal.timeout(timeoutMs)
		});
		if (!res.ok) return null;
		const data = (await res.json()) as {
			parse?: { wikitext?: { '*'?: string } };
			error?: { code?: string; info?: string };
		};
		if (data.error) return null;
		const wikitext = data.parse?.wikitext?.['*'];
		return wikitext || null;
	} catch {
		return null;
	}
}

export async function fetchCachedWikitext(
	pageTitle: string,
	cacheKey: string,
	lang = 'en',
	timeoutMs = 6000
): Promise<string | null> {
	const cached = await getCachedJson<{ wikitext: string }>(cacheKey);
	if (cached?.wikitext) return cached.wikitext;

	const wikitext = await fetchWikitext(pageTitle, lang, timeoutMs);
	if (!wikitext) return null;
	await setCachedJson(cacheKey, { wikitext });
	return wikitext;
}
