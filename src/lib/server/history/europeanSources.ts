import { MAX_BROADCAST_YEAR, MIN_BROADCAST_YEAR } from '$lib/server/broadcastService';
import { getCachedJson, setCachedJson } from '$lib/server/cache/blobCache';
import { fetchWikitext } from './mediaWikiClient';
import { cleanWikitext } from './wikiChronicle';
import { inferCategoryFromText, type IngestedFact } from './wikimedia';

/**
 * European exact-day history from the German, French and Dutch Wikipedia day
 * pages (e.g. de:"23. November", fr:"23 novembre", nl:"23 november"). These pages
 * list events/births/deaths per year under localized sections, and Wikipedia
 * text is CC BY-SA — attributed via the per-fact source URL.
 *
 * Delpher/Gallica/Europeana newspaper APIs are deliberately not wired yet:
 * Gallica's SRU is behind Cloudflare (403 from serverless egress) and Delpher's
 * SRU returned no records from this network; both can be added behind the same
 * IngestedFact shape later.
 */

interface LangConfig {
	lang: string;
	months: string[];
	sections: { kind: IngestedFact['kind']; names: string[] }[];
}

const LANG_CONFIGS: LangConfig[] = [
	{
		lang: 'de',
		months: [
			'Januar', 'Februar', 'März', 'April', 'Mai', 'Juni',
			'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'
		],
		sections: [
			{ kind: 'event', names: ['Ereignisse'] },
			{ kind: 'birth', names: ['Geboren'] },
			{ kind: 'death', names: ['Gestorben'] }
		]
	},
	{
		lang: 'fr',
		months: [
			'janvier', 'février', 'mars', 'avril', 'mai', 'juin',
			'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'
		],
		sections: [
			{ kind: 'event', names: ['Événements', 'Evenements'] },
			{ kind: 'birth', names: ['Naissances'] },
			{ kind: 'death', names: ['Décès', 'Deces'] }
		]
	},
	{
		lang: 'nl',
		months: [
			'januari', 'februari', 'maart', 'april', 'mei', 'juni',
			'juli', 'augustus', 'september', 'oktober', 'november', 'december'
		],
		sections: [
			{ kind: 'event', names: ['Gebeurtenissen'] },
			{ kind: 'birth', names: ['Geboren'] },
			{ kind: 'death', names: ['Overleden'] }
		]
	}
];

function dayPageTitle(cfg: LangConfig, year: number, month: number, day: number): string {
	const monthName = cfg.months[month - 1];
	if (!monthName) return '';
	// de uses "23. November", fr/nl use "23 novembre" / "23 november"
	return cfg.lang === 'de' ? `${day}. ${monthName}` : `${day} ${monthName}`;
}

function extractSection(wikitext: string, names: string[]): string | null {
	for (const name of names) {
		const re = new RegExp(`^==\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*==\\s*$`, 'im');
		const match = re.exec(wikitext);
		if (!match) continue;
		const after = wikitext.slice(match.index + match[0].length);
		const nextHeader = /^==[^=]/m.exec(after);
		return nextHeader ? after.slice(0, nextHeader.index) : after;
	}
	return null;
}

/** Parses `* 1926: ...` / `* 1926 - ...` bullets for the target year inside a section. */
export function parseYearBullets(section: string, targetYear: number, kind: IngestedFact['kind']): IngestedFact['text'][] {
	const out: string[] = [];
	for (const line of section.split(/\r?\n/)) {
		const m = line.match(/^\*+\s*(\d{4})\s*[:–-]\s*(.+)$/);
		if (!m || Number(m[1]) !== targetYear) continue;
		const text = cleanWikitext(m[2]);
		if (text.length >= 12) out.push(text);
	}
	return out;
}

