import type { Db } from "../db.js";
import type { SettingsStore } from "../settings.js";
import { scanLibrary, type ScanResult } from "./scan.js";
import { coverUrlFor, enabledSources, playablePath, syncSource, type SyncResult } from "./sources/index.js";

export interface RescanResult {
  local: ScanResult;
  sources: SyncResult[];
}

/** The music library: a local folder plus any media servers that are switched on. */
export class Library {
  private running: Promise<RescanResult> | null = null;

  constructor(
    private db: Db,
    private settings: SettingsStore,
    private musicDir: string,
    private fetchImpl: typeof fetch = fetch,
    private log?: (msg: string) => void,
  ) {}

  /** Rescan everything; concurrent callers share one run. */
  rescan(): Promise<RescanResult> {
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(): Promise<RescanResult> {
    const local = await scanLibrary(this.db, this.musicDir, this.log);
    const sources: SyncResult[] = [];
    for (const source of enabledSources(this.settings.get().sources, this.fetchImpl)) {
      const r = await syncSource(this.db, source);
      if (r.error) this.log?.(`${source.name}: ${r.error}`);
      sources.push(r);
    }
    return { local, sources };
  }

  /** Check a media server's address and credentials without saving anything. */
  async test(name: "navidrome" | "jellyfin" | "plex", cfg: Record<string, unknown>): Promise<void> {
    const s = this.settings.get().sources;
    const merged = { ...s, [name]: { ...s[name], ...cfg, enabled: true } };
    const source = enabledSources(merged, this.fetchImpl).find((x) => x.name === name);
    if (!source) throw new Error("Fill in the server address first.");
    await source.ping();
  }

  playable(path: string): string {
    return playablePath(path, enabledSources(this.settings.get().sources, this.fetchImpl));
  }

  /** The media server's cover art URL for a track, if it has one. */
  coverUrl(path: string): string | null {
    return coverUrlFor(path, enabledSources(this.settings.get().sources, this.fetchImpl));
  }

  /** Absolute path of a local track (paths are stored relative to the music folder or absolute). */
  localFile(path: string): string | null {
    if (/^(navidrome|jellyfin|plex):/.test(path)) return null;
    return path.startsWith("/") ? path : `${this.musicDir.replace(/\/$/, "")}/${path}`;
  }
}
