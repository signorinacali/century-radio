import { MAX_BROADCAST_YEAR, MIN_BROADCAST_YEAR } from '$lib/server/broadcastService';
import { getCachedJson, setCachedJson } from '$lib/server/cache/blobCache';
import type { HistoricalSource, TopicTag } from '$lib/types/broadcast';

export interface PressCitation {
	newspaper: string;
	headline: string;
	date: string;
	url?: string;
	author?: string;
}

export interface IngestedFact {
	kind: 'event' | 'birth' | 'death' | 'newspaper';
	year: number;
	date: string;
	text: string;
	source: HistoricalSource;
	detailedContext?: string;
	category?: string;
	relatedEntities?: string[];
	pressCitations?: PressCitation[];
}

interface WikimediaPage {
	title?: string;
	extract?: string;
	description?: string;
	content_urls?: { desktop?: { page?: string } };
}

interface WikimediaItem {
	text?: string;
	year?: number;
	pages?: WikimediaPage[];
}

interface WikimediaResponse {
	selected?: WikimediaItem[];
	events?: WikimediaItem[];
	births?: WikimediaItem[];
	deaths?: WikimediaItem[];
}

export function inferCategoryFromText(text: string): TopicTag {
	const lower = text.toLowerCase();
	if (/flight|plane|aviation|airship|dirigible|pilot|aeronautic|byrd|lindbergh|rocket|airway/.test(lower)) {
		return 'aviation';
	}
	if (/baseball|boxing|dempsey|tunney|game|championship|cup|race|stadium|tennis|football|olympic|golf|swim/.test(lower)) {
		return 'sports';
	}
	if (/treaty|senate|president|minister|election|congress|league of nations|parliament|governor|court|king|premier|cabinet|law|bill|act/.test(lower)) {
		return 'politics';
	}
	if (/market|stock|bank|trade|commerce|tariff|strike|labor|railway|rail|train|corporation|dollar|telephone|highway|route 66|company/.test(lower)) {
		return 'commerce';
	}
	if (/storm|hurricane|gale|flood|blizzard|snow|temperature|weather|drought|earthquake/.test(lower)) {
		return 'weather';
	}
	return 'culture';
}

async function fetchDayFeed(month: number, day: number): Promise<WikimediaResponse | null> {
	const mm = String(month).padStart(2, '0');
	const dd = String(day).padStart(2, '0');
	const url = `https://api.wikimedia.org/feed/v1/wikipedia/en/onthisday/all/${mm}/${dd}`;

	try {
		const res = await fetch(url, {
			headers: {
				'User-Agent': 'CenturyRadio/1.0 (https://century-radio.vercel.app)',
				Accept: 'application/json'
			},
			signal: AbortSignal.timeout(3500)
		});
		if (!res.ok) return null;
		return (await res.json()) as WikimediaResponse;
	} catch {
		return null;
	}
}

const MAX_FACTS_PER_YEAR = 8;

type WikimediaDayIndex = Record<string, IngestedFact[]>;

function buildFactFromItem(
	item: WikimediaItem,
	kind: IngestedFact['kind'],
	targetYear: number,
	isoDate: string,
	cleanText: string
): IngestedFact {
	const pages = item.pages ?? [];
	const firstPage = pages[0];
	const relatedEntities = pages
		.map((p) => p.title?.replace(/_/g, ' ').trim())
		.filter((t): t is string => Boolean(t));

	const contextEntries: string[] = [];
	for (const page of pages.slice(0, 3)) {
		const entityName = page.title?.replace(/_/g, ' ').trim();
		const desc = page.description?.trim();
		const ext = page.extract?.trim();
		if (ext) {
			contextEntries.push(desc ? `${entityName} (${desc}): ${ext}` : `${entityName}: ${ext}`);
		} else if (desc) {
			contextEntries.push(`${entityName}: ${desc}`);
		}
	}

	const detailedContext = contextEntries.length > 0 ? contextEntries.join('\n\n') : undefined;
	const category = kind === 'death' ? 'obituary' : inferCategoryFromText(cleanText);

	return {
		kind,
		year: targetYear,
		date: isoDate,
		text: cleanText,
		source: {
			provider: 'wikipedia',
			title: firstPage?.title?.replace(/_/g, ' ') ?? `Wikipedia On This Day (${isoDate})`,
			url: firstPage?.content_urls?.desktop?.page,
			originalDate: isoDate
		},
		detailedContext,
		category,
		relatedEntities: relatedEntities.length > 0 ? relatedEntities : undefined
	};
}

