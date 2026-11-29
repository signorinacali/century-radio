import { getCachedJson, setCachedJson } from '$lib/server/cache/blobCache';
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

async function fetchDayWikitext(lang: string, pageTitle: string, cacheKey: string): Promise<string | null> {
	const cached = await getCachedJson<{ wikitext: string }>(cacheKey);
	if (cached?.wikitext) return cached.wikitext;

	const url = `https://${lang}.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(
		pageTitle
	)}&prop=wikitext&format=json`;
	try {
		const res = await fetch(url, {
			headers: {
				'User-Agent': 'CenturyRadio/1.0 (https://century-radio.vercel.app)',
				Accept: 'application/json'
			},
			signal: AbortSignal.timeout(6000)
		});
		if (!res.ok) return null;
		const data = (await res.json()) as { parse?: { wikitext?: { '*'?: string } }; error?: { code?: string } };
		if (data.error || !data.parse?.wikitext?.['*']) return null;
		const wikitext = data.parse.wikitext['*'];
		await setCachedJson(cacheKey, { wikitext });
		return wikitext;
	} catch {
		return null;
	}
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

export async function fetchEuropeanFacts(isoDate: string): Promise<IngestedFact[]> {
	const [year, month, day] = isoDate.split('-').map(Number);
	if (!year || !month || !day) return [];

	const results = await Promise.allSettled(
		LANG_CONFIGS.map(async (cfg) => {
			const pageTitle = dayPageTitle(cfg, year, month, day);
			if (!pageTitle) return [];
			const wikitext = await fetchDayWikitext(
				cfg.lang,
				pageTitle,
				`wiki-day-eu/${cfg.lang}/${isoDate}.json`
			);
			if (!wikitext) return [];

			const facts: IngestedFact[] = [];
			for (const section of cfg.sections) {
				const body = extractSection(wikitext, section.names);
				if (!body) continue;
				const limit = section.kind === 'event' ? 6 : 2;
				for (const text of parseYearBullets(body, year, section.kind).slice(0, limit)) {
					facts.push(buildFact(cfg.lang, section.kind, text, year, isoDate, pageTitle));
				}
			}
			return facts;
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
