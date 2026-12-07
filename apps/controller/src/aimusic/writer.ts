import { completeJson, type BrainProvider } from "../brain/index.js";
import type { LanguagePack } from "../i18n.js";
import type { NewSong } from "./repo.js";

/** Sound palettes the brain (and the no-brain fallback) start from. */
const GENRE_HINTS: Record<string, string> = {
  pop: "catchy pop, bright synths, punchy drums, big singable chorus",
  "hip-hop": "hip-hop, boom bap or trap drums, deep 808 bass, confident rap vocals",
  rock: "rock band, driving electric guitars, live drums, bass, energetic vocals",
  electronic: "electronic dance music, four-on-the-floor kick, lush synth pads, euphoric build and drop",
  "r&b": "contemporary R&B, smooth soulful vocals, warm keys, laid-back groove",
  jazz: "jazz combo, upright bass, brushed drums, piano, saxophone",
  country: "country, acoustic and steel guitar, fiddle, heartfelt vocals",
  latin: "latin pop, reggaeton dembow rhythm, percussion, sunny vocals",
  "k-pop": "k-pop, polished production, layered vocals, dance beat",
  classical: "orchestral, strings, piano, cinematic",
  reggae: "reggae, offbeat guitar skank, deep bass, relaxed vocals",
  metal: "heavy metal, distorted guitars, double kick drums, powerful vocals",
  "lo-fi": "lo-fi hip-hop, dusty drums, mellow jazzy chords, vinyl crackle",
  folk: "folk, acoustic guitar, gentle vocals, warm and intimate",
};

const MOODS = ["uplifting", "nostalgic", "dreamy", "energetic", "bittersweet", "playful", "late-night", "hopeful", "moody", "carefree"];
const TEMPO: Record<string, [number, number]> = {
  pop: [100, 128],
  "hip-hop": [80, 98],
  rock: [110, 150],
  electronic: [118, 128],
  "r&b": [68, 96],
  "lo-fi": [70, 88],
  metal: [120, 180],
  reggae: [70, 90],
};

export function genreHint(genre: string): string {
  return GENRE_HINTS[genre.toLowerCase()] ?? `${genre} music`;
}