export function extractMatchingItems(
	feed: WikimediaResponse | null,
	targetYear: number,
	isoDate: string
): IngestedFact[] {
	if (!feed) return [];
	const facts: IngestedFact[] = [];
	const seen = new Set<string>();

	const collect = (items: WikimediaItem[] | undefined, kind: IngestedFact['kind']) => {
		for (const item of items ?? []) {
			if (item.year !== targetYear || !item.text) continue;
			const cleanText = item.text.trim();
			if (seen.has(cleanText)) continue;
			seen.add(cleanText);
			facts.push(buildFactFromItem(item, kind, targetYear, isoDate, cleanText));
		}
	};

	collect(feed.selected, 'event');
	collect(feed.events, 'event');
	collect(feed.births, 'birth');
	collect(feed.deaths, 'death');
	return facts;
}

function buildWikimediaDayIndex(
	feed: WikimediaResponse,
	mm: string,
	dd: string
): WikimediaDayIndex {
	const index: WikimediaDayIndex = {};
	const seenByYear = new Map<number, Set<string>>();

	const collect = (items: WikimediaItem[] | undefined, kind: IngestedFact['kind']) => {
		for (const item of items ?? []) {
			const itemYear = item.year;
			if (
				typeof itemYear !== 'number' ||
				itemYear < MIN_BROADCAST_YEAR ||
				itemYear > MAX_BROADCAST_YEAR ||
				!item.text
			) {
				continue;
			}
			const yearKey = String(itemYear);
			const bucket = index[yearKey];
			if (bucket && bucket.length >= MAX_FACTS_PER_YEAR) continue;

			const cleanText = item.text.trim();
			let seen = seenByYear.get(itemYear);
			if (!seen) {
				seen = new Set<string>();
				seenByYear.set(itemYear, seen);
			}
			if (seen.has(cleanText)) continue;
			seen.add(cleanText);

			const isoDate = `${itemYear}-${mm}-${dd}`;
			const fact = buildFactFromItem(item, kind, itemYear, isoDate, cleanText);
			if (bucket) {
				bucket.push(fact);
			} else {
				index[yearKey] = [fact];
			}
		}
	};

	collect(feed.selected, 'event');
	collect(feed.events, 'event');
	collect(feed.births, 'birth');
	collect(feed.deaths, 'death');
	return index;
}

export async function fetchWikimediaOnThisDay(isoDate: string): Promise<IngestedFact[]> {
	const [year, month, day] = isoDate.split('-').map(Number);
	if (
		!year ||
		!month ||
		!day ||
		year < MIN_BROADCAST_YEAR ||
		year > MAX_BROADCAST_YEAR ||
		month < 1 ||
		month > 12 ||
		day < 1 ||
		day > 31
	) {
		return [];
	}

	const mm = String(month).padStart(2, '0');
	const dd = String(day).padStart(2, '0');
	const cacheKey = `wiki-onthisday/v1/${mm}-${dd}.json`;

	const cached = await getCachedJson<WikimediaDayIndex>(cacheKey);
	if (cached !== null) {
		return (cached[String(year)] ?? []).slice(0, MAX_FACTS_PER_YEAR);
	}

	const primaryFeed = await fetchDayFeed(month, day);
	if (!primaryFeed) return [];

	const index = buildWikimediaDayIndex(primaryFeed, mm, dd);
	await setCachedJson(cacheKey, index);
	return (index[String(year)] ?? []).slice(0, MAX_FACTS_PER_YEAR);
}
