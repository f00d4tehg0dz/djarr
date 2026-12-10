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
}

export const PLAIN: SpeechStyle = { natural: false, tags: false };

export function speechStyle(engines: (string | null | undefined)[], lang: string): SpeechStyle {
  const natural = engines.some((e) => e === "chatterbox");
  return { natural, tags: natural && lang.toLowerCase().split("-")[0] === "en" };
}

/**
 * Pauses djarr itself puts in: the Chatterbox service cuts the line at these
 * and drops in real silence, because Chatterbox has no pause control of its
 * own (it reads "…" as a comma and "—" as a hyphen). Other engines never see them.
 */
export const PAUSE_TAGS = ["pause", "long pause"] as const;

/** Prompt lines for the style. Empty for plain TTS. */
export function styleLines(style: SpeechStyle): string[] {
  if (!style.natural) return [];
  const lines = [
    "A very natural, expressive voice (Chatterbox) reads this. Write it the way people really talk on the radio, and write it for that voice:",
    "- contractions, short sentences mixed with longer ones, the odd sentence that trails off or restarts",
    "- a few natural fillers like \"well\", \"okay so\", \"honestly\", \"you know\", but no more than one or two",
    "- punctuation is the only direction it gets: a comma is a quick breath, a full stop is a beat, a question mark lifts the pitch, an exclamation mark adds energy (use it only when you'd really raise your voice)",
    "- ellipses and long dashes are only read as a comma, and colons and semicolons too, so don't count on them for a real pause",
    "- for a real pause, like a beat before a punchline, letting something sink in, or someone thinking before they answer, write [pause] (half a second) or [long pause] (about a second) between two sentences. At most two in a line, and most lines need none",
    "- write numbers, times, money and abbreviations the way they're said: \"ten thirty\", \"twenty bucks\", \"doctor\", not 10:30, $20, Dr.",
    "- no ALL CAPS, no parentheses, no lists; emphasis comes from word choice and short sentences",
  ];
  if (style.tags)
    lines.push(
      `- you may add at most two sound cues in a line where they would really happen, written exactly like this: ${SOUND_TAGS.slice(0, 5)
        .map((t) => `[${t}]`)
        .join(" ")}. Put them where the sound happens, next to the words that cause it, never two in a row.`,
    );
  lines.push(`- nothing else ever goes in square brackets${style.tags ? "" : " apart from [pause] and [long pause]"}.`);
  return lines;
}

const TAG_RE = new RegExp(`\\[(${SOUND_TAGS.join("|")})\\]`, "gi");
const PAUSE_RE = /\[\s*(long pause|pause|beat|long beat)\s*\]/gi;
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
      found.push(tag.toLowerCase().startsWith("long") ? "long pause" : "pause");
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
        .replace(/^(\[(?:long )?pause\]\s*)+|(\s*\[(?:long )?pause\])+$/g, "")
        .trim(),
  };
}
