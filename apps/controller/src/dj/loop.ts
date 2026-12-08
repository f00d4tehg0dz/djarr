import { randomUUID } from "node:crypto";
import { createBrain, type BrainProvider } from "../brain/index.js";
import { BudgetedBrain } from "../brain/budget.js";
import type { Library } from "../library/index.js";
import type { Db } from "../db.js";
import { languagePack } from "../i18n.js";
import type { Track, TrackRepo } from "../library/tracks.js";
import type { Playout } from "../playout.js";
import type { SettingsStore } from "../settings.js";
import { chooseVoice, type VoiceClient } from "../voice.js";
import { daypart, localHour, spokenDate, spokenTime, type WeatherService } from "./context.js";
import type { StationAudio } from "../imaging.js";
import { writeNews, type NewsService } from "./news.js";
import { pickNext } from "./picker.js";
import { hitsFirst } from "../library/hits.js";
import type { RequestService } from "./requests.js";
import { preferGenres, whoIsOnAir, type OnAir } from "./schedule.js";
import { writeScript } from "./script.js";
import { speechStyle } from "../voice-style.js";

/** What we queued, so the on-air callback can say what it is. */
export interface Prepared {
  kind: "track" | "voice" | "news" | "jingle";
  track: Track | null;
  script: string | null;
  requestId: number | null;
  host?: string | null;
  show?: string | null;
}

/**
 * Talk, news and jingles skip Liquidsoap's autocue analysis (it is for
 * songs), and hand over to the next item without a crossfade so the last
 * words are never faded out.
 */
const NO_AUTOCUE = { liq_disable_autocue: "true", liq_cross_duration: "0.1" };

export interface Logger {
  info(msg: string | object, ...rest: unknown[]): void;
  warn(msg: string | object, ...rest: unknown[]): void;
  error(msg: string | object, ...rest: unknown[]): void;
}

/**
 * The DJ. Every few seconds it checks whether playout has something
 * waiting; if not, it prepares the next block (an optional voice break
 * and a song) and hands it over. Talk is best-effort: if the brain or the
 * voice fails, the song still goes out.
 */
export class DjLoop {
  readonly prepared = new Map<string, Prepared>();
  private busy = false;
  private warnedEmpty = false;
  private timer: NodeJS.Timeout | null = null;
  private songsSinceTalk = Number.POSITIVE_INFINITY;
  private lastIdentHour: number | null = null;
  private lastQueued: Track | null = null;
  private lastSlotKey: string | null = null;
  private songsSinceJingle = 0;
  private nextNewsAt = 0;
  private brainCache: { key: string; brain: BrainProvider | null } | null = null;

  constructor(
    private deps: {
      db: Db;
      settings: SettingsStore;
      tracks: TrackRepo;
      library: Library;
      requests: RequestService;
      playout: Playout;
      voice: VoiceClient;
      weather: WeatherService;
      news: NewsService;
      imaging: StationAudio;
      log: Logger;
      now?: () => Date;
      fetchImpl?: typeof fetch;
    },
  ) {}

  /** Current brain for the saved settings; rebuilt when settings change. */
  brain(): BrainProvider | null {
    const b = this.deps.settings.get().brain;
    const key = JSON.stringify(b);
    if (this.brainCache?.key !== key) {
      const raw = b.provider === "none" ? null : createBrain(b, this.deps.fetchImpl);
      const brain = raw
        ? new BudgetedBrain(raw, this.deps.db, () => this.deps.settings.get().brain.dailyTokenBudget)
        : null;
      this.brainCache = { key, brain };
    }
    return this.brainCache.brain;
  }

