import type { Db } from "../db.js";
import type { SettingsStore } from "../settings.js";
import { mbFetch } from "./musicbrainz.js";

/**
 * Which songs in the library are the hits.
 *
 * Every track gets a score from 0 to 1 in tracks.hit:
 *  - From your own files: songs that turn up on more than one album (the
 *    single, the album, the best-of) or on a greatest-hits album score high;
 *    remixes, live takes, demos, interludes and skits score low.
 *  - From ListenBrainz (free, open data from millions of listens): each
 *    artist's most-played recordings. One lookup per artist, cached for a
 *    month, run slowly in the background.
 * The picker then plays mostly hits, with deep cuts mixed in.
 */

const USER_AGENT = "djarr/0.1 ( https://github.com/f00d4tehg0dz/djarr )";
/** An artist's top N recordings on ListenBrainz count as hits. */
const TOP_N = 12;
const RECHECK_DAYS = 30;

/** A hit for the picker: at or above this score. */
export const HIT_THRESHOLD = 0.6;

const NOT_A_HIT =
  /\b(remix|rmx|mix\b|dub\b|live\b|demo|instrumental|interlude|intro\b|outro\b|skit|reprise|acoustic|karaoke|commentary|rehearsal|session|take \d|alt(ernate)? (take|version)|a cappella|acapella|bonus|voice ?memo)\b/i;