function buildFact(
	lang: string,
	kind: IngestedFact['kind'],
	text: string,
	year: number,
	isoDate: string,
	pageTitle: string
): IngestedFact {
	return {
		kind,
		year,
		date: isoDate,
		text,
		source: {
			provider: 'wikipedia',
			title: `${lang}.wikipedia.org — ${pageTitle}`,
			url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(pageTitle.replace(/ /g, '_'))}`,
			originalDate: isoDate
		},
		category: kind === 'death' ? 'obituary' : inferCategoryFromText(text)
	};
}

interface CompactEuropeanYearEntry {
	events?: string[];
	births?: string[];
	deaths?: string[];
}

type EuropeanDayIndex = Record<string, CompactEuropeanYearEntry>;

function sectionBucketKey(kind: IngestedFact['kind']): keyof CompactEuropeanYearEntry {
	if (kind === 'birth') return 'births';
	if (kind === 'death') return 'deaths';
	return 'events';
}

function buildEuropeanDayIndex(wikitext: string, cfg: LangConfig): EuropeanDayIndex {
	const index: EuropeanDayIndex = {};

	for (const section of cfg.sections) {
		const body = extractSection(wikitext, section.names);
		if (!body) continue;

		const bucketKey = sectionBucketKey(section.kind);
		const limit = section.kind === 'event' ? 6 : 2;

		for (const line of body.split(/\r?\n/)) {
			const m = line.match(/^\*+\s*(\d{4})\s*[:–-]\s*(.+)$/);
			if (!m) continue;
			const itemYear = Number(m[1]);
			if (itemYear < MIN_BROADCAST_YEAR || itemYear > MAX_BROADCAST_YEAR) continue;

			const yearKey = String(itemYear);
			const existingBucket = index[yearKey]?.[bucketKey];
			if (existingBucket && existingBucket.length >= limit) continue;

			const text = cleanWikitext(m[2]);
			if (text.length < 12) continue;

			let entry = index[yearKey];
			if (!entry) {
				entry = {};
				index[yearKey] = entry;
			}
			let bucket = entry[bucketKey];
			if (!bucket) {
				bucket = [];
				entry[bucketKey] = bucket;
			}
			bucket.push(text);
		}
	}

	return index;
}

function buildFactsFromEuropeanIndex(
	index: EuropeanDayIndex,
	cfg: LangConfig,
	year: number,
	isoDate: string,
	pageTitle: string
): IngestedFact[] {
	const entry = index[String(year)];
	if (!entry) return [];

	const facts: IngestedFact[] = [];
	for (const section of cfg.sections) {
		const bucketKey = sectionBucketKey(section.kind);
		const limit = section.kind === 'event' ? 6 : 2;
		const items = entry[bucketKey];
		if (!items) continue;
		for (const text of items.slice(0, limit)) {
			facts.push(buildFact(cfg.lang, section.kind, text, year, isoDate, pageTitle));
		}
	}
	return facts;
}

export async function fetchEuropeanFacts(isoDate: string): Promise<IngestedFact[]> {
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

	const results = await Promise.allSettled(
		LANG_CONFIGS.map(async (cfg) => {
			const pageTitle = dayPageTitle(cfg, year, month, day);
			if (!pageTitle) return [];

			const cacheKey = `wiki-day-eu/v2/${cfg.lang}/${mm}-${dd}.json`;
			const cached = await getCachedJson<EuropeanDayIndex>(cacheKey);
			if (cached !== null) {
				return buildFactsFromEuropeanIndex(cached, cfg, year, isoDate, pageTitle);
			}

			const wikitext = await fetchWikitext(pageTitle, cfg.lang);
			if (!wikitext) return [];

			const index = buildEuropeanDayIndex(wikitext, cfg);
			await setCachedJson(cacheKey, index);
			return buildFactsFromEuropeanIndex(index, cfg, year, isoDate, pageTitle);
		})
	);

	const seen = new Set<string>();
	const out: IngestedFact[] = [];
	for (const r of results) {
		if (r.status !== 'fulfilled') continue;
		for (const f of r.value) {
			const key = f.text.trim().toLowerCase().slice(0, 80);
			if (seen.has(key)) continue;
			seen.add(key);
			out.push(f);
		}
	}
	return out;
}
