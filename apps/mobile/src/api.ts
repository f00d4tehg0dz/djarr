import type { StationRef } from "./link";

export interface StationInfo {
  name: string;
  tagline: string;
  language: string;
  dj: string;
  /** A line about the DJ on air (newer stations). */
  djBio?: string;
  show: string | null;
  streamUrl: string;
  shareUrl: string;
  requestsEnabled: boolean;
  requiresPassword: boolean;
  /** How listeners get in on a locked station (older stations leave this out). */
  signIn?: "password" | "account" | null;
  /** Guests can hear the talk shows and AI music without signing in. */
  guests?: boolean;
  /** What this app can hear with its key: everything, the guest channels, or nothing yet. */
  you?: "full" | "guest" | "none";
  /** Older stations don't report a talk channel. */
  talk?: { enabled: false } | { enabled: true; name: string; streamUrl: string };
  /** The AI music channel (older stations leave this out). */
  ai?: { enabled: false } | { enabled: true; name: string; streamUrl: string };
}

export interface OnAir {
  kind: "track" | "voice" | "news" | "jingle" | "talk" | "safety";
  title: string;
  artist: string;
  script: string | null;
  startedAt: string;
  host: string | null;
  show: string | null;
}

export interface HistoryItem {
  kind: string;
  title: string;
  artist: string;
  script: string | null;
  started_at: string;
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** A small client for one station's public API. */
export function stationApi(ref: StationRef, fetchImpl: typeof fetch = fetch) {
  async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json", ...(init.headers as Record<string, string>) };
    if (init.body) headers["content-type"] = "application/json";
    if (ref.key) headers["x-djarr-key"] = ref.key;
    const res = await fetchImpl(`${ref.url}${path}`, { ...init, headers });
    const text = await res.text();
    let body: Record<string, unknown> = {};
    try {
      body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      throw new ApiError(res.status, "That doesn't look like a djarr station.");
    }
    if (!res.ok) throw new ApiError(res.status, String(body.error ?? `The station answered ${res.status}.`));
    return body as T;
  }
  return {
    /** An image on the station, with the listener key when the station is private. */
    image: (path: string) => ({ uri: `${ref.url}${path}`, headers: ref.key ? { "x-djarr-key": ref.key } : undefined }),
    station: () => call<StationInfo>("/api/station"),
    nowPlaying: () => call<{ onAir: OnAir | null }>("/api/now-playing"),
    aiNow: () =>
      call<{ onAir: OnAir | null; song: { title: string; genre: string; lyrics: string; instrumental: boolean; cover?: string } | null; playlist: string | null }>(
        "/api/ai/now-playing",
      ),
    talkNow: () => call<{ onAir: OnAir | null; episode: { title: string; show: string } | null }>("/api/talk/now-playing"),
    history: (limit = 10) => call<{ items: HistoryItem[] }>(`/api/history?limit=${limit}`),
    request: (text: string, name: string) =>
      call<{ id: number; status: string }>("/api/requests", { method: "POST", body: JSON.stringify({ text, name }) }),
    requestStatus: (id: number) => call<{ id: number; status: string; note: string | null }>(`/api/requests/${id}`),
    signIn: (username: string, password: string) =>
      call<{ ok: boolean; key: string | null }>("/api/login", { method: "POST", body: JSON.stringify({ username, password }) }),
    unlock: (password: string) => call<{ ok: boolean; key: string | null }>("/api/auth", { method: "POST", body: JSON.stringify({ password }) }),
  };
}
export type StationApi = ReturnType<typeof stationApi>;
