import { z } from "zod";
import type { Db } from "./db.js";
import { CALL_IN_SHOW, ShowTemplate, TalkSlot } from "./talk/shows.js";

const VoiceEngine = z.enum(["piper", "kokoro", "chatterbox", "tone", "none"]);

/** A DJ character. The default DJ (settings.dj) is on air whenever no schedule slot matches. */
export const Persona = z.object({
  id: z.string().min(1).max(40).regex(/^[a-z0-9-]+$/),
  name: z.string().min(1),
  style: z.string().default("warm, upbeat, concise"),
  /** A line about them for listeners, e.g. "Spins deep cuts and bad puns after midnight". Empty = their style. */
  bio: z.string().max(160).default(""),
  /** Empty engine or voice means "same as the station voice". */
  voiceEngine: z.union([VoiceEngine, z.literal("")]).default(""),
  voice: z.string().default(""),
  /** Talk before every Nth track; 0 means "same as the default DJ". */
  talkEvery: z.number().int().min(0).max(20).default(0),
  /** Genres this DJ leans towards when picking music. Empty = anything. */
  genres: z.array(z.string()).default([]),
});
export type Persona = z.infer<typeof Persona>;

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const DEFAULT_AI_GENRES = ["pop", "hip-hop", "rock", "electronic", "r&b"];

export const AiMusicSettings = z.object({
  enabled: z.boolean().default(false),
  /** The music model service (ACE-Step 1.5 REST API). */
  engine: z
    .object({
      url: z.string().default("http://acestep:8001"),
      apiKey: z.string().default(""),
      /** DiT model name; empty = the server's default. */
      model: z.string().default(""),
      /** Let the engine's own planner shape each song (better music, slower). */
      thinking: z.boolean().default(true),
      /** Diffusion steps; the turbo model is tuned for 8. */
      steps: z.number().int().min(1).max(200).default(8),
      /**
       * What the engine saves. FLAC is lossless and needs nothing extra; MP3 is
       * smaller but newer ACE-Step builds need torchcodec for it.
       */
      format: z.enum(["flac", "mp3", "wav"]).default("flac"),
    })
    .prefault({}),
  /** Genre blocks, in on-air order. Defaults to the five most popular genres worldwide. */
  genres: z.array(z.string().min(1).max(40)).min(1).max(12).default(DEFAULT_AI_GENRES),
  songsPerGenre: z.number().int().min(1).max(60).default(12),
  songSeconds: z.number().int().min(30).max(360).default(180),
  /** Share of songs written without vocals, 0 to 1. */
  instrumentalShare: z.number().min(0).max(1).default(0.2),
  /** A short spoken line (station voice) when a genre block starts. */
  announceBlocks: z.boolean().default(true),
  /** Each genre plays for this long before the next block starts. */
  blockMinutes: z.number().int().min(15).max(24 * 60).default(60),
  /** A new playlist replaces the live one after this many days. */
  rotationDays: z.number().int().min(1).max(365).default(30),
  /** Start making the next playlist this many days before the rotation. */
  leadDays: z.number().int().min(0).max(60).default(7),
  /** Render only inside this nightly window (station time), so the GPU is free by day. Same start and end = any time. */
  renderWindow: z.object({ start: HHMM.default("01:00"), end: HHMM.default("06:00") }).prefault({}),
  /** Keep replaced playlists as an archive (playable by the admin), or delete them. */
  keepArchive: z.boolean().default(true),
  /** How many archived playlists to keep. */
  archiveLimit: z.number().int().min(1).max(24).default(3),
});
export type AiMusicSettings = z.infer<typeof AiMusicSettings>;

/**
 * An extra music station: its own stream, playing songs from the library
 * that match its filters. Up to six, each on a fixed slot (mount station-N)
 * so listeners' links keep working when stations are renamed.
 */
