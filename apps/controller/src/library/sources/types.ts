/** A track as a media server describes it, before it is stored. */
export interface RemoteTrack {
  id: string;
  title: string;
  artist: string;
  album: string;
  genre: string;
  year: number | null;
  duration: number | null;
}

/** A media server djarr can pull music from and stream it out of. */
export interface MusicSource {
  readonly name: "navidrome" | "jellyfin" | "plex";
  /** Every track on the server. Called on rescans. */
  list(): AsyncGenerator<RemoteTrack>;
  /** A URL playout can fetch the audio from. Credentials stay in the URL, which never leaves the stack. */
  streamUrl(id: string): string;
  /** Where the server keeps this track's cover art, if it has an endpoint for it. */
  coverUrl?(id: string): string;
  /** A cheap request that fails when the server or credentials are wrong. */
  ping(): Promise<void>;
}

export type FetchLike = typeof fetch;

export async function getJson<T>(fetchImpl: FetchLike, url: string, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetchImpl(url, { headers: { accept: "application/json", ...headers }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return (await res.json()) as T;
}

export const trim = (u: string) => u.replace(/\/+$/, "");
