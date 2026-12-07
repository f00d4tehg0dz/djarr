import type { Db } from "../../db.js";
import type { Settings } from "../../settings.js";
import { JellyfinSource } from "./jellyfin.js";
import { PlexSource } from "./plex.js";
import { SubsonicSource } from "./subsonic.js";
import type { FetchLike, MusicSource } from "./types.js";

export type { MusicSource, RemoteTrack } from "./types.js";

export function enabledSources(s: Settings["sources"], fetchImpl: FetchLike = fetch): MusicSource[] {
  const out: MusicSource[] = [];
  if (s.navidrome.enabled && s.navidrome.url) out.push(new SubsonicSource(s.navidrome, fetchImpl));
  if (s.jellyfin.enabled && s.jellyfin.url) out.push(new JellyfinSource(s.jellyfin, fetchImpl));
  if (s.plex.enabled && s.plex.url) out.push(new PlexSource(s.plex, fetchImpl));
  return out;
}

export interface SyncResult {
  source: string;
  seen: number;
  added: number;
  missing: number;
  error?: string;
}

/** Mirror one media server's catalogue into the tracks table. */
export async function syncSource(db: Db, source: MusicSource): Promise<SyncResult> {
  const result: SyncResult = { source: source.name, seen: 0, added: 0, missing: 0 };
  const known = new Set(
    (db.prepare("SELECT path FROM tracks WHERE source = ?").all(source.name) as { path: string }[]).map((r) => r.path),
  );
  const seen = new Set<string>();
  const upsert = db.prepare(
    `INSERT INTO tracks (path, title, artist, album, genre, year, duration, mtime, missing, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?)
     ON CONFLICT(path) DO UPDATE SET title = excluded.title, artist = excluded.artist, album = excluded.album,
       genre = excluded.genre, year = excluded.year, duration = excluded.duration, missing = 0`,
  );
  try {
    for await (const t of source.list()) {
      const id = source instanceof PlexSource ? PlexSource.encodeId(t.id, source.partFor(t.id) ?? "") : t.id;
      const path = `${source.name}:${id}`;
      seen.add(path);
      result.seen++;
      if (!known.has(path)) result.added++;
      upsert.run(path, t.title || "Untitled", t.artist, t.album, t.genre, t.year, t.duration, source.name);
    }
  } catch (err) {
    // Leave the catalogue as it was; a flaky server shouldn't empty the library.
    return { ...result, error: (err as Error).message };
  }
  const mark = db.prepare("UPDATE tracks SET missing = 1 WHERE path = ? AND missing = 0");
  for (const path of known) if (!seen.has(path) && mark.run(path).changes) result.missing++;
  return result;
}

/** Turn a stored track path into something playout can open. */
export function playablePath(path: string, sources: MusicSource[]): string {
  const m = path.match(/^(navidrome|jellyfin|plex):(.+)$/);
  if (!m) return path;
  const source = sources.find((s) => s.name === m[1]);
  if (!source) throw new Error(`${m[1]} is not configured any more`);
  return source.streamUrl(m[2]!);
}

/** Cover art URL for a media-server track, or null for local files and servers without one. */
export function coverUrlFor(path: string, sources: MusicSource[]): string | null {
  const m = path.match(/^(navidrome|jellyfin|plex):(.+)$/);
  if (!m) return null;
  const source = sources.find((s) => s.name === m[1]);
  return source?.coverUrl ? source.coverUrl(m[2]!) : null;
}
