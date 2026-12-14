import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { Db } from "../db.js";
import type { Library } from "../library/index.js";
import type { Track, TrackRepo } from "../library/tracks.js";
import type { Playout } from "../playout.js";
import type { SettingsStore } from "../settings.js";
import { localWeekMinute } from "../dj/schedule.js";
import type { Episode, EpisodeRepo, ManifestItem } from "./episodes.js";
import type { EpisodeProducer } from "./producer.js";
import type { ShowTemplate, TalkSlot } from "./shows.js";
import type { AiSong } from "../aimusic/repo.js";
import { locked } from "../access.js";

interface Logger {
  info(msg: string): void;
  warn(msg: string): void;
}

/** One concrete airing of a weekly slot. */
export interface Occurrence {
  key: string;
  show: ShowTemplate;
  start: Date;
  end: Date;
}

/** What the talk channel queued, for the on-air report. */
export interface TalkPrepared {
  kind: "talk" | "track";
  episodeId: string;
  show: string;
  host: string;
  title: string;
  artist: string;
  label: string | null;
  track: Track | null;
  /** A song from the AI music channel, when the talk channel is keeping to djarr's own music. */
  aiSong?: AiSong;
}

/**
 * Upcoming (and current) occurrences of the weekly talk schedule, from
 * `now - longest show` to `now + horizonHours`. Times are in the station
 * timezone; we walk forward minute offsets from the local week position.
 */
export function occurrences(
  slots: TalkSlot[],
  shows: ShowTemplate[],
  timezone: string,
  now: Date,
  horizonHours: number,
): Occurrence[] {
  const byId = new Map(shows.map((s) => [s.id, s]));
  const { day, minute } = localWeekMinute(now, timezone);
  const nowWeekMinute = day * 1440 + minute;
  const midnightish = now.getTime() - (now.getSeconds() * 1000 + now.getMilliseconds());
  const out: Occurrence[] = [];
  for (const slot of slots) {
    const show = byId.get(slot.showId);
    if (!show) continue;
    const [h, m] = slot.start.split(":").map(Number);
    const startMinute = h! * 60 + m!;
    for (const d of slot.days) {
      for (const week of [-1, 0, 1]) {
        const offset = d * 1440 + startMinute + week * 7 * 1440 - nowWeekMinute; // minutes from now
        const start = new Date(midnightish + offset * 60_000);
        const end = new Date(start.getTime() + show.durationMinutes * 60_000);
        if (end.getTime() <= now.getTime() || start.getTime() > now.getTime() + horizonHours * 3600_000) continue;
        // The key names the local date and time, so it is stable across restarts.
        const local = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(start);
        out.push({ key: `${show.id}@${local}T${slot.start}`, show, start, end });
      }
    }
  }
  return out.sort((a, b) => a.start.getTime() - b.start.getTime());
}

/**
 * The talk channel. Produces episodes ahead of their slots, airs them on
 * time (talk segments with music in between), and fills the gaps with
 * reruns. If nothing is ready, playout falls back to music on its own.
 * With new episodes paused it makes nothing and airs what it has.
 */
export class TalkChannel {
  readonly prepared = new Map<string, TalkPrepared>();
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  /** What's airing: an episode and the next item to queue. */
  private program: { episode: Episode; next: number; slotKey: string | null } | null = null;
  private manual: string | null = null;
  /** An episode being made that should go on air as soon as it's ready. */
  private pendingAir: string | null = null;
  private airedSlots = new Set<string>();
  private lastSweep = 0;
  /** What playout was last told about library filler music, and when. */
  private fillerSent: { on: boolean; at: number } | null = null;

