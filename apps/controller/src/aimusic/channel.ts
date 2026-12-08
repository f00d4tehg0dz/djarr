import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { BrainProvider } from "../brain/index.js";
import { fill, languagePack } from "../i18n.js";
import type { Playout } from "../playout.js";
import type { AiMusicSettings, SettingsStore } from "../settings.js";
import { chooseVoice, type VoiceClient } from "../voice.js";
import { AceStepEngine, vocalLanguage, type MusicEngine } from "./engine.js";
import type { AiMusicRepo, AiSong, Playlist } from "./repo.js";
import { instrumentalPlan, templateSongs, writeSongs } from "./writer.js";

interface Logger {
  info(msg: string): void;
  warn(msg: string): void;
}

/** What the channel queued, for the on-air report. */
export interface AiPrepared {
  song: AiSong;
  playlist: string;
}

/** Genre names as they are said on air: "r&b" is "R and B" to a voice. */
export function spokenGenre(genre: string): string {
  return genre.replace(/r&b/i, "R and B").replace(/&/g, " and ").replace(/-/g, " ");
}

const DAY = 86_400_000;
/** Songs written per brain call: small models stay coherent for a few at a time. */
const BRIEF_BATCH = 3;
const MAX_ATTEMPTS = 3;

/** Minutes from the UTC epoch to `now`, as a wall clock in `timezone` would count them. */
export function localEpochMinutes(now: Date, timezone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  }).formatToParts(now);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return Math.floor(Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute")) / 60_000);
}

/** Which genre block is on air at `at`. Blocks are aligned to local midnight when they divide the day. */
export function blockAt(genres: string[], blockMinutes: number, timezone: string, at: Date): { genre: string; index: number; endsAt: Date } {
  const minutes = localEpochMinutes(at, timezone);
  const block = Math.floor(minutes / blockMinutes);
  const left = blockMinutes - (minutes % blockMinutes);
  const endsAt = new Date(Math.floor(at.getTime() / 60_000) * 60_000 + left * 60_000);
  return { genre: genres[block % genres.length]!, index: block, endsAt };
}

/** The genre blocks from `now` for the next `hours`, for listeners. */
export function blockSchedule(genres: string[], blockMinutes: number, timezone: string, now: Date, hours: number): { genre: string; start: Date; end: Date }[] {
  const out: { genre: string; start: Date; end: Date }[] = [];
  let at = now;
  const until = now.getTime() + hours * 3600_000;
  while (at.getTime() < until && out.length < 200) {
    const b = blockAt(genres, blockMinutes, timezone, at);
    out.push({ genre: b.genre, start: out.length ? at : new Date(b.endsAt.getTime() - blockMinutes * 60_000), end: b.endsAt });
    at = b.endsAt;
  }
  return out;
}

