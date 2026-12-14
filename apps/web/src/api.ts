import { BACKEND, backendUrl, listenerKey, remoteBackend } from "./backend";

export interface Station {
  name: string;
  tagline: string;
  language: string;
  dj: string;
  /** A line about the DJ on air (their bio, or their style). */
  djBio?: string;
  show: string | null;
  streamUrl: string;
  shareUrl: string;
  requestsEnabled: boolean;
  visibility: Visibility;
  requiresPassword: boolean;
  /** How listeners get in on a locked station (older servers leave this out). */
  signIn?: "password" | "account" | null;
  /** Guests can hear the talk shows and AI music without signing in. */
  guests?: boolean;
  /** What this browser can hear: everything, the guest channels, or nothing yet. */
  you?: "full" | "guest" | "none";
  setupComplete: boolean;
  plan: string;
  languages: { code: string; name: string }[];
  talk: { enabled: false } | { enabled: true; name: string; streamUrl: string };
  ai: { enabled: false } | { enabled: true; name: string; streamUrl: string };
  /** Extra music stations built from the library. */
  stations?: { slot: number; name: string; description: string; streamUrl: string }[];
}

export type Visibility = "public" | "unlisted" | "private" | "accounts";

export interface ListenerAccount {
  id: number;
  username: string;
  createdAt: string;
  lastSeenAt: string | null;
}

export interface MusicStation {
  slot: number;
  name: string;
  description: string;
  genres: string[];
  artists: string[];
  decades: number[];
  /** Hits per 100 songs; null = same as the main station. */
  hitsShare: number | null;
  enabled: boolean;
}

export interface AiMusic {
  enabled: boolean;
  engine: { url: string; apiKey: string; model: string; thinking: boolean; steps: number; format: "flac" | "mp3" | "wav" };
  genres: string[];
  songsPerGenre: number;
  songSeconds: number;
  instrumentalShare: number;
  announceBlocks: boolean;
  blockMinutes: number;
  rotationDays: number;
  leadDays: number;
  renderWindow: { start: string; end: string };
  keepArchive: boolean;
  archiveLimit: number;
}

export type SongStatus = "brief" | "rendering" | "ready" | "failed";

export interface ShowPreset {
  blurb: string;
  mix: string;
  show: ShowTemplate;
  /** Recommended voices for the cast (Kokoro voice ids; Chatterbox copies them). */
  voices?: { host: string; guest?: string };
}

export interface HitsStatus {
  artists: number;
  checked: number;
  found: number;
  hits: number;
  running: boolean;
  lastError: string | null;
  sample: { title: string; artist: string; hit: number }[];
}

export interface SystemCheck {
  id: string;
  name: string;
  level: "ok" | "warn" | "bad" | "off";
  detail: string;
  fix?: string;
}

export interface EngineTrial {
  state: "idle" | "running" | "failed" | "done";
  step?: string;
  error?: string;
  seconds?: number;
  elapsed?: number;
}

export interface AiPlaylist {
  id: number;
  label: string;
  status: "building" | "live" | "archived";
  language: string;
  genres: string[];
  createdAt: string;
  liveAt: string | null;
  counts: Record<string, Record<SongStatus, number>>;
  complete: boolean;
}

export interface AiSong {
  id: number;
  genre: string;
  title: string;
  caption: string;
  lyrics: string;
  bpm: number | null;
  keyScale: string | null;
  instrumental: boolean;
  status: SongStatus;
  duration: number | null;
  error: string | null;
  attempts: number;
  plays: number;
}

export interface TalkCharacter {
  name: string;
  description: string;
  voiceEngine: string;
  voice: string;
}

export interface ShowTemplate {
  id: string;
  title: string;
  format: "call-in" | "conversation";
  premise: string;
  durationMinutes: number;
  segments: number;
  topics: string[];
  host: TalkCharacter;
  guest: TalkCharacter | null;
  musicBreaks: boolean;
  /** Songs per break; null fills the show's length with music. */
  songsPerBreak: number | null;
  /** Kinds of library voice the show wants (educational, documentary...), for Chatterbox casting. */
  voiceTags: string[];
  disclaimer: boolean;
}

