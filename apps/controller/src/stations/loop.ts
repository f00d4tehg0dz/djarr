import type { Db } from "../db.js";
import type { Library } from "../library/index.js";
import type { Track, TrackRepo } from "../library/tracks.js";
import { annotate } from "../playout.js";
import { hitsFirst } from "../library/hits.js";
import type { MusicStation, SettingsStore } from "../settings.js";
import type { Logger } from "../dj/loop.js";

export const MAX_STATIONS = 6;

/** Library tracks that fit a station's filters. Empty filters match everything. */
export function stationPool(tracks: Track[], st: Pick<MusicStation, "genres" | "artists" | "decades">): Track[] {
  const genres = st.genres.map((g) => g.toLowerCase().trim()).filter(Boolean);
  const artists = st.artists.map((a) => a.toLowerCase().trim()).filter(Boolean);
  return tracks.filter((t) => {
    if (genres.length && !genres.some((g) => t.genre.toLowerCase().includes(g))) return false;
    if (artists.length && !artists.some((a) => t.artist.toLowerCase().includes(a))) return false;
    if (st.decades.length && !(t.year && st.decades.some((d) => t.year! >= d && t.year! < d + 10))) return false;
    return true;
  });
}

/**
 * Pick a random song, skipping what this station played recently (up to
 * half the pool, so small stations still rotate) and the last few artists.
 */
export function pickForStation(pool: Track[], recentIds: number[], recentArtists: string[], random = Math.random): Track | null {
  if (!pool.length) return null;
  const avoid = new Set(recentIds.slice(0, Math.floor(pool.length / 2)));
  const artistGap = new Set(recentArtists.slice(0, Math.min(3, Math.floor(pool.length / 6))).map((a) => a.toLowerCase()));
  let options = pool.filter((t) => !avoid.has(t.id) && !artistGap.has(t.artist.toLowerCase()));
  if (!options.length) options = pool.filter((t) => !avoid.has(t.id));
  if (!options.length) options = pool;
  return options[Math.floor(random() * options.length)] ?? null;
}

/** Talks to one station slot on playout (harbor /station/N/...). */
class SlotPlayout {
  constructor(private base: string, private fetchImpl: typeof fetch) {}

  private async call<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await this.fetchImpl(`${this.base}${path}`, { ...init, signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`playout answered ${res.status}`);
    return (await res.json()) as T;
  }

  state(): Promise<{ on: boolean; length: number }> {
    return this.call("/state");
  }
  start(): Promise<unknown> {
    return this.call("/start", { method: "POST" });
  }
  stop(): Promise<unknown> {
    return this.call("/stop", { method: "POST" });
  }
  push(body: string): Promise<unknown> {
    return this.call("/queue", { method: "POST", body });
  }
}

/**
 * Keeps every enabled music station fed: each has its own queue and
 * Icecast mount on playout, started when the station is switched on and
 * stopped when it's switched off (so idle slots cost nothing).
 */
export class StationsLoop {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private warned = new Set<number>();
  /** Songs handed to playout but not on air yet, so they aren't picked twice. */
  private queued = new Map<number, number[]>();
  private slots: SlotPlayout[];

  constructor(
    private deps: {
      db: Db;
      settings: SettingsStore;
      tracks: TrackRepo;
      library: Library;
      playoutUrl: string;
      log: Logger;
      fetchImpl?: typeof fetch;
    },
  ) {
    const base = deps.playoutUrl.replace(/\/$/, "");
    this.slots = Array.from({ length: MAX_STATIONS }, (_, i) => new SlotPlayout(`${base}/station/${i + 1}`, deps.fetchImpl ?? fetch));
  }

  start(intervalMs = 4000): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), intervalMs);
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const stations = new Map(this.deps.settings.get().stations.filter((s) => s.enabled).map((s) => [s.slot, s]));
      let all: Track[] | null = null;
      for (let slot = 1; slot <= MAX_STATIONS; slot++) {
        const playout = this.slots[slot - 1]!;
        const station = stations.get(slot);
        let state: { on: boolean; length: number };
        try {
          state = await playout.state();
        } catch {
          // Older playout without station slots, or playout restarting.
          return;
        }
        if (!station) {
          if (state.on) await playout.stop();
          continue;
        }
        if (state.length < 2) {
          all ??= this.deps.tracks.all();
          const pool = stationPool(all, station);
          if (!pool.length) {
            if (!this.warned.has(slot)) this.deps.log.warn(`Station "${station.name}" has no songs that match its filters.`);
            this.warned.add(slot);
            if (state.on) await playout.stop();
            continue;
          }
          this.warned.delete(slot);
          const recent = this.recent(slot);
          const queued = this.queued.get(slot) ?? [];
          const share = station.hitsShare ?? this.deps.settings.get().hits.share;
          const next = pickForStation(hitsFirst(pool, share), [...queued, ...recent.ids], recent.artists);
          if (next) {
            this.queued.set(slot, [next.id, ...queued].slice(0, 4));
            await playout.push(
              annotate({ path: this.deps.library.playable(next.path), meta: { djarr_kind: "track", djarr_track: String(next.id) } }),
            );
          }
        }
        if (!state.on) await playout.start();
      }
    } catch (err) {
      this.deps.log.warn(`Stations tick failed: ${(err as Error).message}`);
    } finally {
      this.busy = false;
    }
  }

  private recent(slot: number): { ids: number[]; artists: string[] } {
    const rows = this.deps.db
      .prepare("SELECT track_id, artist FROM plays WHERE channel = ? ORDER BY id DESC LIMIT 200")
      .all(`station-${slot}`) as { track_id: number | null; artist: string }[];
    return { ids: rows.map((r) => r.track_id).filter((x): x is number => x !== null), artists: rows.map((r) => r.artist) };
  }
}
