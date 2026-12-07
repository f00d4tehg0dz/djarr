import { getJson, trim, type FetchLike, type MusicSource, type RemoteTrack } from "./types.js";

interface JellyfinItem {
  Id: string;
  Name?: string;
  Album?: string;
  AlbumArtist?: string;
  Artists?: string[];
  Genres?: string[];
  ProductionYear?: number;
  RunTimeTicks?: number;
}

/** Jellyfin (and Emby, which shares the API). Authenticates with an API key. */
export class JellyfinSource implements MusicSource {
  readonly name = "jellyfin" as const;
  constructor(
    private cfg: { url: string; apiKey: string },
    private fetchImpl: FetchLike = fetch,
    private pageSize = 500,
  ) {}

  private headers() {
    return { authorization: `MediaBrowser Client="djarr", Device="djarr", DeviceId="djarr", Version="1", Token="${this.cfg.apiKey}"` };
  }

  async ping(): Promise<void> {
    await getJson(this.fetchImpl, `${trim(this.cfg.url)}/System/Info`, this.headers());
  }

  async *list(): AsyncGenerator<RemoteTrack> {
    for (let start = 0; ; start += this.pageSize) {
      const q = new URLSearchParams({
        IncludeItemTypes: "Audio",
        Recursive: "true",
        Fields: "Genres,ProductionYear",
        StartIndex: String(start),
        Limit: String(this.pageSize),
      });
      const body = await getJson<{ Items?: JellyfinItem[]; TotalRecordCount?: number }>(
        this.fetchImpl,
        `${trim(this.cfg.url)}/Items?${q}`,
        this.headers(),
      );
      const items = body.Items ?? [];
      for (const i of items) {
        yield {
          id: i.Id,
          title: i.Name ?? "",
          artist: i.Artists?.[0] ?? i.AlbumArtist ?? "",
          album: i.Album ?? "",
          genre: (i.Genres ?? []).join(", "),
          year: i.ProductionYear ?? null,
          duration: i.RunTimeTicks ? i.RunTimeTicks / 10_000_000 : null,
        };
      }
      if (items.length < this.pageSize) return;
    }
  }

  streamUrl(id: string): string {
    return `${trim(this.cfg.url)}/Audio/${encodeURIComponent(id)}/stream?static=true&api_key=${encodeURIComponent(this.cfg.apiKey)}`;
  }

  coverUrl(id: string): string {
    return `${trim(this.cfg.url)}/Items/${encodeURIComponent(id)}/Images/Primary?maxWidth=600&api_key=${encodeURIComponent(this.cfg.apiKey)}`;
  }
}