export interface TalkSlot {
  days: number[];
  start: string;
  showId: string;
}

export interface EpisodeSummary {
  id: string;
  showId: string;
  title: string;
  status: "queued" | "writing" | "rendering" | "ready" | "failed";
  progress: string | null;
  error: string | null;
  slotKey: string | null;
  createdAt: string;
  airings: number;
  talkMinutes: number | null;
  songs: number | null;
}

export interface OnAir {
  kind: "track" | "voice" | "news" | "jingle" | "talk" | "safety";
  title: string;
  artist: string;
  script: string | null;
  startedAt: string;
  host: string | null;
  show: string | null;
  /** Library song id, for album art. */
  trackId?: number | null;
  album?: string | null;
  /** AI music channel: the generated song's id. */
  aiSongId?: number;
}

export interface Persona {
  id: string;
  name: string;
  style: string;
  bio: string;
  voiceEngine: string;
  voice: string;
  talkEvery: number;
  genres: string[];
}

export interface Slot {
  days: number[];
  start: string;
  end: string;
  personaId: string;
  show: string;
}

export interface Headline {
  title: string;
  source: string;
  published: string | null;
}

export interface HistoryItem {
  kind: string;
  title: string;
  artist: string;
  script: string | null;
  started_at: string;
  trackId?: number | null;
  album?: string | null;
}

export interface LibraryVoice {
  id: string;
  name: string;
  kind: "kokoro" | "clip" | "builtin";
  lang?: string;
  accent?: string;
  gender?: "female" | "male";
  seconds?: number;
  /** Imported clips: what the voice is for ("Science explainer"), and its tags. */
  role?: string;
  description?: string;
  age?: string;
  tags?: string[];
  origin?: "voicecreator" | "community";
}

export interface CatalogVoice {
  id: string;
  name: string;
  role: string;
  lang: string;
  gender: string;
  age: string;
  tags: string[];
  origin: "voicecreator" | "community";
  author: string;
  installed: boolean;
}

export interface CatalogImport {
  imported: number;
  already: number;
  failed: { id: string; error?: string }[];
}

export interface Settings {
  station: { name: string; tagline: string; language: string; timezone: string; location: { label: string; latitude: number; longitude: number } | null };
  brain: { provider: string; model: string; baseUrl: string; apiKey: string; temperature: number; dailyTokenBudget: number };
  voice: { engine: string; voice: string; speed: number; delivery: "calm" | "natural" | "lively" };
  dj: { name: string; style: string; bio: string; talkEvery: number; maxWords: number; aiPicks: boolean };
  sources: {
    navidrome: { enabled: boolean; url: string; user: string; password: string };
    jellyfin: { enabled: boolean; url: string; apiKey: string };
    plex: { enabled: boolean; url: string; token: string };
  };
  access: { visibility: Visibility; listenerPassword: string; guests: boolean };
  requests: { enabled: boolean; perListenerPerHour: number };
  personas: Persona[];
  schedule: Slot[];
  news: { enabled: boolean; everyMinutes: number; maxHeadlines: number; feeds: string[] };
  imaging: { jingles: boolean; jingleEvery: number; beds: boolean; bedLevelDb: number };
  talk: { enabled: boolean; shows: ShowTemplate[]; schedule: TalkSlot[]; makeEpisodes: boolean; reruns: boolean; produceAheadHours: number; keepEpisodes: number };
  aiMusic: AiMusic;
  stations: MusicStation[];
  art: { online: boolean };
  hits: { share: number; online: boolean; listenbrainzToken: string };
  setupComplete: boolean;
  [section: string]: unknown;
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/**
 * fetch() against the djarr server. A web app hosted on another site that
 * can't reach the server at all (wrong VITE_DJARR_URL, server down, or the
 * server not allowing this site) gets one plain message instead of "Failed to fetch".
 */
async function reach(path: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(backendUrl(path), init);
  } catch (e) {
    if (!remoteBackend) throw e;
    throw new HttpError(0, `Can't reach the djarr server at ${BACKEND}. Check it's up, and that its PLAYER_URL (or CORS_ORIGINS) includes ${location.origin}.`);
  }
}