  start(intervalMs = 3000): void {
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
      const waiting = await this.deps.playout.queueLength();
      if (waiting === 0) await this.prepareBlock();
    } catch (err) {
      this.deps.log.warn(`DJ tick failed: ${(err as Error).message}`);
    } finally {
      this.busy = false;
    }
  }

  /** Who is presenting right now (the default DJ when no schedule slot matches). */
  onAir(): OnAir {
    return whoIsOnAir(this.deps.settings.get(), this.deps.now?.() ?? new Date());
  }

  async prepareBlock(): Promise<void> {
    const { settings, tracks, requests, weather, log } = this.deps;
    const s = settings.get();
    const pack = languagePack(s.station.language);
    const now = this.deps.now?.() ?? new Date();
    const hour = localHour(now, s.station.timezone);
    const brain = this.brain();
    const host = whoIsOnAir(s, now);
    const handover = this.lastSlotKey !== host.slotKey;
    const tag = { host: host.name, show: host.show };

    // 1. What plays next: a listener request wins, otherwise the DJ picks.
    const requested = s.requests.enabled ? requests.takeNext() : null;
    let next: Track | null = requested?.track ?? null;
    if (!next) {
      const total = tracks.count();
      // Songs already queued but not yet on air count as played.
      const pending = new Set([...this.prepared.values()].flatMap((p) => (p.track ? [p.track.id] : [])));
      const eligible = tracks
        .eligible(Math.min(50, Math.floor(total / 2)), Math.min(5, Math.floor(total / 4)))
        .filter((t) => !pending.has(t.id));
      const fallback = tracks.all().filter((t) => !pending.has(t.id));
      // Mostly hits, with deep cuts mixed in (see Music > Hits).
      const candidates = hitsFirst(preferGenres(eligible.length ? eligible : fallback.length ? fallback : tracks.all(), host.genres), s.hits.share);
      const wx = await weather.current(s.station.location);
      const pick = await pickNext(
        candidates,
        {
          localTime: spokenTime(now, s.station.timezone, pack),
          daypart: daypart(hour),
          weather: wx ? `${wx.summary}, ${wx.temperatureC}°C` : null,
          recent: this.recentTracks(5),
          stationStyle: [s.station.tagline, host.show && `show: ${host.show}`, host.genres.length && `leaning towards ${host.genres.join(", ")}`]
            .filter(Boolean)
            .join("; "),
        },
        s.dj.aiPicks ? brain : null,
      );
      if (!pick) {
        if (!this.warnedEmpty) log.warn("The library is empty; nothing to schedule. Add music and rescan.");
        this.warnedEmpty = true;
        return;
      }
      this.warnedEmpty = false;
      next = pick.track;
      log.info(`Next: ${next.title} by ${next.artist} (${pick.by}: ${pick.reason})`);
    }

    const choice = s.voice.engine === "none" ? null : chooseVoice(host.voice, pack);
    const bed = s.imaging.beds ? await this.deps.imaging.bed() : null;
    let talked = false;

    // 2. A new show starts with a jingle.
    if (handover && s.imaging.jingles && this.lastSlotKey !== null) await this.pushJingle(tag);

    // 3. News on the hour (or every N minutes), before the DJ's link.
    if (s.news.enabled && choice && now.getTime() >= this.nextNewsAt) {
      const aired = await this.newsBreak(s, pack, brain, host, choice, bed);
      // On failure, try again in 10 minutes rather than on every block.
      this.nextNewsAt = now.getTime() + (aired ? s.news.everyMinutes : 10) * 60_000;
      talked ||= aired;
    }

    // 4. Should the DJ talk before the song?
    const identDue = this.lastIdentHour !== hour;
    const talk = choice !== null && (requested !== null || identDue || handover || this.songsSinceTalk >= host.talkEvery);
    if (talk && choice) {
      try {
        const wx = identDue ? await weather.current(s.station.location) : null;
        const script = await writeScript(
          {
            station: s.station.name,
            tagline: s.station.tagline,
            djName: host.name,
            style: host.style,
            maxWords: s.dj.maxWords,
            localTime: spokenTime(now, s.station.timezone, pack),
            localDate: spokenDate(now, s.station.timezone, pack),
            daypart: daypart(hour),
            ident: identDue || handover,
            timeCheck: identDue,
            weather: wx,
            showStart: handover ? { show: host.show } : null,
            previous: this.lastQueued,
            next,
            request: requested ? { requester: requested.request.requester, text: requested.request.text } : null,
            speech: speechStyle([choice.engine], pack.code),
          },
          pack,
          brain,
        );
        const clip = await this.deps.voice.render(script.text, choice, host.voice.speed, bed ? { bed, bedLevelDb: s.imaging.bedLevelDb } : undefined);
        await this.pushItem("voice", clip, script.text, tag, { title: s.station.name, artist: host.name });
        this.songsSinceTalk = 0;
        if (identDue) this.lastIdentHour = hour;
        talked = true;
        log.info(`DJ break (${host.name}, ${script.by}, ${choice.engine}/${choice.voice}): ${script.text}`);
      } catch (err) {
        log.warn(`Skipping DJ break: ${(err as Error).message}`);
      }
    }

    // 5. No talk this time? Maybe a jingle.
    if (!talked && !handover && s.imaging.jingles && s.imaging.jingleEvery > 0 && this.songsSinceJingle >= s.imaging.jingleEvery) {
      await this.pushJingle(tag);
    }
    this.lastSlotKey = host.slotKey;

    // 6. The song.
    const id = randomUUID();
    this.prepared.set(id, { kind: "track", track: next, script: null, requestId: requested?.request.id ?? null, ...tag });
    await this.deps.playout.push({ path: this.deps.library.playable(next.path), meta: { djarr_kind: "track", djarr_id: id } });
    this.songsSinceTalk++;
    this.songsSinceJingle++;
    this.lastQueued = next;
    this.trimPrepared();
  }

  private async pushItem(
    kind: "voice" | "news" | "jingle",
    path: string,
    script: string | null,
    tag: { host: string; show: string | null },
    meta: Record<string, string>,
  ): Promise<void> {
    const id = randomUUID();
    this.prepared.set(id, { kind, track: null, script, requestId: null, ...tag });
    await this.deps.playout.push({ path, meta: { djarr_kind: kind, djarr_id: id, ...meta, ...NO_AUTOCUE } });
  }

  private async pushJingle(tag: { host: string; show: string | null }): Promise<void> {
    const file = await this.deps.imaging.jingle();
    if (!file) return;
    const s = this.deps.settings.get();
    try {
      await this.pushItem("jingle", file, null, tag, { title: s.station.name, artist: s.station.name });
      this.songsSinceJingle = 0;
    } catch (err) {
      this.deps.log.warn(`Skipping jingle: ${(err as Error).message}`);
    }
  }

  private async newsBreak(
    s: ReturnType<SettingsStore["get"]>,
    pack: ReturnType<typeof languagePack>,
    brain: BrainProvider | null,
    host: OnAir,
    choice: NonNullable<ReturnType<typeof chooseVoice>>,
    bed: string | null,
  ): Promise<boolean> {
    const feeds = s.news.feeds.length ? s.news.feeds : pack.news.map((f) => f.url);
    if (!feeds.length) return false;
    try {
      const headlines = await this.deps.news.headlines(feeds, s.news.maxHeadlines);
      if (!headlines.length) {
        this.deps.log.warn("News is on but no headlines could be fetched.");
        return false;
      }
      const script = await writeNews(headlines, pack, brain, { name: host.name, station: s.station.name });
      const clip = await this.deps.voice.render(script.text, choice, host.voice.speed, bed ? { bed, bedLevelDb: s.imaging.bedLevelDb } : undefined);
      await this.pushItem("news", clip, script.text, { host: host.name, show: host.show }, { title: s.station.name, artist: host.name });
      this.deps.log.info(`News (${script.by}): ${script.text}`);
      return true;
    } catch (err) {
      this.deps.log.warn(`Skipping news: ${(err as Error).message}`);
      return false;
    }
  }

  private recentTracks(n: number): { title: string; artist: string }[] {
    return this.deps.db
      .prepare("SELECT title, artist FROM plays WHERE kind = 'track' AND channel = 'radio' ORDER BY id DESC LIMIT ?")
      .all(n) as { title: string; artist: string }[];
  }

  private trimPrepared(): void {
    while (this.prepared.size > 50) {
      const oldest = this.prepared.keys().next().value as string;
      this.prepared.delete(oldest);
    }
  }
}
