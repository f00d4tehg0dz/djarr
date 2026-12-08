import type { Db } from "../db.js";

export interface Track {
  id: number;
  path: string;
  title: string;
  artist: string;
  album: string;
  genre: string;
  year: number | null;
  duration: number | null;
  bpm: number | null;
  source: string;
  /** 0..1, how much of a hit it is (see library/hits.ts). null = not scored yet. */
  hit: number | null;
}

const COLUMNS = "id, path, title, artist, album, genre, year, duration, bpm, source, hit";

export class TrackRepo {
  constructor(private db: Db) {}

  count(): number {
    return (this.db.prepare("SELECT count(*) AS n FROM tracks WHERE missing = 0").get() as { n: number }).n;
  }

  get(id: number): Track | undefined {
    return this.db.prepare(`SELECT ${COLUMNS} FROM tracks WHERE id = ?`).get(id) as Track | undefined;
  }

  byPath(path: string): Track | undefined {
    return this.db.prepare(`SELECT ${COLUMNS} FROM tracks WHERE path = ?`).get(path) as Track | undefined;
  }

  countsBySource(): Record<string, number> {
    const rows = this.db
      .prepare("SELECT source, count(*) AS n FROM tracks WHERE missing = 0 GROUP BY source")
      .all() as { source: string; n: number }[];
    return Object.fromEntries(rows.map((r) => [r.source, r.n]));
  }

  all(): Track[] {
    return this.db.prepare(`SELECT ${COLUMNS} FROM tracks WHERE missing = 0`).all() as unknown as Track[];
  }

  /**
   * Tracks that are fair game right now: not played in the last `trackGap`
   * plays and not by an artist heard in the last `artistGap` plays.
   */
  eligible(trackGap: number, artistGap: number): Track[] {
    return this.db
      .prepare(
        `SELECT ${COLUMNS} FROM tracks t
         WHERE t.missing = 0
           AND t.id NOT IN (
             SELECT track_id FROM plays WHERE kind = 'track' AND channel = 'radio' AND track_id IS NOT NULL
             ORDER BY id DESC LIMIT ?)
           AND lower(t.artist) NOT IN (
             SELECT lower(artist) FROM plays WHERE kind = 'track' AND channel = 'radio'
             ORDER BY id DESC LIMIT ?)`,
      )
      .all(trackGap, artistGap) as unknown as Track[];
  }
}

export function describe(t: Pick<Track, "title" | "artist">): string {
  return t.artist ? `${t.title} by ${t.artist}` : t.title;
}