async function call<T>(path: string, init: RequestInit = {}, adminPassword?: string): Promise<T> {
  const headers: Record<string, string> = { ...(init.headers as Record<string, string>) };
  if (init.body && !headers["content-type"]) headers["content-type"] = "application/json";
  if (adminPassword) headers.authorization = `Bearer ${adminPassword}`;
  // On another site the listener cookie doesn't come along, so send the key as a header.
  const key = remoteBackend ? listenerKey() : "";
  if (key) headers["x-djarr-key"] = key;
  const res = await reach(path, { ...init, headers, credentials: "same-origin" });
  const text = await res.text();
  let body: { error?: string } & Record<string, unknown> = {};
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      // Usually a proxy (Cloudflare, nginx) answering with its own HTML page.
      throw new HttpError(
        res.status,
        res.ok
          ? "The server sent back a web page instead of data. Is something in front of djarr rewriting /api?"
          : `The server answered ${res.status} with a web page instead of data. A proxy in front of djarr probably replaced the real error; check the controller log.`,
      );
    }
  }
  if (!res.ok) throw new HttpError(res.status, body.error ?? `Request failed (${res.status})`);
  return body as T;
}

export const api = {
  station: () => call<Station>("/api/station"),
  nowPlaying: () => call<{ onAir: OnAir | null }>("/api/now-playing"),
  history: (limit = 15) => call<{ items: HistoryItem[] }>(`/api/history?limit=${limit}`),
  request: (text: string, name: string) =>
    call<{ id: number; status: string }>("/api/requests", { method: "POST", body: JSON.stringify({ text, name }) }),
  requestStatus: (id: number) => call<{ id: number; status: string; note: string | null }>(`/api/requests/${id}`),
  schedule: () =>
    call<{ timezone: string; defaultHost: string; slots: { days: number[]; start: string; end: string; show: string | null; host: string }[] }>("/api/schedule"),
  talkNow: () => call<{ onAir: OnAir | null; episode: { title: string; show: string } | null }>("/api/talk/now-playing"),
  talkSchedule: () =>
    call<{ timezone: string; upcoming: { show: string; host: string; guest: string | null; premise: string; start: string; end: string }[] }>("/api/talk/schedule"),
  aiNow: () =>
    call<{
      onAir: OnAir | null;
      song: { title: string; genre: string; caption: string; lyrics: string; instrumental: boolean; cover?: string } | null;
      playlist: string | null;
    }>("/api/ai/now-playing"),
  aiSchedule: () =>
    call<{ timezone: string; playlist: { label: string; songs: { id: number; title: string; genre: string; cover: string }[] } | null; blocks: { genre: string; start: string; end: string }[] }>(
      "/api/ai/schedule",
    ),
  stationsNow: () => call<{ items: { slot: number; onAir: OnAir }[] }>("/api/stations/now-playing"),
  stationHistory: (slot: number, limit = 15) => call<{ items: HistoryItem[] }>(`/api/stations/${slot}/history?limit=${limit}`),
  /** The station password (private stations). */
  login: (password: string) => call<{ ok: boolean; key: string | null }>("/api/auth", { method: "POST", body: JSON.stringify({ password }) }),
  /** An account (accounts stations), or "admin" with the admin password. */
  signIn: (username: string, password: string) =>
    call<{ ok: boolean; key: string | null; username: string | null }>("/api/login", { method: "POST", body: JSON.stringify({ username, password }) }),
  /** Forget the sign-in cookie (same-site players); the page drops its own copy of the key. */
  logout: () => call<{ ok: boolean }>("/api/logout", { method: "POST" }),
};