export const MusicStation = z.object({
  slot: z.number().int().min(1).max(6),
  name: z.string().trim().min(1).max(60),
  description: z.string().max(160).default(""),
  /** Matches a track when its genre contains any of these (case-insensitive). */
  genres: z.array(z.string().trim().min(1)).default([]),
  /** Matches a track when its artist contains any of these. */
  artists: z.array(z.string().trim().min(1)).default([]),
  /** Decades by first year, e.g. 1980 for the eighties. */
  decades: z.array(z.number().int().min(1900).max(2100)).default([]),
  /** Hits per 100 songs on this station; null = same as the main station. */
  hitsShare: z.number().int().min(0).max(100).nullable().default(null),
  enabled: z.boolean().default(true),
});
export type MusicStation = z.infer<typeof MusicStation>;

/** A weekly slot: a persona hosts a named show. A slot whose end is before its start runs past midnight. */
export const Slot = z.object({
  /** 0 = Sunday ... 6 = Saturday, in the station timezone. */
  days: z.array(z.number().int().min(0).max(6)).default([0, 1, 2, 3, 4, 5, 6]),
  start: HHMM,
  end: HHMM,
  personaId: z.string(),
  show: z.string().default(""),
});
export type Slot = z.infer<typeof Slot>;

/** Everything an operator can change at runtime from the admin console. */
export const Settings = z.object({
  station: z
    .object({
      name: z.string().min(1).default("djarr radio"),
      /** Optional. When empty, players show "Music picked by <DJ>" with the DJ's bio. */
      tagline: z
        .string()
        .default("")
        // The old default read like filler; stations that never changed it get the DJ line instead.
        .transform((t) => (t === "Music picked by a DJ who never sleeps" ? "" : t)),
      /** BCP-47 language the DJ speaks on air, e.g. "en", "es", "pt-br". */
      language: z.string().default("en"),
      timezone: z.string().default("UTC"),
      /** Optional location for weather; leave null to skip weather talk. */
      location: z
        .object({ label: z.string(), latitude: z.number(), longitude: z.number() })
        .nullable()
        .default(null),
    })
    .prefault({}),
  brain: z
    .object({
      provider: z.enum(["ollama", "openai", "anthropic", "gemini", "hosted", "none"]).default("ollama"),
      model: z.string().default("qwen3:4b"),
      baseUrl: z.string().default("http://ollama:11434"),
      apiKey: z.string().default(""),
      temperature: z.number().min(0).max(2).default(0.8),
      /** Daily token cap for paid providers. 0 = unlimited. When reached, the DJ uses templates until midnight UTC. */
      dailyTokenBudget: z.number().int().min(0).default(0),
    })
    .prefault({}),
  voice: z
    .object({
      engine: VoiceEngine.default("piper"),
      /** Empty means "use the language pack's default voice for this engine". */
      voice: z.string().default(""),
      speed: z.number().min(0.5).max(2).default(1),
      /** How much feeling Chatterbox puts in. Other engines ignore it. */
      delivery: z.enum(["calm", "natural", "lively"]).default("natural"),
    })
    .prefault({}),
  dj: z
    .object({
      name: z.string().default("Nova"),
      style: z.string().default("warm, upbeat, concise, a little witty"),
      /** A line about the DJ for listeners. Empty = their style. */
      bio: z.string().max(160).default(""),
      /** Talk before every Nth track. 1 = every track. */
      talkEvery: z.number().int().min(1).max(20).default(2),
      maxWords: z.number().int().min(10).max(150).default(45),
      /** Let the brain choose the next track. Off = weighted random rotation. */
      aiPicks: z.boolean().default(true),
    })
    .prefault({}),
  personas: z.array(Persona).default([]),
  schedule: z.array(Slot).default([]),
  news: z
    .object({
      /** Off by default: the operator chooses to carry news. */
      enabled: z.boolean().default(false),
      everyMinutes: z.number().int().min(15).max(24 * 60).default(60),
      maxHeadlines: z.number().int().min(1).max(6).default(3),
      /** RSS or Atom feed URLs. Empty = the station language's default feeds. */
      feeds: z.array(z.string().url()).default([]),
    })
    .prefault({}),
  /** Jingles and music beds from the station-audio folder. */
  imaging: z
    .object({
      jingles: z.boolean().default(true),
      /** Play a jingle between songs every N songs when the DJ is not talking. 0 = only at show changes. */
      jingleEvery: z.number().int().min(0).max(20).default(4),
      beds: z.boolean().default(true),
      /** Bed level under the voice, in dB. */
      bedLevelDb: z.number().min(-40).max(0).default(-18),
    })
    .prefault({}),
  /** The talk channel: a second stream of AI-produced shows. */
  talk: z
    .object({
      enabled: z.boolean().default(false),
      shows: z.array(ShowTemplate).default([CALL_IN_SHOW]),
      schedule: z.array(TalkSlot).default([{ days: [0, 1, 2, 3, 4, 5, 6], start: "22:00", showId: CALL_IN_SHOW.id }]),
      /**
       * Make new episodes for the schedule. Off = nothing new gets written or
       * recorded (voicing on CPU is heavy); scheduled slots air an episode of
       * that show you already have instead, and "Make one" still works.
       */
      makeEpisodes: z.boolean().default(true),
      /** Between shows, replay recent episodes. Off = music. */
      reruns: z.boolean().default(true),
      /** Start writing an episode this many hours before its slot. */
      produceAheadHours: z.number().int().min(1).max(72).default(12),
      /** Episodes to keep on disk (oldest are deleted). */
      keepEpisodes: z.number().int().min(1).max(200).default(20),
    })
    .prefault({}),
  /** The AI music channel: a third stream of songs written by the brain and rendered by a local music model. */
  aiMusic: AiMusicSettings.prefault({}),
  /** Extra music-only stations built from the library. */
  stations: z
    .array(MusicStation)
    .max(6)
    .default([])
    .refine((list) => new Set(list.map((x) => x.slot)).size === list.length, "Two stations share a slot"),
  /** Play mostly the songs people know. */
  hits: z
    .object({
      /** Out of every 100 songs, roughly how many are hits. 0 = the whole library, evenly. */
      share: z.number().int().min(0).max(100).default(75),
      /** Look up each artist's most-played songs on ListenBrainz (MusicBrainz for the artist id). */
      online: z.boolean().default(true),
      /** Optional ListenBrainz user token, in case their API asks for one. */
      listenbrainzToken: z.string().default(""),
    })
    .prefault({}),
  /** Album art for songs in the player. */
  art: z
    .object({
      /** Look up covers on MusicBrainz / Cover Art Archive when the file and media server have none. */
      online: z.boolean().default(true),
    })
    .prefault({}),
  /** Where music comes from. The local folder is always scanned when present. */
  sources: z
    .object({
      navidrome: z
        .object({ enabled: z.boolean().default(false), url: z.string().default(""), user: z.string().default(""), password: z.string().default("") })
        .prefault({}),
      jellyfin: z
        .object({ enabled: z.boolean().default(false), url: z.string().default(""), apiKey: z.string().default("") })
        .prefault({}),
      plex: z
        .object({ enabled: z.boolean().default(false), url: z.string().default(""), token: z.string().default("") })
        .prefault({}),
    })
    .prefault({}),
  access: z
    .object({
      /**
       * public: listed and open. unlisted: open to anyone with the link.
       * private: listeners need the password. accounts: listeners sign in
       * with an account made in the console.
       */
      visibility: z.enum(["public", "unlisted", "private", "accounts"]).default("unlisted"),
      listenerPassword: z.string().default(""),
      /**
       * Private and accounts stations: people who aren't signed in can still
       * hear the talk shows and AI music, which are all made by djarr. The
       * main station and the library stations stay locked. While this is on,
       * the talk channel's music comes from the AI music channel, not the library.
       */
      guests: z.boolean().default(false),
    })
    .prefault({}),
  /** False until the setup wizard has been completed once. */
  setupComplete: z.boolean().default(false),
  requests: z
    .object({
      enabled: z.boolean().default(true),
      perListenerPerHour: z.number().int().min(1).max(60).default(3),
    })
    .prefault({}),
});

