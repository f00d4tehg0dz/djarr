import { readdir, stat } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { parseFile } from "music-metadata";
import type { Db } from "../db.js";

const AUDIO = new Set([".mp3", ".flac", ".ogg", ".opus", ".m4a", ".aac", ".wav", ".aiff"]);

export interface ScanResult {
  scanned: number;
  added: number;
  updated: number;
  missing: number;
  failed: number;
}

async function* walk(dir: string): AsyncGenerator<string> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) yield* walk(full);
    else if (e.isFile() && AUDIO.has(extname(e.name).toLowerCase())) yield full;
  }
}

/** "Artist - Title.mp3" when a file has no tags. */
export function guessFromFilename(path: string): { artist: string; title: string } {
  const name = basename(path, extname(path)).replace(/^\d+[\s._-]+/, "");
  const parts = name.split(" - ");
  if (parts.length >= 2) return { artist: parts[0]!.trim(), title: parts.slice(1).join(" - ").trim() };
  return { artist: "", title: name.trim() };
}

/** Index a music folder into the tracks table. Incremental by mtime. */
export async function scanLibrary(db: Db, root: string, log?: (msg: string) => void): Promise<ScanResult> {
  const result: ScanResult = { scanned: 0, added: 0, updated: 0, missing: 0, failed: 0 };
  const known = new Map<string, number>();
  for (const row of db.prepare("SELECT path, mtime FROM tracks WHERE source = 'local'").all() as { path: string; mtime: number }[]) {
    known.set(row.path, row.mtime);
  }
  const seen = new Set<string>();
  const upsert = db.prepare(
    `INSERT INTO tracks (path, title, artist, album, genre, year, duration, bpm, mtime, missing)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
     ON CONFLICT(path) DO UPDATE SET title = excluded.title, artist = excluded.artist,
       album = excluded.album, genre = excluded.genre, year = excluded.year,
       duration = excluded.duration, bpm = excluded.bpm, mtime = excluded.mtime, missing = 0`,
  );

  for await (const path of walk(root)) {
    seen.add(path);
    result.scanned++;
    const { mtimeMs } = await stat(path);
    const previous = known.get(path);
    if (previous !== undefined && previous === mtimeMs) continue;
    try {
      const meta = await parseFile(path, { duration: true, skipCovers: true });
      const fallback = guessFromFilename(path);
      const c = meta.common;
      upsert.run(
        path,
        c.title?.trim() || fallback.title,
        (c.artist ?? c.albumArtist ?? fallback.artist).trim(),
        c.album?.trim() ?? "",
        (c.genres ?? []).join(", "),
        c.year ?? null,
        meta.format.duration ?? null,
        c.bpm ?? null,
        mtimeMs,
      );
      if (previous === undefined) result.added++;
      else result.updated++;
    } catch (err) {
      result.failed++;
      log?.(`could not read ${path}: ${(err as Error).message}`);
    }
  }

  const mark = db.prepare("UPDATE tracks SET missing = 1 WHERE path = ? AND missing = 0");
  for (const path of known.keys()) {
    if (!seen.has(path) && mark.run(path).changes) result.missing++;
  }
  return result;
}
