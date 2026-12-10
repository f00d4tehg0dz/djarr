/**
 * How scripts are written for the voice that will read them. Chatterbox can
 * act a script out (pauses, sighs, a laugh in the right place), so when it's
 * on air the brain writes for a performer instead of a robot.
 */

/** Sound cues Chatterbox's English models perform. Other engines never see them. */
export const SOUND_TAGS = ["laugh", "chuckle", "sigh", "gasp", "clear throat", "cough", "groan", "sniff", "shush"] as const;

export interface SpeechStyle {
  /** Write for an expressive voice: natural rhythm, pauses, fillers. */
  natural: boolean;
  /** Sound cues like [laugh] are allowed (Chatterbox, English). */
  tags: boolean;
  /** Base language of the script, so the brain gets fillers people really say in it. */
  lang?: string;
}

export const PLAIN: SpeechStyle = { natural: false, tags: false };

export function speechStyle(engines: (string | null | undefined)[], lang: string): SpeechStyle {
  const natural = engines.some((e) => e === "chatterbox");
  const base = lang.toLowerCase().split("-")[0]!;
  return natural ? { natural, tags: base === "en", lang: base } : { natural, tags: false };
}

/**
 * Pauses djarr itself puts in: the Chatterbox service cuts the line at these
 * and drops in real silence, because Chatterbox has no pause control of its
 * own (it reads "…" as a comma and "—" as a hyphen). Other engines never see them.
 *   [short pause] ~0.4 s, a hesitation after "um"
 *   [pause]       ~0.8 s, thinking, a beat before a punchline
 *   [long pause]  ~1.5 s, letting something land, working up to saying it
 */
export const PAUSE_TAGS = ["short pause", "pause", "long pause"] as const;

/**
 * Fillers people really use, per language, for the prompt. The Chatterbox
 * service has its own list and adds a beat after them when the script forgot.
 */
export const FILLERS: Record<string, { hesitate: string[]; think: string[] }> = {
  en: { hesitate: ["um", "uh", "well", "you know", "I mean"], think: ["let me think", "how do I put this", "where do I even start"] },
  es: { hesitate: ["eh", "este", "bueno", "pues", "o sea"], think: ["a ver", "déjame pensar", "cómo te lo digo"] },
  fr: { hesitate: ["euh", "ben", "bon", "enfin", "tu vois"], think: ["voyons", "comment dire", "laisse-moi réfléchir"] },
  pt: { hesitate: ["hum", "éh", "tipo", "bem", "olha"], think: ["deixa eu pensar", "como é que eu digo", "por onde começo"] },
  de: { hesitate: ["äh", "ähm", "naja", "tja", "weißt du"], think: ["lass mich überlegen", "wie soll ich sagen", "wo fang ich an"] },
  ja: { hesitate: ["えっと", "あの", "うーん", "まあ", "なんか"], think: ["そうですね", "なんて言うか", "どう言えばいいか"] },
};

const quote = (words: string[]) => words.map((w) => `"${w}"`).join(", ");

/** Prompt lines for the style. Empty for plain TTS. */
export function styleLines(style: SpeechStyle): string[] {
  if (!style.natural) return [];
  const fillers = FILLERS[style.lang ?? "en"] ?? FILLERS.en!;
  const lines = [
    "A very natural, expressive voice (Chatterbox) reads this. Write it the way people really talk on the radio, and write it for that voice:",
    "- contractions, short sentences mixed with longer ones, the odd sentence that trails off or restarts",
    "- punctuation is the only direction it gets: a comma is a quick breath, a full stop is a beat, a question mark lifts the pitch, an exclamation mark adds energy (use it only when you'd really raise your voice)",
    "- ellipses and long dashes are only read as a comma, and colons and semicolons too, so don't count on them for a real pause",
    "- real pauses are written in square brackets between words, and they are real silence on air: [short pause] is a hesitation (under half a second), [pause] is someone thinking or a beat before a punchline (most of a second), [long pause] is letting something land or working up to say something hard (a second and a half)",
    `- people hesitate. Use fillers people really say${style.lang && style.lang !== "en" ? " in this language" : ""}, like ${quote(fillers.hesitate)}, with a comma and a [short pause] right after: "${fillers.hesitate[0]![0]!.toUpperCase()}${fillers.hesitate[0]!.slice(1)}, [short pause] ..."`,
    `- someone working something out says it out loud, like ${quote(fillers.think)}, then a [pause] before the answer`,
    "- callers hesitate the most (they're nervous and it's personal), guests a little, and the host hardly ever; a big admission gets a [long pause] before it",
    "- keep it real, not a tic: at most one filler and three pauses in a line, and most lines have none",
    "- write numbers, times, money and abbreviations the way they're said: \"ten thirty\", \"twenty bucks\", \"doctor\", not 10:30, $20, Dr.",
    "- no ALL CAPS, no parentheses, no lists; emphasis comes from word choice and short sentences",
  ];
  if (style.tags)
    lines.push(
      `- you may add at most two sound cues in a line where they would really happen, written exactly like this: ${SOUND_TAGS.slice(0, 5)
        .map((t) => `[${t}]`)
        .join(" ")}. Put them where the sound happens, next to the words that cause it, never two in a row.`,
    );
  lines.push(`- nothing else ever goes in square brackets${style.tags ? "" : " apart from [short pause], [pause] and [long pause]"}.`);
  return lines;
}

const TAG_RE = new RegExp(`\\[(${SOUND_TAGS.join("|")})\\]`, "gi");
const PAUSE_RE = /\[\s*((?:short|long)\s+(?:pause|beat)|pause|beat)\s*\]/gi;
const MAX_TAGS = 3;
const MAX_PAUSES = 3;

/**
 * Swap allowed cues for placeholders a sanitiser won't touch, and back.
 * Sound cues beyond MAX_TAGS and pauses beyond MAX_PAUSES are dropped.
 */
export function protectTags(text: string, opts: { sounds?: boolean; pauses?: boolean } = { sounds: true }): { text: string; restore: (s: string) => string } {
  const found: string[] = [];
  let sounds = 0;
  let pauses = 0;
  let out = text;
  if (opts.sounds)
    out = out.replace(TAG_RE, (_m, tag: string) => {
      if (++sounds > MAX_TAGS) return " ";
      found.push(tag.toLowerCase());
      return ` \u2063${found.length - 1}\u2063 `;
    });
  if (opts.pauses)
    out = out.replace(PAUSE_RE, (_m, tag: string) => {
      if (++pauses > MAX_PAUSES) return " ";
      const t = tag.toLowerCase().replace(/\s+/g, " ");
      found.push(t.startsWith("long") ? "long pause" : t.startsWith("short") ? "short pause" : "pause");
      return ` \u2063${found.length - 1}\u2063 `;
    });
  return {
    text: out,
    restore: (s) =>
      s
        .replace(/\u2063(\d+)\u2063/g, (_m, i: string) => `[${found[Number(i)]}]`)
        .replace(/\s+/g, " ")
        .replace(/ ([.,!?;:])/g, "$1")
        // A pause at the very start or end of a line does nothing useful.
        .replace(/^(\[(?:long |short )?pause\]\s*)+|(\s*\[(?:long |short )?pause\])+$/g, "")
        .trim(),
  };
}
