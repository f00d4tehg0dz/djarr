import { readdir } from "node:fs/promises";
import { extname, join } from "node:path";

const AUDIO = new Set([".mp3", ".wav", ".ogg", ".oga", ".opus", ".flac", ".m4a", ".aac"]);

/**
 * Station imaging from the station-audio folder:
 *   jingles/  short idents and sweepers, played between songs
 *   beds/     WAV music beds the voice sidecar mixes under DJ talk
 * The folder is shared with playout and voice at the same path.
 */
export class StationAudio {
  private cache: { at: number; jingles: string[]; beds: string[] } | null = null;
  private last = new Map<string, string>();

  constructor(
    private dir: string | null,
    private random: () => number = Math.random,
  ) {}

  private async list(sub: string, exts: Set<string>): Promise<string[]> {
    if (!this.dir) return [];
    try {
      const names = await readdir(join(this.dir, sub));
      return names
        .filter((n) => !n.startsWith(".") && exts.has(extname(n).toLowerCase()))
        .sort()
        .map((n) => join(this.dir!, sub, n));
    } catch {
      return [];
    }
  }

  async inventory(): Promise<{ jingles: string[]; beds: string[] }> {
    if (this.cache && Date.now() - this.cache.at < 60_000) return this.cache;
    const [jingles, beds] = await Promise.all([this.list("jingles", AUDIO), this.list("beds", new Set([".wav"]))]);
    this.cache = { at: Date.now(), jingles, beds };
    return this.cache;
  }

  /** A random file, never the same one twice in a row when there is a choice. */
  private pick(kind: string, files: string[]): string | null {
    if (!files.length) return null;
    const pool = files.length > 1 ? files.filter((f) => f !== this.last.get(kind)) : files;
    const chosen = pool[Math.floor(this.random() * pool.length)]!;
    this.last.set(kind, chosen);
    return chosen;
  }

  async jingle(): Promise<string | null> {
    return this.pick("jingle", (await this.inventory()).jingles);
  }

  async bed(): Promise<string | null> {
    return this.pick("bed", (await this.inventory()).beds);
  }
}