  constructor(
    private deps: {
      db: Db;
      settings: SettingsStore;
      repo: EpisodeRepo;
      producer: EpisodeProducer;
      playout: Playout;
      tracks: TrackRepo;
      library: Library;
      /** A ready AI music song, for music breaks while guests can listen. */
      aiSong?: () => AiSong | null;
      dir: string;
      log: Logger;
      now?: () => Date;
    },
  ) {}

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  start(intervalMs = 5000): void {
    if (this.timer) return;
    this.deps.repo.dropInterrupted();
    this.timer = setInterval(() => void this.tick(), intervalMs);
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  schedule(horizonHours = 24 * 7): Occurrence[] {
    const t = this.deps.settings.get();
    return occurrences(t.talk.schedule, t.talk.shows, t.station.timezone, this.now(), horizonHours);
  }

  /** Put an episode on air straight away (it cuts in on the next tick). */
  airNow(episodeId: string): boolean {
    const ep = this.deps.repo.get(episodeId);
    if (!ep || ep.status !== "ready") return false;
    this.manual = episodeId;
    void this.tick();
    return true;
  }

  /** Air this episode the moment it's ready (it's still being made). */
  airWhenReady(episodeId: string): void {
    this.pendingAir = episodeId;
  }

  nowAiring(): { episodeId: string; title: string; show: string; slotKey: string | null } | null {
    const p = this.program;
    return p ? { episodeId: p.episode.id, title: p.episode.title, show: p.episode.manifest?.showTitle ?? "", slotKey: p.slotKey } : null;
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const s = this.deps.settings.get();
      if (!s.talk.enabled) return;
      await this.syncFiller();
      this.produceAhead();
      if (this.pendingAir) {
        const ep = this.deps.repo.get(this.pendingAir);
        if (!ep || ep.status === "failed") this.pendingAir = null;
        else if (ep.status === "ready") {
          this.manual = ep.id;
          this.pendingAir = null;
        }
      }
      await this.sweep(s.talk.keepEpisodes);
      // A manual "air now" or a show whose slot just began cuts in at once.
      const start = this.takeStart();
      if (start) {
        this.begin(start.episode, start.slotKey);
        await this.queueNext(true);
        return;
      }
      // Keep two items waiting so playout never runs dry between segments.
      const waiting = await this.deps.playout.queueLength();
      if (waiting < 2) await this.queueNext(false);
    } catch (err) {
      this.deps.log.warn(`Talk tick failed: ${(err as Error).message}`);
    } finally {
      this.busy = false;
    }
  }

  /** Make sure every slot in the look-ahead window has an episode on the way. */
  produceAhead(): void {
    const s = this.deps.settings.get();
    if (!s.talk.makeEpisodes) return;
    for (const occ of this.schedule(s.talk.produceAheadHours)) {
      if (!this.deps.repo.forSlot(occ.key)) {
        this.deps.log.info(`Talk: producing "${occ.show.title}" for ${occ.start.toISOString()}`);
        this.deps.producer.enqueue(occ.show, occ.key);
      }
    }
  }

  /** An episode that should start now: "air now" wins, then a live slot. */
  private takeStart(): { episode: Episode; slotKey: string | null } | null {
    const { repo } = this.deps;
    if (this.manual) {
      const ep = repo.get(this.manual);
      this.manual = null;
      if (ep?.status === "ready") return { episode: ep, slotKey: null };
    }
    const now = this.now();
    const live = this.schedule(1).find((o) => o.start <= now && now < o.end);
    if (live && !this.airedSlots.has(live.key)) {
      const ep = repo.forSlot(live.key);
      if (ep?.status === "ready") {
        this.airedSlots.add(live.key);
        return { episode: ep, slotKey: live.key };
      }
      // New episodes are paused: the slot gets one of this show's episodes we already have.
      if (!ep && !this.deps.settings.get().talk.makeEpisodes) {
        // (Not the one already playing: if that's the only one, it just carries on.)
        const old = repo.nextRerun(this.program?.episode.id ?? null, live.show.id);
        this.airedSlots.add(live.key);
        if (old) return { episode: old, slotKey: null };
      }
    }
    return null;
  }

  private async queueNext(cut: boolean): Promise<void> {
    // Keep going, or start a rerun.
    if (!this.program || this.program.next >= (this.program.episode.manifest?.items.length ?? 0)) {
      const rerun = this.deps.settings.get().talk.reruns ? this.deps.repo.nextRerun(this.program?.episode.id ?? null) : undefined;
      this.program = null;
      if (rerun) this.begin(rerun, null);
      else {
        // Between shows playout plays library music, unless we're keeping to djarr's own.
        if (this.ownMusicOnly()) await this.pushAiSong(null, cut);
        return;
      }
    }
    const p = this.program!;
    const item = p.episode.manifest!.items[p.next]!;
    p.next++;
    await this.push(p.episode, item, cut);
  }

  private begin(ep: Episode, slotKey: string | null): void {
    this.program = { episode: ep, next: 0, slotKey };
    this.deps.repo.markAired(ep.id);
    this.deps.log.info(`Talk: on air "${ep.manifest?.showTitle}: ${ep.title}"${slotKey ? "" : " (rerun or manual)"}`);
    if (!ep.manifest?.items.length) this.deps.log.warn(`Talk: "${ep.title}" has nothing to play.`);
  }

