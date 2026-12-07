import { completeJson, type BrainProvider } from "../brain/index.js";
import { fill, type LanguagePack } from "../i18n.js";
import { sanitizeScript } from "./script.js";

export interface Headline {
  title: string;
  source: string;
  published: Date | null;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decode(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&(\w+);/g, (m, n: string) => ENTITIES[n] ?? m)
    .replace(/\s+/g, " ")
    .trim();
}

function tag(xml: string, name: string): string | null {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i").exec(xml);
  return m ? decode(m[1]!) : null;
}

/**
 * Pull headline titles out of an RSS 2.0 or Atom feed. Only titles are
 * used on air (never article bodies), and the source is always named.
 */
export function parseFeed(xml: string, fallbackSource = "the news"): Headline[] {
  const isAtom = /<feed[\s>]/i.test(xml) && !/<rss[\s>]/i.test(xml);
  const itemTag = isAtom ? "entry" : "item";
  const head = xml.split(new RegExp(`<${itemTag}[\\s>]`, "i"))[0] ?? "";
  const source = tag(head, "title") || fallbackSource;
  const items = xml.match(new RegExp(`<${itemTag}[\\s>][\\s\\S]*?</${itemTag}>`, "gi")) ?? [];
  const out: Headline[] = [];
  for (const item of items) {
    const title = tag(item, "title");
    if (!title) continue;
    const date = tag(item, "pubDate") ?? tag(item, "published") ?? tag(item, "updated") ?? tag(item, "dc:date");
    const published = date ? new Date(date) : null;
    out.push({ title, source, published: published && !Number.isNaN(published.getTime()) ? published : null });
  }
  return out;
}

/** Fetches headlines and caches them for 15 minutes per feed set. */
export class NewsService {
  private cache = new Map<string, { at: number; headlines: Headline[] }>();
  constructor(private fetchImpl: typeof fetch = fetch) {}

  async headlines(feeds: string[], max: number, maxAgeHours = 24): Promise<Headline[]> {
    const key = feeds.join("|");
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < 15 * 60_000) return hit.headlines.slice(0, max);
    const all: Headline[] = [];
    for (const url of feeds) {
      try {
        const res = await this.fetchImpl(url, {
          headers: { "user-agent": "djarr-radio/1.0 (+https://github.com/f00d4tehg0dz/djarr)", accept: "application/rss+xml, application/atom+xml, text/xml, */*" },
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) continue;
        const host = new URL(url).hostname.replace(/^www\./, "");
        all.push(...parseFeed(await res.text(), host));
      } catch {
        // one bad feed shouldn't silence the others
      }
    }
    const cutoff = Date.now() - maxAgeHours * 3600_000;
    const fresh = all.filter((h) => !h.published || h.published.getTime() >= cutoff);
    // Take from each feed in turn so one source doesn't crowd out the rest.
    const bySource = new Map<string, Headline[]>();
    for (const h of fresh) bySource.set(h.source, [...(bySource.get(h.source) ?? []), h]);
    const picked: Headline[] = [];
    const seen = new Set<string>();
    for (let i = 0; picked.length < 12 && i < 12; i++) {
      for (const list of bySource.values()) {
        const h = list[i];
        if (h && !seen.has(h.title.toLowerCase())) {
          seen.add(h.title.toLowerCase());
          picked.push(h);
        }
      }
    }
    if (picked.length) this.cache.set(key, { at: Date.now(), headlines: picked });
    return picked.slice(0, max);
  }
}

export function newsTemplate(headlines: Headline[], pack: LanguagePack): string {
  const sources = [...new Set(headlines.map((h) => h.source))].join(", ");
  const titles = headlines.map((h) => h.title.replace(/[.!?。]+$/, "")).join(". ");
  return `${fill(pack.phrases.news, { source: sources })} ${titles}.`;
}

/**
 * A short news bulletin in the station language. The brain rewrites the
 * headlines for the ear (and translates them if a feed is in another
 * language) but must not add facts. Falls back to reading the titles.
 */
export async function writeNews(
  headlines: Headline[],
  pack: LanguagePack,
  brain: BrainProvider | null,
  host: { name: string; station: string },
): Promise<{ text: string; by: "brain" | "template" }> {
  const limit = 25 + headlines.length * 25;
  if (brain) {
    try {
      const reply = await completeJson<{ script?: string }>(
        brain,
        [
          {
            role: "system",
            content: [
              `You are ${host.name}, reading a short news update on the radio station "${host.station}".`,
              `Speak only in ${pack.name}; translate headlines that are in another language.`,
              `Say which news source the headlines come from at the start.`,
              `One short, neutral sentence per headline. Do not add any facts, numbers, names or opinions that are not in the headline. No jokes about the news.`,
              `Write only the spoken words for a text-to-speech voice: no markdown, no emojis, no lists.`,
              `Reply as JSON: {"script": "<the words you will say>"}`,
            ].join("\n"),
          },
          {
            role: "user",
            content: headlines.map((h, i) => `${i + 1}. [${h.source}] ${h.title}`).join("\n"),
          },
        ],
        { maxTokens: limit * 4 },
      );
      const text = sanitizeScript(String(reply?.script ?? ""), limit);
      if (text.split(" ").length >= 5) return { text, by: "brain" };
    } catch {
      // fall back below
    }
  }
  return { text: sanitizeScript(newsTemplate(headlines, pack), limit), by: "template" };
}
