import type { Track } from "./tracks.js";

/** What a listener asked for, as the brain (or the keyword fallback) understood it. */
export interface MusicQuery {
  artist?: string | null;
  title?: string | null;
  genre?: string | null;
  mood?: string | null;
  yearFrom?: number | null;
  yearTo?: number | null;
  keywords?: string[];
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

function overlap(needle: string, hay: string): number {
  const n = norm(needle);
  const h = norm(hay);
  if (!n || !h) return 0;
  if (h === n) return 1;
  if (h.includes(n)) return 0.8;
  const words = n.split(" ").filter((w) => w.length > 1);
  if (!words.length) return 0;
  const hits = words.filter((w) => h.split(" ").includes(w)).length;
  return (hits / words.length) * 0.6;
}

/** Score every track against a query and return the best matches first. */
export function searchTracks(tracks: Track[], q: MusicQuery, limit = 10): { track: Track; score: number }[] {
  const scored = tracks.map((track) => {
    let score = 0;
    if (q.artist) score += 3 * overlap(q.artist, track.artist);
    if (q.title) score += 3 * overlap(q.title, track.title);
    if (q.genre) score += 1.5 * overlap(q.genre, track.genre);
    if (q.yearFrom || q.yearTo) {
      const y = track.year;
      if (y && y >= (q.yearFrom ?? 0) && y <= (q.yearTo ?? 9999)) score += 1.5;
    }
    for (const k of q.keywords ?? []) {
      score += 0.7 * Math.max(overlap(k, track.title), overlap(k, track.artist), overlap(k, track.album), overlap(k, track.genre));
    }
    return { track, score };
  });
  return scored
    .filter((s) => s.score > 0.5)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/** Crude parse used when no brain is available: "X by Y", decades, keywords. */
export function keywordQuery(text: string): MusicQuery {
  const q: MusicQuery = { keywords: [] };
  const by = text.match(/^(?:play\s+)?(.+?)\s+by\s+(.+)$/i);
  if (by) {
    q.title = by[1]!.trim();
    q.artist = by[2]!.trim();
  }
  const decade = text.match(/\b(?:19|20)?(\d)0s\b/);
  if (decade) {
    const d = Number(decade[1]);
    const start = d >= 3 ? 1900 + d * 10 : 2000 + d * 10;
    q.yearFrom = start;
    q.yearTo = start + 9;
  }
  q.keywords = norm(text)
    .split(" ")
    .filter((w) => w.length > 2 && !STOP.has(w));
  return q;
}

const STOP = new Set([
  "play", "please", "some", "something", "song", "songs", "track", "music", "the", "and", "for", "from",
  "can", "you", "could", "would", "like", "want", "with", "that", "this", "any", "more", "bit", "little",
]);
