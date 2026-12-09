/**
 * Genre matching for stations.
 *
 * File tags are messy: plenty of libraries (and Plex, which uses AllMusic's
 * categories) tag rock and pop alike as "Pop/Rock", or stack several genres
 * in one tag ("Rock; Pop"). Matching "pop" inside those puts Guns N' Roses on
 * a pop station. So when we know an artist's genres from MusicBrainz (looked
 * up alongside the hits), those decide, and a multi-genre tag is ignored.
 * Without them we fall back to the tag, loosely.
 */

const norm = (s: string) => s.toLowerCase().replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();

/** "Pop/Rock" -> ["pop", "rock"]; "Rock; Pop" -> ["rock", "pop"]. */
export function splitTag(tag: string): string[] {
  return tag
    .split(/\s*(?:\/|;|,|\||\s&\s)\s*/)
    .map(norm)
    .filter(Boolean);
}

/**
 * Is `genre` a kind of `wanted`? Genre names put the main word last: "hard
 * rock" and "punk rock" are rock, "dance-pop" is pop, but "pop punk" is punk
 * and "pop rock" is rock.
 */
export function isKindOf(genre: string, wanted: string): boolean {
  const g = norm(genre);
  const w = norm(wanted);
  return !!w && (g === w || g.endsWith(` ${w}`));
}

/** How many of an artist's MusicBrainz genres count (they come most-voted first). */
const ARTIST_GENRES = 3;

/**
 * A test for "does this song belong on a station that wants these genres".
 * `artistGenres` gives an artist's MusicBrainz genres (most voted first), or
 * undefined when we haven't looked them up.
 */
export function genreMatcher(wanted: string[], artistGenres: (artist: string) => string[] | undefined = () => undefined) {
  const want = wanted.map(norm).filter(Boolean);
  return (t: { genre: string; artist: string }): boolean => {
    if (!want.length) return true;
    const known = artistGenres(t.artist);
    const parts = splitTag(t.genre);
    if (known && known.length) {
      const top = known.slice(0, ARTIST_GENRES);
      if (want.some((w) => top.some((g) => isKindOf(g, w)))) return true;
      // The file's own tag still counts when it names one genre.
      return parts.length === 1 && want.some((w) => isKindOf(parts[0]!, w));
    }
    const tag = norm(t.genre);
    return want.some((w) => tag.includes(w));
  };
}
