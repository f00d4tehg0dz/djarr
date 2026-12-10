/**
 * Clips in the voice library (for Chatterbox) and how well they suit a show.
 *
 * Imported clips (the Voice Creator catalog) come with a name, language,
 * gender, age and tags like "educational" or "documentary". A show lists
 * the kinds of voices it wants (its voiceTags) and casting picks from the
 * clips that match, best first.
 */

export interface LibraryClip {
  id: string;
  name?: string;
  role?: string;
  description?: string;
  lang?: string;
  gender?: string;
  age?: string;
  tags?: string[];
  origin?: string;
}

const words = (s: string | undefined) => (s ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Normalise a tag the way the catalog writes them: lowercase, hyphens for spaces. */
export const normTag = (t: string) => t.trim().toLowerCase().replace(/\s+/g, "-");

/**
 * How well a clip fits the wanted tags: 2 for each tag it carries, 1 for each
 * that turns up in its role or description ("science" in "Science explainer").
 * 0 = no match at all.
 */
export function clipScore(clip: LibraryClip, wanted: string[]): number {
  if (!wanted.length) return 0;
  const tags = new Set((clip.tags ?? []).map(normTag));
  const text = new Set([...words(clip.role), ...words(clip.description), ...words(clip.name)]);
  let score = 0;
  for (const w of wanted.map(normTag)) {
    if (!w) continue;
    if (tags.has(w)) score += 2;
    else if (w.split("-").every((part) => text.has(part))) score += 1;
  }
  return score;
}

/**
 * The clips that match, best first. Same-language clips win a tie, because a
 * reference clip's accent carries over into every language Chatterbox speaks.
 */
export function rankClips(clips: LibraryClip[], wanted: string[], lang: string): LibraryClip[] {
  const base = lang.toLowerCase().split("-")[0];
  return clips
    .map((clip, i) => ({ clip, i, score: clipScore(clip, wanted) + (clip.lang === base ? 0.5 : 0) }))
    .filter((x) => x.score >= 1)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((x) => x.clip);
}

export function clipGender(clip: LibraryClip | undefined): "female" | "male" | null {
  return clip?.gender === "female" || clip?.gender === "male" ? clip.gender : null;
}
