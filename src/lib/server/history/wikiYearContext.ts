import { MAX_BROADCAST_YEAR, MIN_BROADCAST_YEAR } from '$lib/server/broadcastService';
import { getCachedJson, setCachedJson } from '$lib/server/cache/blobCache';
import { ENGLISH_MONTH_NAMES, fetchWikitext } from './mediaWikiClient';
import { cleanWikitext } from './wikiChronicle';
import { inferCategoryFromText, type IngestedFact } from './wikimedia';

const MAX_BULLETS_PER_MONTH = 4;

type YearMonthIndex = Record<string, string[]>;

const MONTH_REGEXES = ENGLISH_MONTH_NAMES.map((name) => new RegExp(`\\b${name}\\b`, 'i'));
const MONTH_KEYS = ENGLISH_MONTH_NAMES.map((_, i) => String(i + 1).padStart(2, '0'));

function buildYearContextFact(
	cleaned: string,
	year: number,
	month: number,
	isoDate: string,
	pageLabel: string,
	pageUrl: string,
	categoryOverride?: string
): IngestedFact {
	const monthName = ENGLISH_MONTH_NAMES[month - 1];
	return {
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
		category: categoryOverride ?? inferCategoryFromText(cleaned)
	};
}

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
	const monthRe = MONTH_REGEXES[month - 1];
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

		results.push(buildYearContextFact(cleaned, year, month, isoDate, pageLabel, pageUrl));
		if (results.length >= MAX_BULLETS_PER_MONTH) break;
	}

	return results;
}

function buildYearMonthIndex(wikitext: string): YearMonthIndex {
	const buckets: string[][] = Array.from({ length: 12 }, () => []);
	const seenByMonth: Set<string>[] = Array.from({ length: 12 }, () => new Set<string>());
	let completedMonths = 0;

	for (const line of wikitext.split(/\r?\n/)) {
		if (completedMonths === 12) break;
		const trimmed = line.trim();
		if (!trimmed.startsWith('*')) continue;

		const matchingMonthIndices: number[] = [];
		for (let i = 0; i < 12; i++) {
			if (buckets[i].length >= MAX_BULLETS_PER_MONTH) continue;
			if (MONTH_REGEXES[i].test(trimmed)) {
				matchingMonthIndices.push(i);
			}
		}
		if (matchingMonthIndices.length === 0) continue;

		const cleaned = cleanWikitext(trimmed.replace(/^\*+\s*/, ''));
		if (cleaned.length < 24 || cleaned.length > 420) continue;
		const key = cleaned.toLowerCase().slice(0, 60);

		for (const i of matchingMonthIndices) {
			if (seenByMonth[i].has(key)) continue;
			seenByMonth[i].add(key);
			buckets[i].push(cleaned);
			if (buckets[i].length >= MAX_BULLETS_PER_MONTH) {
				completedMonths++;
			}
		}
	}

	const index: YearMonthIndex = {};
	for (let i = 0; i < 12; i++) {
		if (buckets[i].length > 0) {
			index[MONTH_KEYS[i]] = buckets[i];
		}
	}
	return index;
}

async function fetchCachedYearMonthIndex(
	pageTitle: string,
	cacheKey: string
): Promise<YearMonthIndex | null> {
	const cached = await getCachedJson<YearMonthIndex>(cacheKey);
	if (cached !== null) return cached;

	const wikitext = await fetchWikitext(pageTitle);
	if (!wikitext) return null;

	const index = buildYearMonthIndex(wikitext);
	await setCachedJson(cacheKey, index);
	return index;
}

export async function fetchWikiYearContext(isoDate: string): Promise<IngestedFact[]> {
	const [year, month] = isoDate.split('-').map(Number);
	if (
		!year ||
		!month ||
		year < MIN_BROADCAST_YEAR ||
		year > MAX_BROADCAST_YEAR ||
		month < 1 ||
		month > 12
	) {
		return [];
	}

	const mm = String(month).padStart(2, '0');
	const [radioIndex, usIndex] = await Promise.all([
		fetchCachedYearMonthIndex(`${year}_in_radio`, `wiki-year/v2/${year}_in_radio.json`),
		fetchCachedYearMonthIndex(
			`${year}_in_the_United_States`,
			`wiki-year/v2/${year}_in_the_United_States.json`
		)
	]);

	const radioFacts = (radioIndex?.[mm] ?? [])
		.slice(0, MAX_BULLETS_PER_MONTH)
		.map((cleaned) =>
			buildYearContextFact(
				cleaned,
				year,
				month,
				isoDate,
				`${year} in Radio`,
				`https://en.wikipedia.org/wiki/${year}_in_radio`,
				'culture'
			)
		);

	const usFacts = (usIndex?.[mm] ?? [])
		.slice(0, MAX_BULLETS_PER_MONTH)
		.map((cleaned) =>
			buildYearContextFact(
				cleaned,
				year,
				month,
				isoDate,
				`${year} in the United States`,
				`https://en.wikipedia.org/wiki/${year}_in_the_United_States`
			)
		);

	return [...radioFacts, ...usFacts].slice(0, 6);
}
