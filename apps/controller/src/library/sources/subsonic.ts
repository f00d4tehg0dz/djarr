import { createHash, randomBytes } from "node:crypto";
import { getJson, trim, type FetchLike, type MusicSource, type RemoteTrack } from "./types.js";

interface SubsonicSong {
  id: string;
  title?: string;
  artist?: string;
  album?: string;
  genre?: string;
  year?: number;
  duration?: number;
}
interface SubsonicResponse {
  "subsonic-response": {
    status: "ok" | "failed";
    error?: { message?: string };
    searchResult3?: { song?: SubsonicSong[] };
  };
}

/**
 * Navidrome, or any server speaking the Subsonic API. Uses token auth
 * (md5 of password + salt) so the password itself is never sent.
 */
export class SubsonicSource implements MusicSource {
  readonly name = "navidrome" as const;
  constructor(
    private cfg: { url: string; user: string; password: string },
    private fetchImpl: FetchLike = fetch,
    private pageSize = 500,
  ) {}

  private auth(): string {
    const salt = randomBytes(8).toString("hex");
    const token = createHash("md5").update(this.cfg.password + salt).digest("hex");
    const q = new URLSearchParams({ u: this.cfg.user, t: token, s: salt, v: "1.16.1", c: "djarr", f: "json" });
    return q.toString();
  }

  private async call(method: string, params: Record<string, string> = {}): Promise<SubsonicResponse["subsonic-response"]> {
    const q = new URLSearchParams(params).toString();
    const body = await getJson<SubsonicResponse>(this.fetchImpl, `${trim(this.cfg.url)}/rest/${method}?${this.auth()}${q ? `&${q}` : ""}`);
    const r = body["subsonic-response"];
    if (r.status !== "ok") throw new Error(`Navidrome: ${r.error?.message ?? "request failed"}`);
    return r;
  }

  async ping(): Promise<void> {
    await this.call("ping");
  }

  async *list(): AsyncGenerator<RemoteTrack> {
    // An empty search3 query returns the whole library on Navidrome, a page at a time.
    for (let offset = 0; ; offset += this.pageSize) {
      const r = await this.call("search3", {
        query: "",
        songCount: String(this.pageSize),
        songOffset: String(offset),
        artistCount: "0",
        albumCount: "0",
      });
      const songs = r.searchResult3?.song ?? [];
      for (const s of songs) {
        yield {
          id: s.id,
          title: s.title ?? "",
          artist: s.artist ?? "",
          album: s.album ?? "",
          genre: s.genre ?? "",
          year: s.year ?? null,
          duration: s.duration ?? null,
        };
      }
      if (songs.length < this.pageSize) return;
    }
  }

  streamUrl(id: string): string {
    return `${trim(this.cfg.url)}/rest/stream?${this.auth()}&id=${encodeURIComponent(id)}`;
  }

  coverUrl(id: string): string {
    return `${trim(this.cfg.url)}/rest/getCoverArt?${this.auth()}&id=${encodeURIComponent(id)}&size=600`;
  }
}
