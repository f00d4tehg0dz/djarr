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

/** Prompt lines for the style. Empty for plain TTS. */
export function styleLines(style: SpeechStyle): string[] {
  if (!style.natural) return [];
  const lines = [
    "A very natural, expressive voice reads this, so write it the way people really talk on the radio, not the way they write:",
    "- contractions, short sentences mixed with longer ones, the odd sentence that trails off or restarts",
    "- pauses with commas, ellipses (...) and dashes (—) where a person would breathe or think",
    "- a few natural fillers like \"well\", \"okay so\", \"honestly\", \"you know\", but no more than one or two",
    "- exclamation marks only when you'd really raise your voice; question marks where the pitch goes up",
  ];
  if (style.tags)
    lines.push(
      `- you may add at most two sound cues where they would really happen, written exactly like this: ${SOUND_TAGS.slice(0, 5)
        .map((t) => `[${t}]`)
        .join(" ")}. Nothing else ever goes in square brackets.`,
    );
  return lines;
}

const TAG_RE = new RegExp(`\\[(${SOUND_TAGS.join("|")})\\]`, "gi");
const MAX_TAGS = 3;

/** Swap allowed cues for placeholders a sanitiser won't touch, and back. Extra cues beyond MAX_TAGS are dropped. */
export function protectTags(text: string): { text: string; restore: (s: string) => string } {
  const found: string[] = [];
  const out = text.replace(TAG_RE, (_m, tag: string) => {
    if (found.length >= MAX_TAGS) return " ";
    found.push(tag.toLowerCase());
    return ` ⁣${found.length - 1}⁣ `;
  });
  return {
    text: out,
    restore: (s) => s.replace(/⁣(\d+)⁣/g, (_m, i: string) => `[${found[Number(i)]}]`).replace(/\s+/g, " ").replace(/ ([.,!?;:])/g, "$1").trim(),
  };
}
