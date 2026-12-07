import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseFile } from "music-metadata";
import type { SettingsStore } from "../settings.js";
import type { Track, TrackRepo } from "./tracks.js";
import type { Library } from "./index.js";

export interface Image {
  data: Buffer;
  type: string;
}

const MAX_BYTES = 5 * 1024 * 1024;
/** How long "no cover anywhere" is remembered before trying again. */
const RETRY_MISSING_MS = 7 * 24 * 3600 * 1000;
const FOLDER_NAMES = ["cover", "folder", "front", "album", "albumart", "artwork"];
const USER_AGENT = "djarr/0.1 ( https://github.com/f00d4tehg0dz/djarr )";

export function imageType(data: Buffer): string | null {
  if (data.length > 3 && data[0] === 0xff && data[1] === 0xd8) return "image/jpeg";
  if (data.length > 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (data.length > 12 && data.subarray(0, 4).toString() === "RIFF" && data.subarray(8, 12).toString() === "WEBP") return "image/webp";
  if (data.length > 6 && data.subarray(0, 3).toString() === "GIF") return "image/gif";
  return null;
}

/** Albums share one cover, so they share one cache entry. Singles get their own. */
export function artKey(t: Pick<Track, "id" | "artist" | "album">): string {
  if (!t.album.trim()) return `t${t.id}`;
  return "a" + createHash("sha1").update(`${t.artist.toLowerCase().trim()}\u0000${t.album.toLowerCase().trim()}`).digest("hex").slice(0, 20);
}

/** Lucene query value for MusicBrainz search. */
function q(v: string): string {
  return `"${v.replace(/[\\"]/g, " ").trim()}"`;
}

/**
 * Album art for library songs. Tries, in order: art embedded in the file,
 * a cover image next to it, the media server, and (if allowed) MusicBrainz's
 * Cover Art Archive. Whatever is found is cached on disk; so is "nothing",
 * for a week.
 */
export class AlbumArt {
  private inflight = new Map<string, Promise<Image | null>>();
  private onlineQueue: Promise<unknown> = Promise.resolve();

  constructor(
    private deps: {
      tracks: TrackRepo;
      library: Library;
      settings: SettingsStore;
      dir: string;
      fetchImpl?: typeof fetch;
      log?: (msg: string) => void;
      /** Gap between MusicBrainz requests (their limit is one per second). */
      onlineGapMs?: number;
    },
  ) {}

  async forTrack(id: number): Promise<Image | null> {
    const track = this.deps.tracks.get(id);
    if (!track) return null;
    const key = artKey(track);
    let job = this.inflight.get(key);
    if (!job) {
      job = this.load(key, track).finally(() => this.inflight.delete(key));
      this.inflight.set(key, job);
    }
    return job;
  }

  private async load(key: string, track: Track): Promise<Image | null> {
    const file = join(this.deps.dir, `${key}.img`);
    const none = join(this.deps.dir, `${key}.none`);
    const cached = await readFile(file).catch(() => null);
    if (cached) return { data: cached, type: imageType(cached) ?? "image/jpeg" };
    const miss = await stat(none).catch(() => null);
    if (miss && Date.now() - miss.mtimeMs < RETRY_MISSING_MS) return null;

    const found = await this.find(track);
    await mkdir(this.deps.dir, { recursive: true }).catch(() => undefined);
    if (found) await writeFile(file, found.data).catch(() => undefined);
    else await writeFile(none, "").catch(() => undefined);
    return found;
  }

  private async find(track: Track): Promise<Image | null> {
    const local = this.deps.library.localFile(track.path);
    if (local) {
      const embedded = await this.embedded(local);
      if (embedded) return embedded;
      const folder = await this.folderImage(local);
      if (folder) return folder;
    }
    const server = this.deps.library.coverUrl(track.path);
    if (server) {
      const img = await this.fetchImage(server);
      if (img) return img;
    }
    if (this.deps.settings.get().art.online && track.artist && (track.album || track.title)) {
      return this.online(track);
    }
    return null;
  }

  private async embedded(path: string): Promise<Image | null> {
    try {
      const meta = await parseFile(path, { duration: false, skipCovers: false });
      const pic = meta.common.picture?.find((p) => /front/i.test(p.type ?? "")) ?? meta.common.picture?.[0];
      if (!pic || pic.data.length > MAX_BYTES) return null;
      const data = Buffer.from(pic.data);
      const type = imageType(data);
      return type ? { data, type } : null;
    } catch {
      return null;
    }
  }

  private async folderImage(path: string): Promise<Image | null> {
    const dir = dirname(path);
    const names = await readdir(dir).catch(() => [] as string[]);
    const pick = names
      .filter((n) => /\.(jpe?g|png|webp)$/i.test(n))
      .sort((a, b) => rank(a) - rank(b))[0];
    if (!pick || rank(pick) === FOLDER_NAMES.length) return null;
    const data = await readFile(join(dir, pick)).catch(() => null);
    if (!data || data.length > MAX_BYTES) return null;
    const type = imageType(data);
    return type ? { data, type } : null;
  }

  private async fetchImage(url: string, headers: Record<string, string> = {}): Promise<Image | null> {
    try {
      const res = await (this.deps.fetchImpl ?? fetch)(url, { headers, redirect: "follow", signal: AbortSignal.timeout(15_000) });
      if (!res.ok) return null;
      const data = Buffer.from(await res.arrayBuffer());
      if (data.length > MAX_BYTES) return null;
      const type = imageType(data);
      return type ? { data, type } : null;
    } catch {
      return null;
    }
  }

  /** MusicBrainz finds the release, the Cover Art Archive has its front cover. One lookup at a time. */
  private online(track: Track): Promise<Image | null> {
    const run = this.onlineQueue.then(async () => {
      const gap = this.deps.onlineGapMs ?? 1100;
      try {
        const query = track.album
          ? `release:${q(track.album)} AND artist:${q(track.artist)}`
          : `recording:${q(track.title)} AND artist:${q(track.artist)}`;
        const kind = track.album ? "release" : "recording";
        const res = await (this.deps.fetchImpl ?? fetch)(
          `https://musicbrainz.org/ws/2/${kind}/?query=${encodeURIComponent(query)}&fmt=json&limit=5`,
          { headers: { "user-agent": USER_AGENT, accept: "application/json" }, signal: AbortSignal.timeout(15_000) },
        );
        if (!res.ok) return null;
        const body = (await res.json()) as {
          releases?: { id: string; score?: number }[];
          recordings?: { score?: number; releases?: { id: string }[] }[];
        };
        const ids = track.album
          ? (body.releases ?? []).filter((r) => (r.score ?? 100) >= 80).map((r) => r.id)
          : (body.recordings ?? []).filter((r) => (r.score ?? 100) >= 80).flatMap((r) => (r.releases ?? []).map((x) => x.id));
        for (const id of ids.slice(0, 3)) {
          const img = await this.fetchImage(`https://coverartarchive.org/release/${id}/front-500`, { "user-agent": USER_AGENT });
          if (img) return img;
        }
        return null;
      } catch (err) {
        this.deps.log?.(`Album art lookup failed: ${(err as Error).message}`);
        return null;
      } finally {
        await new Promise((r) => setTimeout(r, gap));
      }
    });
    this.onlineQueue = run.catch(() => undefined);
    return run;
  }
}

function rank(name: string): number {
  const base = name.toLowerCase().replace(/\.[a-z]+$/, "");
  const i = FOLDER_NAMES.indexOf(base);
  return i === -1 ? FOLDER_NAMES.length : i;
}
