import type { Db } from "../db.js";

export type PlaylistStatus = "building" | "live" | "archived";
export type SongStatus = "brief" | "rendering" | "ready" | "failed";

export interface Playlist {
  id: number;
  label: string;
  status: PlaylistStatus;
  language: string;
  genres: string[];
  createdAt: string;
  liveAt: string | null;
  archivedAt: string | null;
}

export interface AiSong {
  id: number;
  playlistId: number;
  genre: string;
  title: string;
  caption: string;
  lyrics: string;
  bpm: number | null;
  keyScale: string | null;
  instrumental: boolean;
  status: SongStatus;
  taskId: string | null;
  file: string | null;
  duration: number | null;
  error: string | null;
  attempts: number;
  plays: number;
  lastPlayedAt: string | null;
  readyAt: string | null;
}

export interface NewSong {
  genre: string;
  title: string;
  caption: string;
  lyrics: string;
  bpm: number | null;
  keyScale: string | null;
  instrumental: boolean;
}

type Row = Record<string, unknown>;

function toPlaylist(r: Row): Playlist {
  return {
    id: Number(r.id),
    label: String(r.label),
    status: r.status as PlaylistStatus,
    language: String(r.language),
    genres: JSON.parse(String(r.genres)) as string[],
    createdAt: String(r.created_at),
    liveAt: (r.live_at as string | null) ?? null,
    archivedAt: (r.archived_at as string | null) ?? null,
  };
}

function toSong(r: Row): AiSong {
  return {
    id: Number(r.id),
    playlistId: Number(r.playlist_id),
    genre: String(r.genre),
    title: String(r.title),
    caption: String(r.caption),
    lyrics: String(r.lyrics),
    bpm: r.bpm == null ? null : Number(r.bpm),
    keyScale: (r.key_scale as string | null) ?? null,
    instrumental: Number(r.instrumental) === 1,
    status: r.status as SongStatus,
    taskId: (r.task_id as string | null) ?? null,
    file: (r.file as string | null) ?? null,
    duration: r.duration == null ? null : Number(r.duration),
    error: (r.error as string | null) ?? null,
    attempts: Number(r.attempts),
    plays: Number(r.plays),
    lastPlayedAt: (r.last_played_at as string | null) ?? null,
    readyAt: (r.ready_at as string | null) ?? null,
  };
}

/** Playlists (one per rotation) and their generated songs. */
export class AiMusicRepo {
  constructor(private db: Db) {}

  createPlaylist(label: string, language: string, genres: string[]): Playlist {
    const r = this.db
      .prepare("INSERT INTO ai_playlists (label, language, genres) VALUES (?, ?, ?) RETURNING *")
      .get(label, language, JSON.stringify(genres)) as Row;
    return toPlaylist(r);
  }

  playlist(id: number): Playlist | undefined {
    const r = this.db.prepare("SELECT * FROM ai_playlists WHERE id = ?").get(id) as Row | undefined;
    return r ? toPlaylist(r) : undefined;
  }

  playlists(): Playlist[] {
    return (this.db.prepare("SELECT * FROM ai_playlists ORDER BY id DESC").all() as Row[]).map(toPlaylist);
  }

  byStatus(status: PlaylistStatus): Playlist | undefined {
    const r = this.db.prepare("SELECT * FROM ai_playlists WHERE status = ? ORDER BY id DESC LIMIT 1").get(status) as Row | undefined;
    return r ? toPlaylist(r) : undefined;
  }

