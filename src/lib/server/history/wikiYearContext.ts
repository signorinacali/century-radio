import { ENGLISH_MONTH_NAMES, fetchCachedWikitext } from './mediaWikiClient';
import { cleanWikitext } from './wikiChronicle';
import { inferCategoryFromText, type IngestedFact } from './wikimedia';

export function extractMonthBulletsFromYearPage(
	wikitext: string,
	year: number,
	month: number,
	isoDate: string,
	pageLabel: string,
	pageUrl: string
): IngestedFact[] {
	const monthName = ENGLISH_MONTH_NAMES[month - 1];
	if (!monthName || !wikitext) return [];

	const lines = wikitext.split(/\r?\n/);
	const monthRe = new RegExp(`\\b${monthName}\\b`, 'i');
	const results: IngestedFact[] = [];
	const seen = new Set<string>();

	for (const line of lines) {
		const trimmed = line.trim();
		if (!trimmed.startsWith('*')) continue;
		if (!monthRe.test(trimmed)) continue;

		const cleaned = cleanWikitext(trimmed.replace(/^\*+\s*/, ''));
		if (cleaned.length < 24 || cleaned.length > 420) continue;
		const key = cleaned.toLowerCase().slice(0, 60);
		if (seen.has(key)) continue;
		seen.add(key);

		results.push({
			kind: 'event',
			year,
			date: isoDate,
			text: cleaned,
			source: {
				provider: 'wikipedia',
				title: `${pageLabel} (${monthName} ${year})`,
				url: pageUrl,
				originalDate: `${year}-${String(month).padStart(2, '0')}`
			},
			category: inferCategoryFromText(cleaned)
		});
		if (results.length >= 4) break;
	}

	return results;
}

export async function fetchWikiYearContext(isoDate: string): Promise<IngestedFact[]> {
	const [year, month] = isoDate.split('-').map(Number);
	if (!year || !month) return [];

	const [radioText, usText] = await Promise.all([
		fetchCachedWikitext(`${year}_in_radio`, `wiki-year/${year}_in_radio.json`),
		fetchCachedWikitext(`${year}_in_the_United_States`, `wiki-year/${year}_in_the_United_States.json`)
	]);

	const radioFacts = radioText
		? extractMonthBulletsFromYearPage(
				radioText,
				year,
				month,
				isoDate,
				`${year} in Radio`,
				`https://en.wikipedia.org/wiki/${year}_in_radio`
			).map((f) => ({ ...f, category: 'culture' }))
		: [];

	const usFacts = usText
		? extractMonthBulletsFromYearPage(
				usText,
				year,
				month,
				isoDate,
				`${year} in the United States`,
				`https://en.wikipedia.org/wiki/${year}_in_the_United_States`
			)
		: [];

	return [...radioFacts, ...usFacts].slice(0, 6);
}
