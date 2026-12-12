import type { Db } from "./db.js";
import type { DjLoop } from "./dj/loop.js";
import type { RequestService } from "./dj/requests.js";
import type { EventHub, OnAir } from "./events.js";
import type { TrackRepo } from "./library/tracks.js";
import { guessFromFilename } from "./library/scan.js";
import type { TalkChannel } from "./talk/channel.js";
import type { AiMusicChannel } from "./aimusic/channel.js";
import type { AiMusicRepo } from "./aimusic/repo.js";

export interface HistoryRow {
  kind: string;
  title: string;
  artist: string;
  script: string | null;
  started_at: string;
  trackId: number | null;
  album: string | null;
}

/** Records what is on air, from playout's track-change reports. */
export class OnAirLog {
  current: OnAir | null = null;
  currentTalk: OnAir | null = null;
  talk: TalkChannel | null = null;
  currentAi: OnAir | null = null;
  /** Extra music stations, by slot. */
  currentStations = new Map<number, OnAir>();
  ai: { channel: AiMusicChannel; repo: AiMusicRepo } | null = null;
  /** When playout last reported anything (for the system check). */
  lastReportAt: number | null = null;

  constructor(
    private db: Db,
    private tracks: TrackRepo,
    private dj: DjLoop,
    private requests: RequestService,
    private events: EventHub,
  ) {}

  /** Handle one report from playout: the metadata of the item that just started. */
  report(meta: Record<string, string>): OnAir {
    this.lastReportAt = Date.now();
    if (meta.djarr_channel === "talk") return this.reportTalk(meta);
    if (meta.djarr_channel === "ai") return this.reportAi(meta);
    const station = meta.djarr_channel?.match(/^station-(\d+)$/);
    if (station) return this.reportStation(Number(station[1]), meta);
    const prepared = meta.djarr_id ? this.dj.prepared.get(meta.djarr_id) : undefined;
    let onAir: OnAir;
    const startedAt = new Date().toISOString();
    const host = prepared?.host ?? null;
    const show = prepared?.show ?? null;
    if (prepared && prepared.kind !== "track") {
      onAir = {
        kind: prepared.kind,
        title: meta.title ?? "",
        artist: meta.artist ?? "",
        trackId: null,
        script: prepared.script,
        requestId: null,
        startedAt,
        host,
        show,
      };
    } else {
      const track =
        prepared?.track ?? (meta.filename ? this.tracks.byPath(meta.filename) : undefined) ?? null;
      const guess = meta.filename ? guessFromFilename(meta.filename) : { title: "", artist: "" };
      onAir = {
        kind: prepared ? "track" : "safety",
        title: track?.title ?? meta.title ?? guess.title,
        artist: track?.artist ?? meta.artist ?? guess.artist,
        trackId: track?.id ?? null,
        album: track?.album || null,
        script: null,
        requestId: prepared?.requestId ?? null,
        startedAt,
        host,
        show,
      };
      if (onAir.requestId) this.requests.markPlayed(onAir.requestId);
    }
    if (meta.djarr_id) this.dj.prepared.delete(meta.djarr_id);
    this.db
      .prepare("INSERT INTO plays (kind, track_id, title, artist, script, request_id) VALUES (?, ?, ?, ?, ?, ?)")
      .run(onAir.kind === "safety" ? "track" : onAir.kind, onAir.trackId, onAir.title, onAir.artist, onAir.script, onAir.requestId);
    this.current = onAir;
    this.events.publish({ type: "on-air", data: onAir });
    return onAir;
  }