  /** Put a playlist on air; the one it replaces moves to the archive. */
  goLive(id: number, at: Date = new Date()): Playlist | undefined {
    const when = at.toISOString();
    const old = this.byStatus("live");
    this.db.exec("BEGIN");
    try {
      if (old && old.id !== id) this.db.prepare("UPDATE ai_playlists SET status = 'archived', archived_at = ? WHERE id = ?").run(when, old.id);
      this.db.prepare("UPDATE ai_playlists SET status = 'live', live_at = ?, archived_at = NULL WHERE id = ?").run(when, id);
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    return old && old.id !== id ? this.playlist(old.id) : undefined;
  }

  setGenres(id: number, genres: string[]): void {
    this.db.prepare("UPDATE ai_playlists SET genres = ? WHERE id = ?").run(JSON.stringify(genres), id);
  }

  deletePlaylist(id: number): void {
    this.db.prepare("DELETE FROM ai_songs WHERE playlist_id = ?").run(id);
    this.db.prepare("DELETE FROM ai_playlists WHERE id = ?").run(id);
  }

  /** Archived playlists beyond the newest `keep`. */
  surplusArchives(keep: number): Playlist[] {
    return (
      this.db.prepare("SELECT * FROM ai_playlists WHERE status = 'archived' ORDER BY id DESC LIMIT -1 OFFSET ?").all(keep) as Row[]
    ).map(toPlaylist);
  }

  addSongs(playlistId: number, songs: NewSong[]): void {
    const stmt = this.db.prepare(
      "INSERT INTO ai_songs (playlist_id, genre, title, caption, lyrics, bpm, key_scale, instrumental) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    );
    for (const s of songs) stmt.run(playlistId, s.genre, s.title, s.caption, s.lyrics, s.bpm, s.keyScale, s.instrumental ? 1 : 0);
  }

  song(id: number): AiSong | undefined {
    const r = this.db.prepare("SELECT * FROM ai_songs WHERE id = ?").get(id) as Row | undefined;
    return r ? toSong(r) : undefined;
  }

  songs(playlistId: number, status?: SongStatus): AiSong[] {
    const rows = status
      ? this.db.prepare("SELECT * FROM ai_songs WHERE playlist_id = ? AND status = ? ORDER BY genre, id").all(playlistId, status)
      : this.db.prepare("SELECT * FROM ai_songs WHERE playlist_id = ? ORDER BY genre, id").all(playlistId);
    return (rows as Row[]).map(toSong);
  }

  /** Song counts per genre and status. */
  counts(playlistId: number): Record<string, Record<SongStatus, number>> {
    const out: Record<string, Record<SongStatus, number>> = {};
    const rows = this.db
      .prepare("SELECT genre, status, count(*) AS n FROM ai_songs WHERE playlist_id = ? GROUP BY genre, status")
      .all(playlistId) as { genre: string; status: SongStatus; n: number }[];
    for (const r of rows) {
      out[r.genre] ??= { brief: 0, rendering: 0, ready: 0, failed: 0 };
      out[r.genre]![r.status] = Number(r.n);
    }
    return out;
  }

  /** The next song to render: one already started first (it survives restarts), then the oldest brief. */
  nextToRender(playlistId: number): AiSong | undefined {
    const r = this.db
      .prepare(
        "SELECT * FROM ai_songs WHERE playlist_id = ? AND status IN ('rendering', 'brief') ORDER BY status = 'rendering' DESC, id LIMIT 1",
      )
      .get(playlistId) as Row | undefined;
    return r ? toSong(r) : undefined;
  }

  update(id: number, patch: Partial<Pick<AiSong, "status" | "taskId" | "file" | "duration" | "error" | "attempts">>): void {
    const cols: Record<string, string> = { status: "status", taskId: "task_id", file: "file", duration: "duration", error: "error", attempts: "attempts" };
    const sets: string[] = [];
    const vals: (string | number | null)[] = [];
    for (const [k, v] of Object.entries(patch)) {
      sets.push(`${cols[k]} = ?`);
      vals.push(v as string | number | null);
    }
    if (patch.status === "ready") sets.push("ready_at = datetime('now')");
    if (!sets.length) return;
    this.db.prepare(`UPDATE ai_songs SET ${sets.join(", ")} WHERE id = ?`).run(...vals, id);
  }

  /** Failed songs go back in line to be rendered again. */
  retryFailed(playlistId: number): number {
    return Number(
      this.db.prepare("UPDATE ai_songs SET status = 'brief', error = NULL, task_id = NULL, attempts = 0 WHERE playlist_id = ? AND status = 'failed'").run(playlistId)
        .changes,
    );
  }

  deleteSong(id: number): void {
    this.db.prepare("DELETE FROM ai_songs WHERE id = ?").run(id);
  }

  markPlayed(id: number): void {
    this.db.prepare("UPDATE ai_songs SET plays = plays + 1, last_played_at = datetime('now') WHERE id = ?").run(id);
  }
}
