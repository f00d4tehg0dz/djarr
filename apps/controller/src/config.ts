import { z } from "zod";

/**
 * Process-level configuration, read once from the environment.
 * Station behaviour (brain, voice, DJ style) lives in the settings table
 * and is edited at runtime; see settings.ts.
 */
const Env = z.object({
  PORT: z.coerce.number().int().default(8080),
  // "::" listens on IPv6 and IPv4. Docker networks with IPv6 (TrueNAS) resolve
  // service names to IPv6 first.
  HOST: z.string().default("::"),
  DATA_DIR: z.string().default("/data"),
  MUSIC_DIR: z.string().default("/music"),
  /** Shared with playout: rendered DJ voice clips are written here. */
  CLIPS_DIR: z.string().default("/data/clips"),
  /** Jingles (jingles/) and music beds (beds/), shared with playout and voice at the same path. */
  STATION_AUDIO_DIR: z.string().default("/station-audio"),
  PLAYOUT_URL: z.string().url().default("http://playout:8010"),
  VOICE_URL: z.string().url().default("http://voice:8020"),
  /** Shared secret between playout and controller for /internal routes. */
  INTERNAL_TOKEN: z.string().default(""),
  ADMIN_PASSWORD: z.string().min(1, "ADMIN_PASSWORD is required"),
  /** Public base URL, e.g. https://radio.example.com. Used for share links. */
  PUBLIC_URL: z.string().default("http://localhost:8080"),
  /**
   * Where the web player lives, when it's hosted apart from the server (e.g.
   * on Vercel). Share links and QR codes point here, and the server lets this
   * site call the API. Defaults to PUBLIC_URL.
   */
  PLAYER_URL: z.string().optional(),
  /**
   * Extra sites allowed to call the API from a browser, comma separated.
   * A * matches any run of characters, e.g. https://djarr-*.vercel.app for
   * preview deployments.
   */
  CORS_ORIGINS: z.string().default(""),
  STREAM_MOUNT: z.string().default("radio"),
  /** Icecast mount of the talk channel. */
  TALK_MOUNT: z.string().default("talk"),
  /** Icecast mount of the AI music channel. */
  AI_MOUNT: z.string().default("ai"),
  /** Icecast inside the compose network, for the system check's list of live streams. */
  ICECAST_URL: z.string().default("http://icecast:8000"),
  /** Where listeners fetch the stream from, relative to PUBLIC_URL or absolute. */
  STREAM_URL: z.string().optional(),
  LOG_LEVEL: z.string().default("info"),
  /** Built web app (apps/web/dist). Defaults to ./public next to the compiled controller. */
  WEB_DIR: z.string().optional(),
  /** Set to "false" to run the API without the DJ loop (tests, debugging). */
  DJ_ENABLED: z
    .string()
    .default("true")
    .transform((v) => v !== "false"),
});

export type Config = z.infer<typeof Env> & {
  /** PLAYER_URL, or PUBLIC_URL when the player is served by djarr itself. No trailing slash. */
  playerUrl: string;
  /** Browser origins (other than djarr's own) allowed to call the API. */
  corsOrigins: (string | RegExp)[];
  streamUrl: string;
  talkStreamUrl: string;
  aiStreamUrl: string;
  /** Stream URL of an extra music station (mount station-N). */
  stationStreamUrl: (slot: number) => string;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    throw new Error(`Invalid configuration:\n  ${problems.join("\n  ")}`);
  }
  const c = parsed.data;
  const streamUrl = c.STREAM_URL ?? `${c.PUBLIC_URL.replace(/\/$/, "")}/stream/${c.STREAM_MOUNT}`;
  // The talk stream sits next to the music stream: same host and path, different mount.
  const talkStreamUrl = streamUrl.replace(new RegExp(`/${c.STREAM_MOUNT}$`), `/${c.TALK_MOUNT}`);
  const aiStreamUrl = streamUrl.replace(new RegExp(`/${c.STREAM_MOUNT}$`), `/${c.AI_MOUNT}`);
  const stationStreamUrl = (slot: number) => streamUrl.replace(new RegExp(`/${c.STREAM_MOUNT}$`), `/station-${slot}`);
  const playerUrl = (c.PLAYER_URL || c.PUBLIC_URL).replace(/\/$/, "");
  const corsOrigins = corsList(c.PLAYER_URL ?? "", c.CORS_ORIGINS);
  return { ...c, playerUrl, corsOrigins, streamUrl, talkStreamUrl, aiStreamUrl, stationStreamUrl };
}

/** The origins from PLAYER_URL and CORS_ORIGINS; entries with a * become patterns. */
function corsList(playerUrl: string, extra: string): (string | RegExp)[] {
  const out: (string | RegExp)[] = [];
  for (const raw of [playerUrl, ...extra.split(",")]) {
    const entry = raw.trim().replace(/\/+$/, "");
    if (!entry) continue;
    if (entry.includes("*")) {
      const re = entry.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*");
      out.push(new RegExp(`^${re}$`, "i"));
      continue;
    }
    try {
      out.push(new URL(entry).origin);
    } catch {
      throw new Error(`Invalid configuration:\n  CORS_ORIGINS / PLAYER_URL: "${entry}" isn't a URL like https://radio.example.com`);
    }
  }
  return out;
}
