import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * A language pack: everything the DJ needs to speak one language.
 * Add a language by dropping a new JSON file into src/locales; no code change.
 */
export interface LanguagePack {
  code: string;
  /** English name, used inside prompts ("Speak only in Spanish"). */
  name: string;
  /** Locale for Intl date/time formatting. */
  intl: string;
  /** Default voice per engine; null means the engine has no voice for it. */
  voices: { piper: string | null; kokoro: string | null };
  /** Templates used when no brain is available, and as style hints. */
  phrases: {
    ident: string;
    timeCheck: string;
    backAnnounce: string;
    intro: string;
    request: string;
    weather: string;
    /** Opens a news bulletin; {source} is the outlet's name. */
    news: string;
    /** Opens a scheduled show; {show} and {dj}. */
    showStart: string;
    /** Read at the start and end of talk shows; {show}. */
    talkDisclaimer: string;
    /** Spoken on the AI music channel when a genre block starts; {station} and {genre}. */
    aiBlock: string;
  };
  /** Extra voices for talk-show characters and callers, beyond the default. */
  voicePool?: { kokoro: string[]; piper: string[] };
  /** Default news feeds for stations in this language (RSS or Atom). */
  news: { name: string; url: string }[];
}

const here = dirname(fileURLToPath(import.meta.url));
const packs = new Map<string, LanguagePack>();

function load(): void {
  if (packs.size) return;
  const dir = join(here, "locales");
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    const pack = JSON.parse(readFileSync(join(dir, file), "utf8")) as LanguagePack;
    packs.set(pack.code.toLowerCase(), pack);
  }
}

/** Find the closest pack: exact tag, then base language, then English. */
export function languagePack(tag: string): LanguagePack {
  load();
  const t = tag.toLowerCase();
  return (
    packs.get(t) ??
    packs.get(t.split("-")[0]!) ??
    [...packs.values()].find((p) => p.code.split("-")[0] === t.split("-")[0]) ??
    packs.get("en")!
  );
}

export function availableLanguages(): { code: string; name: string }[] {
  load();
  return [...packs.values()].map((p) => ({ code: p.code, name: p.name }));
}

export function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => String(values[k] ?? ""));
}