  /** The talk channel: talk segments and music breaks. */
  private reportTalk(meta: Record<string, string>): OnAir {
    const prepared = meta.djarr_id ? this.talk?.prepared.get(meta.djarr_id) : undefined;
    if (meta.djarr_id) this.talk?.prepared.delete(meta.djarr_id);
    const guess = meta.filename ? guessFromFilename(meta.filename) : { title: "", artist: "" };
    const onAir: OnAir = prepared
      ? {
          kind: prepared.kind,
          title: prepared.title,
          artist: prepared.artist,
          trackId: prepared.track?.id ?? null,
          script: prepared.label,
          requestId: null,
          startedAt: new Date().toISOString(),
          host: prepared.host,
          show: prepared.show || null,
          ...(prepared.aiSong ? { aiSongId: prepared.aiSong.id } : {}),
        }
      : {
          kind: "safety",
          title: meta.title ?? guess.title,
          artist: meta.artist ?? guess.artist,
          trackId: (meta.filename ? this.tracks.byPath(meta.filename)?.id : undefined) ?? null,
          script: null,
          requestId: null,
          startedAt: new Date().toISOString(),
          host: null,
          show: null,
        };
    this.db
      .prepare("INSERT INTO plays (kind, track_id, title, artist, script, channel) VALUES (?, ?, ?, ?, ?, 'talk')")
      .run(onAir.kind === "safety" ? "track" : onAir.kind, onAir.trackId, onAir.title, onAir.artist, onAir.script);
    this.currentTalk = onAir;
    this.events.publish({ type: "talk-on-air", data: onAir });
    return onAir;
  }

  /** The AI music channel: generated songs only (silence if none are ready). */
  private reportAi(meta: Record<string, string>): OnAir {
    if (meta.djarr_kind === "voice") {
      // The block intro: logged, but the player keeps showing the song.
      const voice: OnAir = { kind: "voice", title: meta.title ?? "", artist: "", trackId: null, script: null, requestId: null, startedAt: new Date().toISOString(), host: null, show: meta.artist ?? null };
      this.db.prepare("INSERT INTO plays (kind, track_id, title, artist, script, channel) VALUES ('voice', NULL, ?, '', ?, 'ai')").run(voice.title, voice.show);
      return voice;
    }
    const prepared = meta.djarr_id ? this.ai?.channel.prepared.get(meta.djarr_id) : undefined;
    if (meta.djarr_id) this.ai?.channel.prepared.delete(meta.djarr_id);
    if (prepared) this.ai?.repo.markPlayed(prepared.song.id);
    const onAir: OnAir = {
      kind: prepared ? "track" : "safety",
      title: prepared?.song.title ?? meta.title ?? "",
      artist: meta.artist ?? "",
      trackId: null,
      script: null,
      requestId: null,
      startedAt: new Date().toISOString(),
      host: null,
      show: prepared?.song.genre ?? meta.genre ?? null,
      ...(prepared ? { aiSongId: prepared.song.id } : {}),
    };
    this.db
      .prepare("INSERT INTO plays (kind, track_id, title, artist, script, channel) VALUES ('track', NULL, ?, ?, ?, 'ai')")
      .run(onAir.title, onAir.artist, onAir.show);
    this.currentAi = onAir;
    this.events.publish({ type: "ai-on-air", data: onAir });
    return onAir;
  }

  /** An extra music station: library songs only. */
  private reportStation(slot: number, meta: Record<string, string>): OnAir {
    const byId = meta.djarr_track ? this.tracks.get(Number(meta.djarr_track)) : undefined;
    const track = byId ?? (meta.filename ? this.tracks.byPath(meta.filename) : undefined);
    const guess = meta.filename ? guessFromFilename(meta.filename) : { title: "", artist: "" };
    const onAir: OnAir = {
      kind: "track",
      title: track?.title ?? meta.title ?? guess.title,
      artist: track?.artist ?? meta.artist ?? guess.artist,
      trackId: track?.id ?? null,
      script: null,
      requestId: null,
      startedAt: new Date().toISOString(),
      host: null,
      show: null,
      album: track?.album || null,
    };
    this.db
      .prepare("INSERT INTO plays (kind, track_id, title, artist, channel) VALUES ('track', ?, ?, ?, ?)")
      .run(onAir.trackId, onAir.title, onAir.artist, `station-${slot}`);
    this.currentStations.set(slot, onAir);
    this.events.publish({ type: "station-on-air", data: { ...onAir, slot } });
    return onAir;
  }

  history(limit = 20, channel = "radio"): HistoryRow[] {
    return this.db
      .prepare(
        `SELECT p.kind, p.title, p.artist, p.script, p.started_at, p.track_id AS trackId, t.album
         FROM plays p LEFT JOIN tracks t ON t.id = p.track_id
         WHERE p.channel = ? ORDER BY p.id DESC LIMIT ?`,
      )
      .all(channel, limit) as unknown as HistoryRow[];
  }
}