export type Settings = z.infer<typeof Settings>;
export type SettingsPatch = {
  [K in keyof Settings]?: Settings[K] extends object ? DeepPartial<Settings[K]> : Settings[K];
};
type DeepPartial<T> = { [K in keyof T]?: T[K] extends object | null ? DeepPartial<T[K]> | T[K] : T[K] };

/** Secret fields, shown masked to the admin console and never to listeners. */
const SECRETS: [keyof Settings, string, string?][] = [
  ["brain", "apiKey"],
  ["sources", "navidrome", "password"],
  ["sources", "jellyfin", "apiKey"],
  ["sources", "plex", "token"],
  ["access", "listenerPassword"],
  ["aiMusic", "engine", "apiKey"],
  ["hits", "listenbrainzToken"],
];
export const MASK = "********";

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Merge a patch into settings. Masked secrets in the patch keep their stored value. */
export function mergeDeep(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === MASK) continue;
    if (isPlainObject(v) && isPlainObject(out[k])) out[k] = mergeDeep(out[k] as Record<string, unknown>, v);
    else out[k] = v;
  }
  return out;
}

const KEY = "station";

export class SettingsStore {
  private cache: Settings;

  constructor(private db: Db, seed: SettingsPatch = {}) {
    const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(KEY) as
      | { value: string }
      | undefined;
    const stored = row ? (JSON.parse(row.value) as SettingsPatch) : seed;
    this.cache = Settings.parse(stored);
    if (!row) this.save(this.cache);
  }