/** Is the local time inside the render window? Equal start and end = always. */
export function inWindow(window: { start: string; end: string }, timezone: string, now: Date): boolean {
  if (window.start === window.end) return true;
  const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  const minute = localEpochMinutes(now, timezone) % 1440;
  const start = toMin(window.start);
  const end = toMin(window.end);
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

/** A label for a playlist: the month it goes on air, in the station language. */
export function playlistLabel(at: Date, intl: string, timezone: string): string {
  try {
    const s = new Intl.DateTimeFormat(intl, { month: "long", year: "numeric", timeZone: timezone }).format(at);
    return s.charAt(0).toUpperCase() + s.slice(1);
  } catch {
    return at.toISOString().slice(0, 7);
  }
}

/**
 * The AI music channel. A playlist of generated songs is on air for
 * `rotationDays`; the next one is written and rendered in the nights
 * before, then replaces it. Songs play in genre blocks.
 */
export class AiMusicChannel {
  readonly prepared = new Map<string, AiPrepared>();
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private working = false;
  private queuedUntil = 0;
  /** The genre block of the last song queued; a new block gets a spoken intro. */
  private lastBlock: number | null = null;
  private engineDownUntil = 0;
  /** Render outside the nightly window until the current playlist is done. */
  renderNow = false;
  /** What the background worker is doing, for the admin console. */
  activity: string | null = null;

  constructor(
    private deps: {
      settings: SettingsStore;
      repo: AiMusicRepo;
      playout: Playout;
      brain: () => BrainProvider | null;
      dir: string;
      log: Logger;
      /** For the spoken line at the start of each genre block. */
      voice?: VoiceClient;
      engine?: (s: AiMusicSettings) => MusicEngine;
      fetchImpl?: typeof fetch;
      now?: () => Date;
      pollMs?: number;
    },
  ) {}

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  engine(): MusicEngine {
    const s = this.deps.settings.get().aiMusic;
    return this.deps.engine?.(s) ?? new AceStepEngine(s.engine, this.deps.fetchImpl ?? fetch);
  }

  start(intervalMs = 5000): void {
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
      if (!this.deps.settings.get().aiMusic.enabled) return;
      await this.rotate();
      if (!this.working) {
        this.working = true;
        void this.step()
          .catch((err) => this.deps.log.warn(`AI music: ${(err as Error).message}`))
          .finally(() => {
            this.working = false;
            this.activity = null;
          });
      }
      const waiting = await this.deps.playout.queueLength();
      if (waiting < 2) await this.queueNext();
    } catch (err) {
      this.deps.log.warn(`AI music tick failed: ${(err as Error).message}`);
    } finally {
      this.busy = false;
    }
  }

  /** The playlist listeners hear: the live one, or the first one while it is still being made. */
  onAirPlaylist(): Playlist | undefined {
    return this.deps.repo.byStatus("live") ?? this.deps.repo.byStatus("building");
  }

  /** Start a new playlist (the next month's). Returns the existing one if one is already being made. */
  newPlaylist(): Playlist {
    const existing = this.deps.repo.byStatus("building");
    if (existing) return existing;
    const s = this.deps.settings.get();
    const live = this.deps.repo.byStatus("live");
    const airDate = live?.liveAt ? new Date(Date.parse(live.liveAt) + s.aiMusic.rotationDays * DAY) : this.now();
    const pack = languagePack(s.station.language);
    const p = this.deps.repo.createPlaylist(playlistLabel(airDate, pack.intl, s.station.timezone), pack.code, s.aiMusic.genres);
    this.deps.log.info(`AI music: started playlist "${p.label}" (${s.aiMusic.genres.length} genres x ${s.aiMusic.songsPerGenre} songs).`);
    return p;
  }

  /** Is a playlist finished: every brief written, nothing left to render? */
  complete(p: Playlist): boolean {
    const per = this.deps.settings.get().aiMusic.songsPerGenre;
    const counts = this.deps.repo.counts(p.id);
    return p.genres.every((g) => {
      const c = counts[g];
      return c && c.brief === 0 && c.rendering === 0 && c.ready + c.failed >= per;
    });
  }

  private readyCount(p: Playlist): number {
    return Object.values(this.deps.repo.counts(p.id)).reduce((n, c) => n + c.ready, 0);
  }

  /** Start, swap and prune playlists. */
  async rotate(): Promise<void> {
    const { repo, log } = this.deps;
    const s = this.deps.settings.get().aiMusic;
    const now = this.now().getTime();
    const live = repo.byStatus("live");
    let building = repo.byStatus("building");
    // Playlists follow the operator's genre list: a new genre gets written and rendered
    // into the live playlist too, instead of waiting for the next rotation.
    for (const p of [live, building]) {
      if (p && JSON.stringify(p.genres) !== JSON.stringify(s.genres)) repo.setGenres(p.id, s.genres);
    }
    if (building) building = repo.playlist(building.id);
    if (!live && !building) {
      this.newPlaylist();
      return;
    }
    if (!live && building) {
      // First playlist: on air as soon as there is something to play.
      if (this.readyCount(building) > 0) {
        repo.goLive(building.id, this.now());
        log.info(`AI music: "${building.label}" is on air.`);
      }
      return;
    }
    const age = (now - Date.parse(live!.liveAt!)) / DAY;
    if (!building && age >= s.rotationDays - s.leadDays) {
      this.newPlaylist();
      return;
    }
    if (building && age >= s.rotationDays) {
      const overdue = age >= s.rotationDays + 2 && this.readyCount(building) >= building.genres.length;
      if ((this.complete(building) && this.readyCount(building) > 0) || overdue) await this.swap(building, s);
    }
  }

  /** Put a playlist on air now; the one it replaces is archived (or deleted). */
  async swap(next: Playlist, s: AiMusicSettings = this.deps.settings.get().aiMusic): Promise<void> {
    const old = this.deps.repo.goLive(next.id, this.now());
    this.queuedUntil = 0;
    this.deps.log.info(`AI music: "${next.label}" replaces ${old ? `"${old.label}"` : "nothing"}.`);
    const drop = s.keepArchive ? this.deps.repo.surplusArchives(s.archiveLimit) : old ? [old] : [];
    for (const p of drop) await this.deletePlaylist(p.id);
  }

  async deletePlaylist(id: number): Promise<void> {
    this.deps.repo.deletePlaylist(id);
    await rm(join(this.deps.dir, String(id)), { recursive: true, force: true }).catch(() => undefined);
  }

  /** One unit of background work: write a batch of briefs, or render one song. */
  async step(): Promise<"wrote" | "rendered" | "failed" | "idle" | "waiting"> {
    const s = this.deps.settings.get();
    const target = [this.deps.repo.byStatus("live"), this.deps.repo.byStatus("building")].find((p) => p && !this.complete(p));
    if (!target) {
      this.renderNow = false;
      return "idle";
    }
    // 1. Briefs first: they are cheap and need only the brain.
    const counts = this.deps.repo.counts(target.id);
    for (const genre of target.genres) {
      const have = Object.values(counts[genre] ?? {}).reduce((n, v) => n + v, 0);
      if (have < s.aiMusic.songsPerGenre) {
        await this.writeBriefs(target, genre, have, Math.min(BRIEF_BATCH, s.aiMusic.songsPerGenre - have));
        return "wrote";
      }
    }
    // 2. Render, at night unless asked otherwise.
    if (!this.renderNow && !inWindow(s.aiMusic.renderWindow, s.station.timezone, this.now())) return "waiting";
    if (Date.now() < this.engineDownUntil) return "waiting";
    const song = this.deps.repo.nextToRender(target.id);
    if (!song) return "idle";
    return this.render(target, song);
  }

  private async writeBriefs(p: Playlist, genre: string, have: number, count: number): Promise<void> {
    const s = this.deps.settings.get();
    const pack = languagePack(p.language);
    this.activity = `Writing ${genre} songs (${have + 1}-${have + count} of ${s.aiMusic.songsPerGenre})`;
    const plan = instrumentalPlan(s.aiMusic.songsPerGenre, s.aiMusic.instrumentalShare).slice(have, have + count);
    const brain = this.deps.brain();
    let songs = [] as ReturnType<typeof templateSongs>;
    if (brain) {
      const avoid = this.deps.repo.songs(p.id).map((x) => x.title);
      try {
        songs = (await writeSongs(brain, genre, plan, pack, s.aiMusic.songSeconds, avoid)).slice(0, count);
      } catch (err) {
        this.deps.log.warn(`AI music: the brain could not write ${genre} songs: ${(err as Error).message}`);
      }
    }
    // No brain, or an unusable reply: fill with instrumentals so the playlist still completes.
    if (songs.length < count) songs.push(...templateSongs(genre, count - songs.length, have + songs.length));
    this.deps.repo.addSongs(p.id, songs);
  }

  private async render(p: Playlist, song: AiSong): Promise<"rendered" | "failed" | "waiting"> {
    const { repo, log } = this.deps;
    const s = this.deps.settings.get().aiMusic;
    const engine = this.engine();
    this.activity = `Rendering "${song.title}" (${song.genre})`;
    try {
      let taskId = song.status === "rendering" ? song.taskId : null;
      if (!taskId) {
        if (song.attempts >= MAX_ATTEMPTS) {
          repo.update(song.id, { status: "failed", error: song.error ?? "too many attempts" });
          return "failed";
        }
        taskId = await engine.submit({
          caption: song.caption,
          lyrics: song.lyrics,
          language: vocalLanguage(p.language),
          seconds: s.songSeconds,
          bpm: song.bpm,
          keyScale: song.keyScale,
        });
        repo.update(song.id, { status: "rendering", taskId, attempts: song.attempts + 1, error: null });
      }
      const pollMs = this.deps.pollMs ?? 5000;
      const deadline = Date.now() + 30 * 60_000;
      for (;;) {
        const state = await engine.poll(taskId);
        if (state.state === "done") {
          const bytes = await engine.download(state.file);
          const dir = join(this.deps.dir, String(p.id));
          await mkdir(dir, { recursive: true });
          const file = join(dir, `${song.id}.${s.engine.format}`);
          await writeFile(file, bytes);
          repo.update(song.id, { status: "ready", file, duration: state.seconds ?? s.songSeconds, error: null });
          log.info(`AI music: rendered "${song.title}" (${song.genre}).`);
          return "rendered";
        }
        if (state.state === "failed" || Date.now() > deadline) {
          const error = state.state === "failed" ? state.error : "the music engine took too long";
          const again = song.attempts + 1 < MAX_ATTEMPTS;
          repo.update(song.id, { status: again ? "brief" : "failed", taskId: null, error });
          log.warn(`AI music: "${song.title}" failed: ${error}${again ? "; will try again" : ""}.`);
          return "failed";
        }
        await new Promise((r) => setTimeout(r, pollMs));
      }
    } catch (err) {
      // The engine is unreachable (not started, or no GPU): wait a minute before trying again.
      this.engineDownUntil = Date.now() + 60_000;
      this.activity = null;
      const fresh = repo.song(song.id);
      if (fresh?.status === "rendering" && /forgotten|404/.test((err as Error).message)) repo.update(song.id, { status: "brief", taskId: null });
      log.warn(`AI music: the music engine is not available: ${(err as Error).message}`);
      return "waiting";
    }
  }

  /** Genre blocks from now, for listeners. */
  schedule(hours = 12): { genre: string; start: Date; end: Date }[] {
    const s = this.deps.settings.get();
    return blockSchedule(s.aiMusic.genres, s.aiMusic.blockMinutes, s.station.timezone, this.now(), hours);
  }

  /** Queue the next song: from the genre block it will start in. */
  async queueNext(): Promise<boolean> {
    const s = this.deps.settings.get();
    const now = this.now().getTime();
    if (this.queuedUntil < now) this.queuedUntil = now;
    const block = blockAt(s.aiMusic.genres, s.aiMusic.blockMinutes, s.station.timezone, new Date(this.queuedUntil));
    const pick = this.pick(block.genre);
    if (!pick) return false;
    if (block.index !== this.lastBlock) {
      await this.announce(pick.song.genre);
      this.lastBlock = block.index;
    }
    const id = randomUUID();
    this.prepared.set(id, pick);
    while (this.prepared.size > 50) this.prepared.delete(this.prepared.keys().next().value as string);
    this.queuedUntil += (pick.song.duration ?? s.aiMusic.songSeconds) * 1000;
    await this.deps.playout.push({
      path: pick.song.file!,
      meta: {
        djarr_kind: "track",
        djarr_id: id,
        djarr_channel: "ai",
        title: pick.song.title,
        artist: `${s.station.name} AI`,
        album: pick.playlist,
        genre: pick.song.genre,
      },
    });
    return true;
  }

  /** "This is Station AI. Coming up: hip hop..." in the station voice. Skipped quietly if the voice is unavailable. */
  private async announce(genre: string): Promise<void> {
    const s = this.deps.settings.get();
    if (!s.aiMusic.announceBlocks || !this.deps.voice) return;
    const pack = languagePack(s.station.language);
    const choice = chooseVoice(s.voice, pack);
    if (!choice) return;
    const text = fill(pack.phrases.aiBlock, { station: `${s.station.name} AI`, genre: spokenGenre(genre) });
    try {
      const file = await this.deps.voice.render(text, choice, s.voice.speed);
      await this.deps.playout.push({
        path: file,
        meta: {
          djarr_kind: "voice",
          djarr_channel: "ai",
          title: `${s.station.name} AI`,
          artist: genre,
          liq_disable_autocue: "true",
          liq_cross_duration: "0.1",
        },
      });
      this.queuedUntil += Math.max(3, text.split(/\s+/).length / 2.5) * 1000;
    } catch (err) {
      this.deps.log.warn(`AI music: could not voice the block intro: ${(err as Error).message}`);
    }
  }

  /** A ready song for the genre, least played first, never one heard recently or already queued. */
  pick(genre: string): AiPrepared | null {
    const lists = [this.onAirPlaylist(), this.deps.repo.byStatus("archived")].filter(Boolean) as Playlist[];
    const pending = new Set([...this.prepared.values()].map((p) => p.song.id));
    for (const p of lists) {
      const ready = this.deps.repo.songs(p.id, "ready").filter((x) => x.file && !pending.has(x.id));
      if (!ready.length) continue;
      const recent = new Set(
        [...ready]
          .filter((x) => x.lastPlayedAt)
          .sort((a, b) => (b.lastPlayedAt ?? "").localeCompare(a.lastPlayedAt ?? ""))
          .slice(0, ready.length > 1 ? Math.max(1, Math.floor(ready.length / 2)) : 0)
          .map((x) => x.id),
      );
      const inGenre = ready.filter((x) => x.genre === genre);
      const pool = (inGenre.length ? inGenre : ready).filter((x) => !recent.has(x.id));
      const choices = pool.length ? pool : inGenre.length ? inGenre : ready;
      const least = Math.min(...choices.map((x) => x.plays));
      const fewest = choices.filter((x) => x.plays === least);
      return { song: fewest[Math.floor(Math.random() * fewest.length)]!, playlist: p.label };
    }
    return null;
  }

  /** For the admin console. */
  async status(): Promise<Record<string, unknown>> {
    const s = this.deps.settings.get();
    const live = this.deps.repo.byStatus("live");
    const nextRotation = live?.liveAt ? new Date(Date.parse(live.liveAt) + s.aiMusic.rotationDays * DAY).toISOString() : null;
    return {
      enabled: s.aiMusic.enabled,
      engine: { url: s.aiMusic.engine.url, online: s.aiMusic.enabled ? await this.engine().health() : false },
      activity: this.activity,
      renderNow: this.renderNow,
      rendering: this.renderNow || inWindow(s.aiMusic.renderWindow, s.station.timezone, this.now()),
      nextRotation,
      playlists: this.deps.repo.playlists().map((p) => ({ ...p, counts: this.deps.repo.counts(p.id), complete: this.complete(p) })),
    };
  }
}