  private async push(ep: Episode, item: ManifestItem, cut = false): Promise<void> {
    const m = ep.manifest!;
    const show = this.deps.settings.get().talk.shows.find((s) => s.id === m.showId);
    const host = show?.host.name ?? "";
    const id = randomUUID();
    if (item.kind === "talk") {
      this.prepared.set(id, { kind: "talk", episodeId: ep.id, show: m.showTitle, host, title: `${m.showTitle}: ${ep.title}`, artist: host, label: item.label, track: null });
      const queued = {
        path: item.file,
        meta: {
          djarr_kind: "talk",
          djarr_id: id,
          djarr_channel: "talk",
          title: `${m.showTitle}: ${item.label}`,
          artist: host,
          liq_disable_autocue: "true",
          liq_cross_duration: "0.1",
        },
      };
      if (cut) await this.deps.playout.cut(queued);
      else await this.deps.playout.push(queued);
    } else if (this.ownMusicOnly()) {
      await this.pushAiSong({ episodeId: ep.id, show: m.showTitle, host }, cut);
    } else {
      const track = this.pickSong();
      if (!track) return; // empty library: go straight on to the next segment
      this.prepared.set(id, { kind: "track", episodeId: ep.id, show: m.showTitle, host, title: track.title, artist: track.artist, label: null, track });
      const queued = { path: this.deps.library.playable(track.path), meta: { djarr_kind: "track", djarr_id: id, djarr_channel: "talk" } };
      if (cut) await this.deps.playout.cut(queued);
      else await this.deps.playout.push(queued);
    }
    while (this.prepared.size > 50) this.prepared.delete(this.prepared.keys().next().value as string);
  }

  /**
   * With guest listening on, everything on this channel has to be made by
   * djarr: music breaks and the music between shows come from the AI music
   * channel, and playout is told not to fall back to the library.
   */
  ownMusicOnly(): boolean {
    const a = this.deps.settings.get().access;
    return a.guests && locked(a);
  }

  private async syncFiller(): Promise<void> {
    const on = !this.ownMusicOnly();
    const last = this.fillerSent;
    if (last && last.on === on && Date.now() - last.at < 60_000) return;
    try {
      await this.deps.playout.setLibraryFiller(on);
      if (!last || last.on !== on) this.deps.log.info(`Talk: library music between shows ${on ? "on" : "off (guests can listen)"}`);
    } catch (err) {
      if (!last) this.deps.log.warn(`Talk: couldn't tell playout about library music (${(err as Error).message}). Update the playout image.`);
    }
    this.fillerSent = { on, at: Date.now() };
  }

  /** Queue an AI music song: a music break in a show, or between shows. With none ready, nothing plays. */
  private async pushAiSong(show: { episodeId: string; show: string; host: string } | null, cut: boolean): Promise<void> {
    const song = this.deps.aiSong?.() ?? null;
    if (!song?.file) return;
    const id = randomUUID();
    const name = `${this.deps.settings.get().station.name} AI`;
    this.prepared.set(id, { kind: "track", episodeId: show?.episodeId ?? "", show: show?.show ?? "", host: show?.host ?? "", title: song.title, artist: name, label: null, track: null, aiSong: song });
    const queued = { path: song.file, meta: { djarr_kind: "track", djarr_id: id, djarr_channel: "talk", title: song.title, artist: name } };
    if (cut) await this.deps.playout.cut(queued);
    else await this.deps.playout.push(queued);
  }

  /** A song for a music break: not heard on this channel lately. */
  private pickSong(): Track | null {
    const recent = new Set(
      (
        this.deps.db.prepare("SELECT track_id FROM plays WHERE channel = 'talk' AND track_id IS NOT NULL ORDER BY id DESC LIMIT 40").all() as {
          track_id: number;
        }[]
      ).map((r) => r.track_id),
    );
    const pending = new Set([...this.prepared.values()].flatMap((p) => (p.track ? [p.track.id] : [])));
    const all = this.deps.tracks.all();
    const fresh = all.filter((t) => !recent.has(t.id) && !pending.has(t.id));
    const pool = fresh.length ? fresh : all;
    return pool.length ? pool[Math.floor(Math.random() * pool.length)]! : null;
  }

  /** Delete old episodes beyond the keep limit (hourly). */
  private async sweep(keep: number): Promise<void> {
    if (Date.now() - this.lastSweep < 3600_000) return;
    this.lastSweep = Date.now();
    for (const id of this.deps.repo.surplus(keep)) {
      if (this.program?.episode.id === id) continue;
      this.deps.repo.delete(id);
      await rm(join(this.deps.dir, id), { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