const BEST_OF = /\b(greatest hits|best of|the very best|the hits|hits collection|singles collection|the singles|number ones|#1s)\b/i;

/** Album name without editions, so "Album (Deluxe)" and "Album" are one album. */
export function normAlbum(album: string): string {
  return album
    .toLowerCase()
    .replace(/\s*[([].*?[)\]]\s*/g, " ")
    .replace(/\b(deluxe|expanded|remaster(ed)?|anniversary|special|bonus|edition|version|super|collector'?s|\d{4})\b/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Lowercase title without brackets, "feat." credits and remaster notes, for matching. */
export function normTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/\s*[([].*?[)\]]\s*/g, " ")
    .replace(/\s+-\s+.*(remaster|version|edit|mono|stereo|single).*$/i, "")
    .replace(/\b(feat\.?|ft\.?|featuring)\b.*$/, "")
    .replace(/[’']/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function normArtist(artist: string): string {
  return artist
    .toLowerCase()
    .replace(/\b(feat\.?|ft\.?|featuring|&|and|with|x)\b.*$/, "")
    .replace(/^the\s+/, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

interface Row {
  id: number;
  title: string;
  artist: string;
  album: string;
}

/**
 * The offline score for one artist's tracks, from the shape of the library
 * alone. Base 0.35; +0.15 per extra album a song appears on (max +0.4);
 * +0.35 on a best-of; 0.05 for remixes, live takes and the like.
 */
export function localScores(rows: Row[]): Map<number, number> {
  const albumsByTitle = new Map<string, Set<string>>();
  for (const r of rows) {
    // Remix and live albums don't make the original a hit.
    if (NOT_A_HIT.test(r.title) || NOT_A_HIT.test(r.album)) continue;
    const k = normTitle(r.title);
    if (!albumsByTitle.has(k)) albumsByTitle.set(k, new Set());
    albumsByTitle.get(k)!.add(normAlbum(r.album));
  }
  // A song that made a best-of is a hit on its original album too.
  const onBestOf = new Set(rows.filter((r) => BEST_OF.test(r.album) && !NOT_A_HIT.test(r.title)).map((r) => normTitle(r.title)));
  const out = new Map<number, number>();
  for (const r of rows) {
    if (NOT_A_HIT.test(r.title) || NOT_A_HIT.test(r.album)) {
      out.set(r.id, 0.05);
      continue;
    }
    // Alone, a song on two albums is a maybe; on three, or on a best-of, it's a hit.
    let score = 0.35;
    const albums = albumsByTitle.get(normTitle(r.title))?.size ?? 1;
    score += Math.min(0.4, (albums - 1) * 0.15);
    if (onBestOf.has(normTitle(r.title))) score += 0.35;
    out.set(r.id, Math.min(1, score));
  }
  return out;
}

/** Scores from an artist's top recordings (most played first). */
export function onlineScores(rows: Row[], top: string[]): Map<number, number> {
  const rank = new Map<string, number>();
  top.slice(0, 50).forEach((name, i) => {
    const k = normTitle(name);
    if (k && !rank.has(k)) rank.set(k, i);
  });
  const out = new Map<number, number>();
  for (const r of rows) {
    if (NOT_A_HIT.test(r.title)) {
      out.set(r.id, 0.05);
      continue;
    }
    const i = rank.get(normTitle(r.title));
    // Top N: 1.0 sliding to 0.65. Known but further down: 0.45 to 0.3. Unknown: 0.25.
    out.set(r.id, i === undefined ? 0.25 : i < TOP_N ? 1 - (i / TOP_N) * 0.35 : Math.max(0.3, 0.45 - (i - TOP_N) * 0.005));
  }
  return out;
}

export interface HitsStatus {
  artists: number;
  checked: number;
  found: number;
  hits: number;
  running: boolean;
  lastError: string | null;
}

export class HitsService {
  private running = false;
  private lastError: string | null = null;
  private stopFlag = false;

  constructor(
    private deps: {
      db: Db;
      settings: SettingsStore;
      fetchImpl?: typeof fetch;
      log?: (msg: string) => void;
      gapMs?: number;
    },
  ) {}

  private get fetchImpl(): typeof fetch {
    return this.deps.fetchImpl ?? fetch;
  }

  /** Every artist with tracks, keyed the way we match them. */
  private artists(): Map<string, { name: string; rows: Row[] }> {
    const rows = this.deps.db
      .prepare("SELECT id, title, artist, album FROM tracks WHERE missing = 0 AND artist != ''")
      .all() as unknown as Row[];
    const out = new Map<string, { name: string; rows: Row[] }>();
    for (const r of rows) {
      const k = normArtist(r.artist);
      if (!k) continue;
      if (!out.has(k)) out.set(k, { name: r.artist, rows: [] });
      out.get(k)!.rows.push(r);
    }
    return out;
  }

  /** Score the whole library from local evidence (fast, no network). Keeps online scores already found. */
  scoreLocal(): void {
    const { db } = this.deps;
    const known = new Map(
      (db.prepare("SELECT artist_key, top FROM artist_hits WHERE top IS NOT NULL").all() as { artist_key: string; top: string }[]).map((r) => [
        r.artist_key,
        JSON.parse(r.top) as string[],
      ]),
    );
    const update = db.prepare("UPDATE tracks SET hit = ? WHERE id = ?");
    db.exec("BEGIN");
    try {
      for (const [key, a] of this.artists()) {
        const local = localScores(a.rows);
        const top = known.get(key);
        const online = top ? onlineScores(a.rows, top) : null;
        for (const r of a.rows) {
          // Online data wins, but a song on a best-of or several albums keeps some credit.
          const l = local.get(r.id)!;
          const score = online ? Math.max(online.get(r.id)!, l >= HIT_THRESHOLD ? l - 0.05 : 0) : l;
          update.run(Math.round(score * 100) / 100, r.id);
        }
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  /** Each looked-up artist's MusicBrainz genres, most voted first, keyed like normArtist. */
  artistGenres(): Map<string, string[]> {
    const rows = this.deps.db.prepare("SELECT artist_key, genres FROM artist_hits WHERE genres IS NOT NULL").all() as { artist_key: string; genres: string }[];
    return new Map(rows.map((r) => [r.artist_key, JSON.parse(r.genres) as string[]]));
  }

  /** Genres for an artist name, for station filters. Cached briefly so a station tick reads the table once. */
  genresOf(): (artist: string) => string[] | undefined {
    const now = Date.now();
    if (!this.genreCache || now - this.genreCache.at > 60_000) this.genreCache = { at: now, map: this.artistGenres() };
    const map = this.genreCache.map;
    return (artist) => map.get(normArtist(artist));
  }
  private genreCache: { at: number; map: Map<string, string[]> } | null = null;

  status(): HitsStatus {
    const { db } = this.deps;
    const artists = this.artists().size;
    const c = db.prepare("SELECT count(*) AS checked, sum(top IS NOT NULL) AS found FROM artist_hits").get() as { checked: number; found: number | null };
    const hits = (db.prepare("SELECT count(*) AS n FROM tracks WHERE missing = 0 AND hit >= ?").get(HIT_THRESHOLD) as { n: number }).n;
    return { artists, checked: c.checked, found: c.found ?? 0, hits, running: this.running, lastError: this.lastError };
  }

  stop(): void {
    this.stopFlag = true;
  }

  /**
   * Look up artists we haven't checked in a month, biggest first, one at a
   * time. Safe to call often: concurrent calls do nothing.
   */
  async refresh(opts: { force?: boolean } = {}): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.stopFlag = false;
    try {
      this.scoreLocal();
      const s = this.deps.settings.get().hits;
      if (!s.online) return;
      const { db } = this.deps;
      const checked = new Map(
        (db.prepare("SELECT artist_key, checked_at, genres FROM artist_hits").all() as { artist_key: string; checked_at: string; genres: string | null }[]).map((r) => [
          r.artist_key,
          // Rows from before genres were looked up count as due.
          r.genres === null ? 0 : Date.parse(`${r.checked_at.replace(" ", "T")}Z`),
        ]),
      );
      const due = [...this.artists()]
        .filter(([k]) => opts.force || !checked.has(k) || Date.now() - checked.get(k)! > RECHECK_DAYS * 86_400_000)
        .sort((a, b) => b[1].rows.length - a[1].rows.length);
      if (!due.length) return;
      this.deps.log?.(`Hits: looking up ${due.length} artist${due.length === 1 ? "" : "s"} on MusicBrainz and ListenBrainz`);
      const save = db.prepare(
        "INSERT INTO artist_hits (artist_key, mbid, top, genres, checked_at) VALUES (?, ?, ?, ?, datetime('now')) ON CONFLICT(artist_key) DO UPDATE SET mbid = excluded.mbid, top = excluded.top, genres = excluded.genres, checked_at = excluded.checked_at",
      );
      // Genres only, with an old date so the hits get looked up again once ListenBrainz lets us in.
      const saveGenres = db.prepare(
        "INSERT INTO artist_hits (artist_key, mbid, top, genres, checked_at) VALUES (?, ?, NULL, ?, '1970-01-01 00:00:00') ON CONFLICT(artist_key) DO UPDATE SET mbid = excluded.mbid, genres = excluded.genres, checked_at = '1970-01-01 00:00:00'",
      );
      let failures = 0;
      let listenbrainzLocked = false;
      for (const [key, a] of due) {
        if (this.stopFlag || !this.deps.settings.get().hits.online) break;
        try {
          const mbid = await this.artistMbid(a.name);
          const genres = mbid ? await this.genres(mbid) : [];
          if (listenbrainzLocked) {
            saveGenres.run(key, mbid, JSON.stringify(genres));
            continue;
          }
          let top: string[] | null = null;
          try {
            top = mbid ? await this.topRecordings(mbid) : null;
          } catch (err) {
            if (!/ answered 401/.test((err as Error).message)) throw err;
            // ListenBrainz wants a token: keep collecting genres, skip the hits until one is set.
            listenbrainzLocked = true;
            this.lastError =
              "ListenBrainz asked for a token (401). Paste yours under Music → Hits (free at listenbrainz.org/settings); genres are still being looked up.";
            this.deps.log?.(`Hits: ${this.lastError}`);
            saveGenres.run(key, mbid, JSON.stringify(genres));
            continue;
          }
          save.run(key, mbid, top && top.length ? JSON.stringify(top) : null, JSON.stringify(genres));
          failures = 0;
          this.lastError = null;
        } catch (err) {
          // A network blip or rate limit: leave this artist for next time.
          this.lastError = (err as Error).message;
          if (++failures >= 5) {
            this.deps.log?.(`Hits: stopping for now, lookups keep failing: ${this.lastError}`);
            break;
          }
        }
      }
      this.scoreLocal();
      this.deps.log?.(`Hits: ${this.status().hits} songs marked as hits`);
    } finally {
      this.running = false;
    }
  }

  private async pause(): Promise<void> {
    await new Promise((r) => setTimeout(r, this.deps.gapMs ?? 1500));
  }

  private async get(url: string, headers: Record<string, string> = {}): Promise<unknown> {
    await this.pause();
    const res = await this.fetchImpl(url, { headers: { "user-agent": USER_AGENT, accept: "application/json", ...headers }, signal: AbortSignal.timeout(20_000) });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
    return res.json();
  }

  /** The MusicBrainz id for an artist name, if there's a confident match. */
  async artistMbid(name: string): Promise<string | null> {
    const res = await mbFetch(`https://musicbrainz.org/ws/2/artist/?query=${encodeURIComponent(`artist:"${name.replace(/"/g, "")}"`)}&fmt=json&limit=5`, {
      fetchImpl: this.deps.fetchImpl,
      gapMs: this.deps.gapMs ?? 1100,
    });
    if (!res.ok) throw new Error(`musicbrainz.org answered ${res.status}`);
    const body = (await res.json()) as { artists?: { id: string; name: string; score?: number; aliases?: { name: string }[] }[] } | null;
    const want = normArtist(name);
    const match = (body?.artists ?? []).find(
      (x) => (x.score ?? 0) >= 90 && (normArtist(x.name) === want || (x.aliases ?? []).some((al) => normArtist(al.name) === want)),
    );
    return match?.id ?? null;
  }

  /** An artist's genres on MusicBrainz, most voted first. */
  async genres(mbid: string): Promise<string[]> {
    const res = await mbFetch(`https://musicbrainz.org/ws/2/artist/${mbid}?inc=genres&fmt=json`, {
      fetchImpl: this.deps.fetchImpl,
      gapMs: this.deps.gapMs ?? 1100,
    });
    if (res.status === 404) return [];
    if (!res.ok) throw new Error(`musicbrainz.org answered ${res.status}`);
    const body = (await res.json()) as { genres?: { name: string; count?: number }[] } | null;
    return (body?.genres ?? [])
      .filter((g) => g.name)
      .sort((a, b) => (b.count ?? 0) - (a.count ?? 0))
      .map((g) => g.name.toLowerCase());
  }

  /** An artist's most-listened recordings on ListenBrainz, most played first. */
  async topRecordings(mbid: string): Promise<string[]> {
    const token = this.deps.settings.get().hits.listenbrainzToken;
    const body = (await this.get(
      `https://api.listenbrainz.org/1/popularity/top-recordings-for-artist/${mbid}`,
      token ? { authorization: `Token ${token}` } : {},
    )) as { recording_name?: string; total_listen_count?: number | null }[] | null;
    return (body ?? [])
      .filter((r) => r.recording_name)
      .sort((a, b) => (b.total_listen_count ?? 0) - (a.total_listen_count ?? 0))
      .map((r) => r.recording_name!);
  }
}

/**
 * Mostly hits: with probability share/100 narrow the pool to hits (when
 * there are enough of them), otherwise leave everything in for deep cuts.
 */
export function hitsFirst<T extends { hit?: number | null }>(pool: T[], share: number, random: () => number = Math.random, min = 3): T[] {
  if (share <= 0 || pool.length <= min) return pool;
  const hits = pool.filter((t) => (t.hit ?? 0) >= HIT_THRESHOLD);
  if (hits.length < min) return pool;
  if (random() * 100 < share) return hits;
  // Deep cuts: the rest of the library, but never the remixes and skits.
  const rest = pool.filter((t) => (t.hit ?? 0) < HIT_THRESHOLD && (t.hit ?? 0.4) > 0.1);
  return rest.length >= min ? rest : pool;
}
