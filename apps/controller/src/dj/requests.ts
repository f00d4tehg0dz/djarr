import { completeJson, type BrainProvider } from "../brain/index.js";
import type { Db } from "../db.js";
import type { EventHub } from "../events.js";
import { keywordQuery, searchTracks, type MusicQuery } from "../library/search.js";
import { describe, type Track, type TrackRepo } from "../library/tracks.js";

export interface RequestRow {
  id: number;
  text: string;
  requester: string;
  status: "pending" | "matched" | "unmatched" | "queued" | "played" | "rejected";
  track_id: number | null;
  note: string | null;
  created_at: string;
}

export class RateLimitedError extends Error {}

export const PARSE_PROMPT =
  "You turn a radio listener's song request into a search query for a music library. " +
  "The request can be in any language. Keep artist names and song titles in their original form. " +
  "Reply as JSON with these keys (use null when not mentioned): " +
  '{"artist": string|null, "title": string|null, "genre": string|null, "mood": string|null, ' +
  '"yearFrom": number|null, "yearTo": number|null, "keywords": string[]}. ' +
  'Example: "something chill from the 90s" -> {"artist": null, "title": null, "genre": null, "mood": "chill", ' +
  '"yearFrom": 1990, "yearTo": 1999, "keywords": ["chill"]}';

/**
 * Plain-language requests. A request is understood by the brain (or a
 * keyword fallback), matched against the library, then waits for the DJ
 * to slot it in. Listeners never control playback directly.
 */
export class RequestService {
  constructor(
    private db: Db,
    private tracks: TrackRepo,
    private events: EventHub,
    private brain: () => BrainProvider | null,
  ) {}

  submit(text: string, requester: string, client: string, perHour: number): RequestRow {
    const recent = this.db
      .prepare("SELECT count(*) AS n FROM requests WHERE client = ? AND created_at > datetime('now', '-1 hour')")
      .get(client) as { n: number };
    if (recent.n >= perHour) throw new RateLimitedError(`Limit of ${perHour} requests per hour reached`);
    const info = this.db
      .prepare("INSERT INTO requests (text, requester, client) VALUES (?, ?, ?)")
      .run(text.trim().slice(0, 300), requester.trim().slice(0, 40) || "a listener", client);
    const row = this.get(Number(info.lastInsertRowid))!;
    this.resolve(row.id).catch(() => undefined);
    return row;
  }

  get(id: number): RequestRow | undefined {
    return this.db.prepare("SELECT * FROM requests WHERE id = ?").get(id) as RequestRow | undefined;
  }

  recent(limit = 20): RequestRow[] {
    return this.db.prepare("SELECT * FROM requests ORDER BY id DESC LIMIT ?").all(limit) as unknown as RequestRow[];
  }

  /** Oldest matched request whose track exists, marked as queued. */
  takeNext(): { request: RequestRow; track: Track } | null {
    const rows = this.db
      .prepare("SELECT * FROM requests WHERE status = 'matched' ORDER BY id ASC LIMIT 5")
      .all() as unknown as RequestRow[];
    for (const r of rows) {
      const track = r.track_id ? this.tracks.get(r.track_id) : undefined;
      if (track) {
        this.setStatus(r.id, "queued", r.note);
        return { request: { ...r, status: "queued" }, track };
      }
      this.setStatus(r.id, "unmatched", "That song is no longer in the library.");
    }
    return null;
  }

  markPlayed(id: number): void {
    this.setStatus(id, "played", null);
  }

  async parse(text: string): Promise<MusicQuery> {
    const brain = this.brain();
    if (brain) {
      try {
        const q = await completeJson<MusicQuery>(
          brain,
          [
            { role: "system", content: PARSE_PROMPT },
            { role: "user", content: text },
          ],
          { temperature: 0.1, maxTokens: 200 },
        );
        if (q) {
          const fallback = keywordQuery(text);
          return { ...q, keywords: [...(Array.isArray(q.keywords) ? q.keywords : []), ...(fallback.keywords ?? [])] };
        }
      } catch {
        // fall back to keywords
      }
    }
    return keywordQuery(text);
  }

  private async resolve(id: number): Promise<void> {
    const row = this.get(id);
    if (!row) return;
    const query = await this.parse(row.text);
    const matches = searchTracks(this.tracks.all(), query, 5);
    if (!matches.length) {
      this.setStatus(id, "unmatched", "Couldn't find anything like that in the library.");
      return;
    }
    // Among near-equal best matches, pick at random so the same request
    // doesn't always give the same song.
    const top = matches.filter((m) => m.score >= matches[0]!.score * 0.85);
    const chosen = top[Math.floor(Math.random() * top.length)]!.track;
    this.db.prepare("UPDATE requests SET track_id = ? WHERE id = ?").run(chosen.id, id);
    this.setStatus(id, "matched", `Coming up: ${describe(chosen)}`);
  }

  private setStatus(id: number, status: RequestRow["status"], note: string | null): void {
    this.db.prepare("UPDATE requests SET status = ?, note = ? WHERE id = ?").run(status, note, id);
    this.events.publish({ type: "request", data: { id, status, note } });
  }
}
