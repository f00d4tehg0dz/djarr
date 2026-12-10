import { completeJson, type BrainProvider } from "../brain/index.js";
import { fill, type LanguagePack } from "../i18n.js";
import type { Track } from "../library/tracks.js";
import type { Weather } from "./context.js";
import { PLAIN, protectTags, styleLines, type SpeechStyle } from "../voice-style.js";

/** What the DJ should cover in this break. */
export interface Brief {
  station: string;
  tagline: string;
  djName: string;
  style: string;
  maxWords: number;
  localTime: string;
  localDate: string;
  daypart: string;
  ident: boolean;
  timeCheck: boolean;
  weather: Weather | null;
  /** Set when this DJ's show is just starting. */
  showStart?: { show: string | null } | null;
  previous: Pick<Track, "title" | "artist"> | null;
  next: Pick<Track, "title" | "artist" | "album" | "genre" | "year">;
  request: { requester: string; text: string } | null;
  /** How the voice on air wants its scripts written. */
  speech?: SpeechStyle;
}

/** Remove anything a TTS engine would read out awkwardly. */
export function sanitizeScript(text: string, maxWords: number, opts: { keepTags?: boolean; keepPauses?: boolean } = {}): string {
  const tags = opts.keepTags || opts.keepPauses ? protectTags(text, { sounds: opts.keepTags, pauses: opts.keepPauses }) : null;
  let s = (tags ? tags.text : text)
    .replace(/<think>[\s\S]*?<\/think>/g, "")
    .replace(/\*[^*]*\*/g, " ") // *stage directions*
    .replace(/\[[^\]]*\]|\([^)]*(?:music|sfx|sound|jingle|laughs?)[^)]*\)/gi, " ")
    .replace(/[#*_`~>|]/g, " ")
    .replace(/\p{Extended_Pictographic}/gu, " ")
    .replace(/^\s*["'“”]+|["'“”]+\s*$/g, "")
    .replace(/\s+/g, " ")
    .replace(/ ([.,!?;:])/g, "$1")
    .trim();
  const words = s.split(" ");
  const limit = Math.ceil(maxWords * 1.4);
  if (words.length > limit) {
    s = words.slice(0, limit).join(" ");
    // end on a sentence boundary when possible
    const cut = Math.max(s.lastIndexOf(". "), s.lastIndexOf("! "), s.lastIndexOf("? "), s.lastIndexOf("。"));
    if (cut > s.length / 2) s = s.slice(0, cut + 1);
  }
  return tags ? tags.restore(s) : s;
}

/** Template script used when there is no brain or it fails. */
export function templateScript(b: Brief, pack: LanguagePack): string {
  const p = pack.phrases;
  const parts: string[] = [];
  if (b.previous) parts.push(fill(p.backAnnounce, { title: b.previous.title, artist: b.previous.artist }));
  if (b.showStart) parts.push(fill(p.showStart, { show: b.showStart.show ?? b.station, dj: b.djName }));
  else if (b.ident) parts.push(fill(p.ident, { station: b.station }));
  if (b.timeCheck) parts.push(fill(p.timeCheck, { time: b.localTime }));
  if (b.weather) {
    parts.push(fill(p.weather, { place: b.weather.place, weather: b.weather.summary, temp: b.weather.temperatureC }));
  }
  if (b.request) parts.push(fill(p.request, { requester: b.request.requester }));
  parts.push(fill(p.intro, { title: b.next.title, artist: b.next.artist }));
  return parts.join(" ");
}

export function systemPrompt(b: Brief, pack: LanguagePack): string {
  return [
    `You are ${b.djName}, the on-air DJ of the radio station "${b.station}"${b.tagline ? ` (${b.tagline})` : ""}.`,
    `Your style: ${b.style}.`,
    `Speak only in ${pack.name}. Everything you write will be read aloud by a text-to-speech voice.`,
    `Write only the spoken words: no emojis, no markdown, no stage directions, no sound effects${b.speech?.natural ? " (apart from the cues below)" : ""}, no quotation marks around the whole thing.`,
    ...styleLines(b.speech ?? PLAIN),
    `Keep it under ${b.maxWords} words. Sound natural and varied; do not open every break the same way.`,
    `Only state facts given to you. Never invent chart positions, release dates, or stories about artists.`,
    `Song titles and artist names stay in their original form.`,
    `Reply as JSON: {"script": "<the words you will say>"}`,
    `Example of the tone in ${pack.name}: "${fill(pack.phrases.intro, { title: "Song", artist: "Artist" })}"`,
  ].join("\n");
}

export function briefText(b: Brief): string {
  const lines = [
    `Local time: ${b.localTime}, ${b.localDate} (${b.daypart}).`,
    b.previous ? `The song that just finished: "${b.previous.title}" by ${b.previous.artist || "unknown"}.` : "This is the first break of the show.",
    `Next song: "${b.next.title}" by ${b.next.artist || "unknown"}` +
      [b.next.album && ` from the album "${b.next.album}"`, b.next.year && ` (${b.next.year})`, b.next.genre && `, ${b.next.genre}`]
        .filter(Boolean)
        .join("") +
      ".",
    "Cover, in a natural order:",
    b.previous ? "- a quick back-announce of the song that just played" : null,
    b.showStart
      ? `- you are just starting your show${b.showStart.show ? ` "${b.showStart.show}"` : ""}: welcome listeners and say your name, ${b.djName}`
      : null,
    b.ident ? `- a station ident: say the station name "${b.station}"` : null,
    b.timeCheck ? `- a time check (${b.localTime})` : null,
    b.weather ? `- the weather in ${b.weather.place}: ${b.weather.summary}, ${b.weather.temperatureC}°C` : null,
    b.request ? `- a shout-out to ${b.request.requester}, who requested this: "${b.request.text}"` : null,
    "- introduce the next song, ending right before it starts",
  ];
  return lines.filter((l) => l !== null && l !== "").join("\n");
}

/** Write what the DJ says in this break. Falls back to templates. */
export async function writeScript(
  b: Brief,
  pack: LanguagePack,
  brain: BrainProvider | null,
): Promise<{ text: string; by: "brain" | "template" }> {
  if (brain) {
    try {
      const reply = await completeJson<{ script?: string }>(
        brain,
        [
          { role: "system", content: systemPrompt(b, pack) },
          { role: "user", content: briefText(b) },
        ],
        { maxTokens: Math.max(200, b.maxWords * 4) },
      );
      const text = sanitizeScript(String(reply?.script ?? ""), b.maxWords, { keepTags: b.speech?.tags, keepPauses: b.speech?.natural });
      if (text.split(" ").length >= 3) return { text, by: "brain" };
    } catch {
      // fall back below
    }
  }
  return { text: sanitizeScript(templateScript(b, pack), b.maxWords), by: "template" };
}