  get(): Settings {
    return structuredClone(this.cache);
  }

  update(patch: SettingsPatch): Settings {
    const merged = mergeDeep(this.cache as unknown as Record<string, unknown>, patch as Record<string, unknown>);
    this.cache = Settings.parse(merged);
    this.save(this.cache);
    return this.get();
  }

  /** Settings safe to show to listeners and in logs (no API keys). */
  redacted(): Settings {
    const s = this.get() as unknown as Record<string, Record<string, unknown>>;
    for (const [section, key, sub] of SECRETS) {
      const holder = (sub ? (s[section]![key] as Record<string, unknown>) : s[section]) as Record<string, unknown>;
      const field = sub ?? key;
      if (holder[field]) holder[field] = MASK;
    }
    return s as unknown as Settings;
  }

  private save(s: Settings): void {
    this.db
      .prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(KEY, JSON.stringify(s));
  }
}

/** Initial settings from environment variables, used only on first start. */
export function seedFromEnv(env: NodeJS.ProcessEnv): SettingsPatch {
  const seed: SettingsPatch = { station: {}, brain: {}, voice: {}, dj: {} };
  if (env.STATION_NAME) seed.station!.name = env.STATION_NAME;
  if (env.STATION_LANGUAGE) seed.station!.language = env.STATION_LANGUAGE;
  if (env.TZ) seed.station!.timezone = env.TZ;
  if (env.BRAIN_PROVIDER) seed.brain!.provider = env.BRAIN_PROVIDER as Settings["brain"]["provider"];
  if (env.BRAIN_MODEL) seed.brain!.model = env.BRAIN_MODEL;
  if (env.BRAIN_BASE_URL) seed.brain!.baseUrl = env.BRAIN_BASE_URL;
  if (env.BRAIN_API_KEY) seed.brain!.apiKey = env.BRAIN_API_KEY;
  if (env.VOICE_ENGINE) seed.voice!.engine = env.VOICE_ENGINE as Settings["voice"]["engine"];
  if (env.DJ_NAME) seed.dj!.name = env.DJ_NAME;
  if (env.NAVIDROME_URL) {
    seed.sources = { ...seed.sources, navidrome: { enabled: true, url: env.NAVIDROME_URL, user: env.NAVIDROME_USER ?? "", password: env.NAVIDROME_PASSWORD ?? "" } };
  }
  if (env.JELLYFIN_URL) {
    seed.sources = { ...seed.sources, jellyfin: { enabled: true, url: env.JELLYFIN_URL, apiKey: env.JELLYFIN_API_KEY ?? "" } };
  }
  if (env.PLEX_URL) {
    seed.sources = { ...seed.sources, plex: { enabled: true, url: env.PLEX_URL, token: env.PLEX_TOKEN ?? "" } };
  }
  // The channel itself is turned on in the console.
  if (env.AI_MUSIC_URL) seed.aiMusic = { engine: { url: env.AI_MUSIC_URL, apiKey: env.AI_MUSIC_API_KEY ?? "" } };
  return seed;
}
