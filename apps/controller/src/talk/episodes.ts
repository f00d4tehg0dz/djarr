import { randomUUID } from "node:crypto";
import type { Db } from "../db.js";

export interface Line {
  /** host, guest or caller */
  role: "host" | "guest" | "caller";
  name: string;
  text: string;
}

export type ManifestItem =
  | { kind: "talk"; file: string; seconds: number; label: string; lines: Line[] }
  | { kind: "music" };

export interface Manifest {
  showId: string;
  showTitle: string;
  title: string;
  language: string;
  talkSeconds: number;
  targetSeconds: number;
  items: ManifestItem[];
}

export type EpisodeStatus = "queued" | "writing" | "rendering" | "ready" | "failed";

export interface Episode {
  id: string;
  showId: string;
  title: string;
  status: EpisodeStatus;
  slotKey: string | null;
  progress: string | null;
  error: string | null;
  manifest: Manifest | null;
  createdAt: string;
  readyAt: string | null;
  lastAiredAt: string | null;
  airings: number;
}

interface Row {
  id: string;
  show_id: string;
  title: string;
  status: EpisodeStatus;
  slot_key: string | null;
  progress: string | null;
  error: string | null;
  manifest: string | null;
  created_at: string;
  ready_at: string | null;
  last_aired_at: string | null;
  airings: number;
}

function toEpisode(r: Row): Episode {
  return {
    id: r.id,
    showId: r.show_id,
    title: r.title,
    status: r.status,
    slotKey: r.slot_key,
    progress: r.progress,
    error: r.error,
    manifest: r.manifest ? (JSON.parse(r.manifest) as Manifest) : null,
    createdAt: r.created_at,
    readyAt: r.ready_at,
    lastAiredAt: r.last_aired_at,
    airings: r.airings,
  };
}

export class EpisodeRepo {
  constructor(private db: Db) {}

  /** Episodes cut short by a restart are dropped so they get produced again. */
  dropInterrupted(): number {
    return Number(this.db.prepare("DELETE FROM talk_episodes WHERE status IN ('queued', 'writing', 'rendering')").run().changes);
  }

  create(showId: string, title: string, slotKey: string | null): Episode {
    if (slotKey) {
      const existing = this.forSlot(slotKey);
      if (existing) return existing;
    }
    const id = randomUUID().slice(0, 12);
    this.db.prepare("INSERT INTO talk_episodes (id, show_id, title, slot_key) VALUES (?, ?, ?, ?)").run(id, showId, title, slotKey);
    return this.get(id)!;
  }

  get(id: string): Episode | undefined {
    const r = this.db.prepare("SELECT * FROM talk_episodes WHERE id = ?").get(id) as Row | undefined;
    return r ? toEpisode(r) : undefined;
  }

  forSlot(slotKey: string): Episode | undefined {
    const r = this.db.prepare("SELECT * FROM talk_episodes WHERE slot_key = ?").get(slotKey) as Row | undefined;
    return r ? toEpisode(r) : undefined;
  }

  list(limit = 50): Episode[] {
    return (this.db.prepare("SELECT * FROM talk_episodes ORDER BY created_at DESC, rowid DESC LIMIT ?").all(limit) as unknown as Row[]).map(toEpisode);
  }

  update(id: string, patch: { status?: EpisodeStatus; progress?: string | null; error?: string | null; title?: string; manifest?: Manifest }): void {
    const sets: string[] = [];
    const values: (string | null)[] = [];
    if (patch.status) {
      sets.push("status = ?");
      values.push(patch.status);
      if (patch.status === "ready") sets.push("ready_at = datetime('now')");
    }
    if (patch.progress !== undefined) (sets.push("progress = ?"), values.push(patch.progress));
    if (patch.error !== undefined) (sets.push("error = ?"), values.push(patch.error));
    if (patch.title !== undefined) (sets.push("title = ?"), values.push(patch.title));
    if (patch.manifest) (sets.push("manifest = ?"), values.push(JSON.stringify(patch.manifest)));
    if (!sets.length) return;
    this.db.prepare(`UPDATE talk_episodes SET ${sets.join(", ")} WHERE id = ?`).run(...values, id);
  }

  markAired(id: string): void {
    this.db.prepare("UPDATE talk_episodes SET airings = airings + 1, last_aired_at = datetime('now') WHERE id = ?").run(id);
  }

  /** The ready episode that has waited longest for a repeat (never-aired first). */
  nextRerun(exclude: string | null, showId: string | null = null): Episode | undefined {
    const r = this.db
      .prepare(
        `SELECT * FROM talk_episodes WHERE status = 'ready' AND id IS NOT ? AND (? IS NULL OR show_id = ?)
         ORDER BY last_aired_at IS NOT NULL, last_aired_at ASC, created_at DESC LIMIT 1`,
      )
      .get(exclude, showId, showId) as Row | undefined;
    return r ? toEpisode(r) : undefined;
  }

  delete(id: string): void {
    this.db.prepare("DELETE FROM talk_episodes WHERE id = ?").run(id);
  }

  /** Ids of finished episodes beyond the newest `keep`, oldest first. */
  surplus(keep: number): string[] {
    const rows = this.db
      .prepare("SELECT id FROM talk_episodes WHERE status IN ('ready', 'failed') ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?")
      .all(keep) as { id: string }[];
    return rows.map((r) => r.id).reverse();
  }
}