/** Keep lyrics as the music model expects them: section tags on their own lines, plain sung words. */
export function cleanLyrics(raw: string): string {
  const lines = raw
    .replace(/<think>[\s\S]*?<\/think>/g, "")
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.replace(/[*_`#>|~]/g, "").replace(/\p{Extended_Pictographic}/gu, "").replace(/\s+/g, " ").trim());
  const out: string[] = [];
  for (const line of lines) {
    if (!line) {
      if (out.length && out[out.length - 1] !== "") out.push("");
      continue;
    }
    const tag = /^\[([^\]]{1,30})\]$/.exec(line);
    if (tag) {
      if (out.length && out[out.length - 1] !== "") out.push("");
      out.push(`[${tag[1]!.trim()}]`);
    } else {
      out.push(line.replace(/\[[^\]]*\]/g, "").trim());
    }
  }
  return out.join("\n").trim().slice(0, 3000);
}

function clip(s: unknown, max: number): string {
  return String(s ?? "")
    .replace(/[\r\n]+/g, " ")
    .replace(/[*_`#]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/** Turn one brain reply into songs; drops anything unusable. */
export function toSongs(reply: unknown, genre: string, wantInstrumental: boolean[]): NewSong[] {
  const raw = (reply as { songs?: unknown })?.songs;
  if (!Array.isArray(raw)) return [];
  const out: NewSong[] = [];
  for (const [i, item] of raw.entries()) {
    const o = (item ?? {}) as Record<string, unknown>;
    const title = clip(o.title, 60);
    const caption = clip(o.caption ?? o.style ?? o.description, 400);
    if (!title || !caption) continue;
    const instrumental = wantInstrumental[i] ?? Boolean(o.instrumental);
    const lyrics = instrumental ? "[Instrumental]" : cleanLyrics(String(o.lyrics ?? ""));
    if (!instrumental && lyrics.replace(/\[[^\]]*\]/g, "").trim().length < 40) continue;
    const bpm = Number(o.bpm);
    out.push({
      genre,
      title,
      caption: caption.toLowerCase().includes(genre.toLowerCase()) ? caption : `${genre}, ${caption}`,
      lyrics,
      bpm: Number.isFinite(bpm) && bpm >= 30 && bpm <= 300 ? Math.round(bpm) : null,
      keyScale: clip(o.key ?? o.keyScale ?? o.key_scale, 20) || null,
      instrumental,
    });
  }
  return out;
}

export function briefPrompt(
  genre: string,
  count: number,
  instrumental: boolean[],
  pack: LanguagePack,
  seconds: number,
  avoidTitles: string[],
): { system: string; user: string } {
  const vocal = instrumental.map((inst, i) => `Song ${i + 1}: ${inst ? "instrumental (no lyrics)" : "with vocals"}`).join("\n");
  return {
    system: [
      `You are a songwriter and producer writing original songs for an AI-generated music radio channel.`,
      `Write all titles and lyrics in ${pack.name}.`,
      `Every song is new and original: never reuse or imitate lyrics, titles or melodies of existing songs, and never name real artists, bands or brands.`,
      `Keep it suitable for a general audience.`,
      `The caption describes the sound for a music model, in English: genre, instruments, mood, vocal style, production. No artist names.`,
      `Lyrics use section tags on their own lines, like [Verse 1], [Chorus], [Verse 2], [Bridge], [Outro]. About ${Math.round(seconds / 60)} minutes of song.`,
      `Reply as JSON: {"songs": [{"title": "...", "caption": "...", "bpm": 120, "key": "C Major", "lyrics": "[Verse 1]\\n..."}]}. For an instrumental song, lyrics is "".`,
    ].join("\n"),
    user: [
      `Genre: ${genre}. Typical sound: ${genreHint(genre)}.`,
      `Write ${count} songs that differ from each other in mood, tempo and subject.`,
      vocal,
      avoidTitles.length ? `Do not use these titles again: ${avoidTitles.slice(-30).join("; ")}.` : "",
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

/** Write a batch of song briefs with the brain; one retry, as small models sometimes ramble. */
export async function writeSongs(
  brain: BrainProvider,
  genre: string,
  instrumental: boolean[],
  pack: LanguagePack,
  seconds: number,
  avoidTitles: string[],
): Promise<NewSong[]> {
  const p = briefPrompt(genre, instrumental.length, instrumental, pack, seconds, avoidTitles);
  const messages = [
    { role: "system" as const, content: p.system },
    { role: "user" as const, content: p.user },
  ];
  const reply = await completeJson<unknown>(brain, messages, { maxTokens: 900 * instrumental.length + 400 });
  return toSongs(reply, genre, instrumental);
}

/** Without a brain: instrumental songs from the genre's palette, so the channel still works. */
export function templateSongs(genre: string, count: number, seed: number): NewSong[] {
  const [lo, hi] = TEMPO[genre.toLowerCase()] ?? [90, 124];
  const keys = ["C Major", "A Minor", "G Major", "E Minor", "D Major", "B Minor", "F Major", "D Minor"];
  const name = genre.replace(/(^|[\s-])\p{L}/gu, (m) => m.toUpperCase());
  return Array.from({ length: count }, (_, i) => {
    const mood = MOODS[(seed + i) % MOODS.length]!;
    return {
      genre,
      title: `${name} ${mood.replace(/(^|-)\p{L}/gu, (m) => m.toUpperCase())} No. ${seed + i + 1}`,
      caption: `${genreHint(genre)}, ${mood} mood, instrumental`,
      lyrics: "[Instrumental]",
      bpm: lo + Math.round(((seed + i) * 7919) % (hi - lo + 1)),
      keyScale: keys[(seed + i) % keys.length]!,
      instrumental: true,
    };
  });
}

/** Which songs of a genre are instrumental: spread evenly, rounded. */
export function instrumentalPlan(count: number, share: number): boolean[] {
  const n = Math.round(count * share);
  return Array.from({ length: count }, (_, i) => Math.floor(((i + 1) * n) / count) > Math.floor((i * n) / count));
}
