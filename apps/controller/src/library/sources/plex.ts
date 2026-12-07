import { getJson, trim, type FetchLike, type MusicSource, type RemoteTrack } from "./types.js";

interface PlexTrack {
  ratingKey: string;
  title?: string;
  grandparentTitle?: string;
  originalTitle?: string;
  parentTitle?: string;
  parentYear?: number;
  year?: number;
  duration?: number;
  Genre?: { tag: string }[];
  Media?: { Part?: { key: string }[] }[];
}
interface PlexContainer<T> {
  MediaContainer: { size?: number; totalSize?: number; Directory?: T[]; Metadata?: T[] };
}

/** Plex Media Server music libraries. Authenticates with an X-Plex-Token. */
export class PlexSource implements MusicSource {
  readonly name = "plex" as const;
  /** Plex streams by part key, not by track id; remembered from the last listing. */
  private parts = new Map<string, string>();

  constructor(
    private cfg: { url: string; token: string },
    private fetchImpl: FetchLike = fetch,
    private pageSize = 500,
  ) {}

  private headers() {
    return { "x-plex-token": this.cfg.token, "x-plex-client-identifier": "djarr", "x-plex-product": "djarr" };
  }

  async ping(): Promise<void> {
    await getJson(this.fetchImpl, `${trim(this.cfg.url)}/identity`, this.headers());
  }

  async *list(): AsyncGenerator<RemoteTrack> {
    const sections = await getJson<PlexContainer<{ key: string; type: string }>>(
      this.fetchImpl,
      `${trim(this.cfg.url)}/library/sections`,
      this.headers(),
    );
    for (const section of (sections.MediaContainer.Directory ?? []).filter((d) => d.type === "artist")) {
      for (let start = 0; ; start += this.pageSize) {
        const page = await getJson<PlexContainer<PlexTrack>>(
          this.fetchImpl,
          `${trim(this.cfg.url)}/library/sections/${section.key}/all?type=10&X-Plex-Container-Start=${start}&X-Plex-Container-Size=${this.pageSize}`,
          this.headers(),
        );
        const tracks = page.MediaContainer.Metadata ?? [];
        for (const t of tracks) {
          const part = t.Media?.[0]?.Part?.[0]?.key;
          if (!part) continue;
          this.parts.set(t.ratingKey, part);
          yield {
            id: t.ratingKey,
            title: t.title ?? "",
            artist: t.originalTitle ?? t.grandparentTitle ?? "",
            album: t.parentTitle ?? "",
            genre: (t.Genre ?? []).map((g) => g.tag).join(", "),
            year: t.parentYear ?? t.year ?? null,
            duration: t.duration ? t.duration / 1000 : null,
          };
        }
        if (tracks.length < this.pageSize) break;
      }
    }
  }

  /** The part key is stored alongside the id (id|partKey) so streaming works after a restart. */
  static encodeId(ratingKey: string, part: string): string {
    return `${ratingKey}|${part}`;
  }

  streamUrl(id: string): string {
    const [ratingKey, storedPart] = id.split("|");
    const part = storedPart ?? this.parts.get(ratingKey!) ?? `/library/metadata/${ratingKey}/file`;
    const sep = part.includes("?") ? "&" : "?";
    return `${trim(this.cfg.url)}${part}${sep}X-Plex-Token=${encodeURIComponent(this.cfg.token)}`;
  }

  partFor(ratingKey: string): string | undefined {
    return this.parts.get(ratingKey);
  }

  coverUrl(id: string): string {
    const [ratingKey] = id.split("|");
    return `${trim(this.cfg.url)}/library/metadata/${ratingKey}/thumb?X-Plex-Token=${encodeURIComponent(this.cfg.token)}`;
  }
}