export function adminApi(password: string) {
  const a = <T>(path: string, init: RequestInit = {}) => call<T>(path, init, password);
  return {
    settings: () => a<Settings>("/api/admin/settings"),
    save: (patch: Partial<Settings>) => a<Settings>("/api/admin/settings", { method: "PUT", body: JSON.stringify(patch) }),
    rescan: () => a<{ total: number; bySource: Record<string, number> }>("/api/admin/library/scan", { method: "POST" }),
    library: () => a<{ total: number; bySource: Record<string, number> }>("/api/admin/library"),
    testBrain: () => a<{ ok: boolean; reply?: string; ms?: number; error?: string }>("/api/admin/brain/test", { method: "POST" }),
    testSource: (name: string, cfg: object) =>
      a<{ ok: boolean; error?: string }>(`/api/admin/sources/${name}/test`, { method: "POST", body: JSON.stringify(cfg) }),
    stationPreview: (f: { genres: string[]; artists: string[]; decades: number[] }) =>
      a<{ count: number; sample: { title: string; artist: string }[] }>("/api/admin/stations/preview", { method: "POST", body: JSON.stringify(f) }),
    libraryGenres: () => a<{ items: { genre: string; count: number }[] }>("/api/admin/library/genres"),
    usage: () => a<{ tokensToday: number; dailyBudget: number }>("/api/admin/usage"),
    share: () => a<{ visibility: string; playerUrl: string; streamUrl: string; playlistUrl: string; appLink: string }>("/api/admin/share"),
    onAirHost: () => a<{ personaId: string; name: string; show: string | null }>("/api/admin/on-air-host"),
    newsDefaults: () => a<{ language: string; feeds: { name: string; url: string }[] }>("/api/admin/news/defaults"),
    newsPreview: (feeds: string[]) =>
      a<{ feeds: string[]; headlines: Headline[] }>("/api/admin/news/preview", { method: "POST", body: JSON.stringify({ feeds }) }),
    imaging: () => a<{ dir: string; jingles: string[]; beds: string[] }>("/api/admin/imaging"),
    talkEpisodes: () => a<{ producing: boolean; airing: { episodeId: string } | null; items: EpisodeSummary[] }>("/api/admin/talk/episodes"),
    talkEpisode: (id: string) => a<{ title: string; transcript: { label: string; lines: { role: string; name: string; text: string }[] }[] }>(`/api/admin/talk/episodes/${id}`),
    produce: (showId: string, air = false) => a<{ id: string }>("/api/admin/talk/produce", { method: "POST", body: JSON.stringify({ showId, air }) }),
    talkTemplates: () => a<{ items: ShowPreset[] }>("/api/admin/talk/templates"),
    airEpisode: (id: string) => a<{ ok: boolean }>(`/api/admin/talk/episodes/${id}/air`, { method: "POST" }),
    deleteEpisode: (id: string) => a<{ ok: boolean }>(`/api/admin/talk/episodes/${id}`, { method: "DELETE" }),
    ai: () =>
      a<{
        enabled: boolean;
        engine: { url: string; online: boolean };
        activity: string | null;
        renderNow: boolean;
        rendering: boolean;
        nextRotation: string | null;
        playlists: AiPlaylist[];
      }>("/api/admin/ai"),
    aiSongs: (id: number) => a<{ items: AiSong[] }>(`/api/admin/ai/playlists/${id}/songs`),
    aiNewPlaylist: () => a<AiPlaylist>("/api/admin/ai/playlists", { method: "POST" }),
    aiGoLive: (id: number) => a<{ ok: boolean }>(`/api/admin/ai/playlists/${id}/live`, { method: "POST" }),
    aiDeletePlaylist: (id: number) => a<{ ok: boolean }>(`/api/admin/ai/playlists/${id}`, { method: "DELETE" }),
    aiRetry: (id: number) => a<{ retried: number }>(`/api/admin/ai/playlists/${id}/retry`, { method: "POST" }),
    aiRenderNow: (on: boolean) => a<{ renderNow: boolean }>("/api/admin/ai/render-now", { method: "POST", body: JSON.stringify({ on }) }),
    aiDeleteSong: (id: number) => a<{ ok: boolean }>(`/api/admin/ai/songs/${id}`, { method: "DELETE" }),
    aiTestEngine: () => a<{ ok: boolean }>("/api/admin/ai/engine/test", { method: "POST" }),
    hits: () => a<HitsStatus>("/api/admin/hits"),
    hitsRefresh: (force: boolean) => a<{ started: boolean }>("/api/admin/hits/refresh", { method: "POST", body: JSON.stringify({ force }) }),
    checks: () => a<{ items: SystemCheck[] }>("/api/admin/checks"),
    voices: () => a<{ kokoro: LibraryVoice[]; clips: LibraryVoice[]; builtin?: LibraryVoice[] }>("/api/admin/voices"),
    saveClip: (name: string, audio: string) => a<{ id: string; seconds: number }>(`/api/admin/voices/clips/${encodeURIComponent(name)}`, { method: "PUT", body: JSON.stringify({ audio }) }),
    voiceCatalog: () => a<{ source: string; fetched: string; skipped: number; voices: CatalogVoice[] }>("/api/admin/voices/catalog"),
    importVoices: (body: { ids?: string[]; community?: boolean }) => a<CatalogImport>("/api/admin/voices/catalog/import", { method: "POST", body: JSON.stringify(body) }),
    deleteClip: (name: string) => a<{ ok: boolean }>(`/api/admin/voices/clips/${encodeURIComponent(name)}`, { method: "DELETE" }),
    /** A short sample in the given voice, as a URL the page can play. */
    previewVoice: async (engine: string, voice: string) => {
      const res = await reach("/api/admin/voices/preview", {
        method: "POST",
        headers: { authorization: `Bearer ${password}`, "content-type": "application/json" },
        body: JSON.stringify({ engine, voice }),
      });
      if (!res.ok) throw new HttpError(res.status, ((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Preview failed (${res.status})`);
      return URL.createObjectURL(await res.blob());
    },
    aiTrialStart: () => a<{ ok: boolean }>("/api/admin/ai/engine/trial", { method: "POST" }),
    aiTrial: () => a<EngineTrial>("/api/admin/ai/engine/trial"),
    /** The finished test song, as a URL the page can play. */
    aiTrialAudio: async () => {
      const res = await reach("/api/admin/ai/engine/trial.mp3", { headers: { authorization: `Bearer ${password}` } });
      if (!res.ok) throw new HttpError(res.status, "No test song yet.");
      return URL.createObjectURL(await res.blob());
    },
    backups: () => a<{ items: { name: string; bytes: number; createdAt: string }[] }>("/api/admin/backups"),
    /** Download a backup file (fresh when no name is given) and hand it to the browser. */
    downloadBackup: async (name?: string) => {
      const res = await reach(name ? `/api/admin/backups/${encodeURIComponent(name)}` : "/api/admin/backup", { headers: { authorization: `Bearer ${password}` } });
      if (!res.ok) throw new HttpError(res.status, `Backup failed (${res.status})`);
      const blob = await res.blob();
      const file = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? name ?? "djarr.db";
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = file;
      link.click();
      URL.revokeObjectURL(link.href);
      return file;
    },
    restore: (file: Blob) =>
      call<{ ok: boolean; stationName: string | null; restarting: boolean }>(
        "/api/admin/restore",
        { method: "POST", body: file, headers: { "content-type": "application/octet-stream" } },
        password,
      ),
    users: () => a<{ items: ListenerAccount[] }>("/api/admin/users"),
    addUser: (username: string, password: string) => a<ListenerAccount>("/api/admin/users", { method: "POST", body: JSON.stringify({ username, password }) }),
    setUserPassword: (id: number, password: string) => a<{ ok: boolean }>(`/api/admin/users/${id}/password`, { method: "PUT", body: JSON.stringify({ password }) }),
    deleteUser: (id: number) => a<{ ok: boolean }>(`/api/admin/users/${id}`, { method: "DELETE" }),
    requests: () => a<{ items: { id: number; text: string; requester: string; status: string; note: string | null; created_at: string }[] }>("/api/admin/requests"),
  };
}
export type AdminApi = ReturnType<typeof adminApi>;
