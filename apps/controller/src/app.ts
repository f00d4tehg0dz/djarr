import { HitsService } from "./library/hits.js";
import { EngineTrial } from "./aimusic/trial.js";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify, { type FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";
import { selfHostedBilling, type Billing } from "./billing.js";
import type { Config } from "./config.js";
import { openDb, type Db } from "./db.js";
import { applyPendingRestore, AutoBackup } from "./backup.js";
import { WeatherService } from "./dj/context.js";
import { DjLoop } from "./dj/loop.js";
import { NewsService } from "./dj/news.js";
import { StationAudio } from "./imaging.js";
import { TalkChannel } from "./talk/channel.js";
import { AiMusicChannel } from "./aimusic/channel.js";
import { AiMusicRepo } from "./aimusic/repo.js";
import type { MusicEngine } from "./aimusic/engine.js";
import type { AiMusicSettings } from "./settings.js";
import { EpisodeRepo } from "./talk/episodes.js";
import { EpisodeProducer } from "./talk/producer.js";
import { RequestService } from "./dj/requests.js";
import { EventHub } from "./events.js";
import { TrackRepo } from "./library/tracks.js";
import { Library } from "./library/index.js";
import { Playout } from "./playout.js";
import { cors } from "./cors.js";
import { adminRoutes } from "./routes/admin.js";
import { internalRoutes } from "./routes/internal.js";
import { publicRoutes } from "./routes/public.js";
import { SettingsStore, type SettingsPatch } from "./settings.js";
import { OnAirLog } from "./station.js";
import { AlbumArt } from "./library/art.js";
import { StationsLoop } from "./stations/loop.js";
import { VoiceClient } from "./voice.js";
import { UserRepo } from "./users.js";
import type { Gate } from "./access.js";

export interface App {
  config: Config;
  fetchImpl: typeof fetch;
  db: Db;
  settings: SettingsStore;
  tracks: TrackRepo;
  library: Library;
  requests: RequestService;
  events: EventHub;
  dj: DjLoop;
  onAir: OnAirLog;
  voice: VoiceClient;
  news: NewsService;
  imaging: StationAudio;
  talk: TalkChannel;
  episodes: EpisodeRepo;
  producer: EpisodeProducer;
  aiMusic: AiMusicChannel;
  engineTrial: EngineTrial;
  aiSongs: AiMusicRepo;
  stations: StationsLoop;
  art: AlbumArt;
  hits: HitsService;
  /** Listener accounts. */
  users: UserRepo;
  /** Everything the access checks need (see access.ts). */
  gate: () => Gate;
  billing: Billing;
  backups: AutoBackup;
  /** Restart the controller (after a restore). Docker brings it back up. */
  restart: () => void;
}

export interface BuildOptions {
  dbFile?: string;
  seed?: SettingsPatch;
  fetchImpl?: typeof fetch;
  /** How to restart after a restore; defaults to exiting so Docker restarts the container. */
  restart?: () => void;
  /** Replace the music engine (tests). */
  musicEngine?: (s: AiMusicSettings) => MusicEngine;
}

const here = dirname(fileURLToPath(import.meta.url));

export async function buildApp(config: Config, opts: BuildOptions = {}): Promise<{ app: App; server: FastifyInstance }> {
  const server = Fastify({ logger: { level: config.LOG_LEVEL }, trustProxy: true });
  const dbFile = opts.dbFile ?? join(config.DATA_DIR, "djarr.db");
  if (dbFile !== ":memory:" && (await applyPendingRestore(dbFile))) server.log.info("Restored the database from an uploaded backup.");
  const db = openDb(dbFile);
  const settings = new SettingsStore(db, opts.seed);
  const tracks = new TrackRepo(db);
  const events = new EventHub();
  const fetchImpl = opts.fetchImpl ?? fetch;
  const playout = new Playout(config.PLAYOUT_URL, fetchImpl);
  const voice = new VoiceClient(config.VOICE_URL, config.CLIPS_DIR, fetchImpl, () => settings.get().voice.delivery);
  const weather = new WeatherService(fetchImpl);
  const news = new NewsService(fetchImpl);
  const imaging = new StationAudio(config.STATION_AUDIO_DIR);
  const library = new Library(db, settings, config.MUSIC_DIR, fetchImpl, (m) => server.log.warn(m));

  // DjLoop and RequestService need each other's brain; resolve lazily.
  let dj: DjLoop | null = null;
  const requests = new RequestService(db, tracks, events, () => dj?.brain() ?? null);
  dj = new DjLoop({ db, settings, tracks, library, requests, playout, voice, weather, news, imaging, log: server.log, fetchImpl });
  const onAir = new OnAirLog(db, tracks, dj, requests, events);

  // The talk channel: its own playout queue (harbor /talk/queue) and mount.
  const talkDir = join(config.DATA_DIR, "talk");
  const episodes = new EpisodeRepo(db);
  const producer = new EpisodeProducer({
    repo: episodes,
    settings,
    brain: () => dj?.brain() ?? null,
    voice,
    dir: talkDir,
    log: server.log,
    avgSongSeconds: () => {
      const row = db.prepare("SELECT avg(duration) AS d FROM tracks WHERE missing = 0 AND duration > 0").get() as { d: number | null };
      return row.d && row.d > 30 ? row.d : 210;
    },
  });
  const talk = new TalkChannel({
    db,
    settings,
    repo: episodes,
    producer,
    playout: new Playout(`${config.PLAYOUT_URL.replace(/\/$/, "")}/talk`, fetchImpl),
    tracks,
    library,
    // With guest listening on, music on the talk channel comes from the AI music channel.
    aiSong: () => aiMusic.pick("")?.song ?? null,
    dir: talkDir,
    log: server.log,
  });
  onAir.talk = talk;

  // The AI music channel: generated songs on a third queue (harbor /ai/queue) and mount.
  const aiSongs = new AiMusicRepo(db);
  const aiMusic = new AiMusicChannel({
    settings,
    repo: aiSongs,
    playout: new Playout(`${config.PLAYOUT_URL.replace(/\/$/, "")}/ai`, fetchImpl),
    brain: () => dj?.brain() ?? null,
    dir: join(config.DATA_DIR, "aimusic"),
    log: server.log,
    voice,
    engine: opts.musicEngine,
    fetchImpl,
  });
  onAir.ai = { channel: aiMusic, repo: aiSongs };
  const engineTrial = new EngineTrial(() => aiMusic.engine());

  // Extra music stations: library songs by genre, artist or decade, one mount each.
  const hits = new HitsService({ db, settings, fetchImpl, log: (m) => server.log.info(m) });
  const stations = new StationsLoop({ db, settings, tracks, library, playoutUrl: config.PLAYOUT_URL, log: server.log, fetchImpl, artistGenres: () => hits.genresOf() });
  const art = new AlbumArt({ tracks, library, settings, dir: join(config.DATA_DIR, "art"), fetchImpl, log: (m) => server.log.warn(m) });

  const users = new UserRepo(db, config.ADMIN_PASSWORD);
  const app: App = {
    config, fetchImpl, db, settings, tracks, library, requests, events, dj, onAir, voice, news, imaging, talk, episodes, producer, aiMusic, engineTrial, aiSongs, stations, art, hits, users,
    gate: () => ({ access: settings.get().access, secret: config.ADMIN_PASSWORD, users }),
    billing: selfHostedBilling,
    backups: new AutoBackup(db, join(config.DATA_DIR, "backups"), server.log),
    restart:
      opts.restart ??
      (() => {
        server.log.info("Restarting to finish the restore.");
        void server.close().then(() => process.exit(0));
      }),
  };

  cors(server, config.corsOrigins);
  publicRoutes(server, app);
  adminRoutes(server, app);
  internalRoutes(server, app);
  // The web app (player + admin console). Unknown paths fall back to it so /admin works on reload.
  const webDir = config.WEB_DIR ?? join(here, "..", "public");
  if (existsSync(join(webDir, "index.html"))) {
    await server.register(fastifyStatic, { root: webDir, index: ["index.html"] });
    server.setNotFoundHandler((req, reply) => {
      if (req.method === "GET" && !req.url.startsWith("/api/") && !req.url.startsWith("/internal/")) {
        return reply.sendFile("index.html");
      }
      return reply.code(404).send({ error: "not found" });
    });
  } else {
    server.log.warn(`No web app found in ${webDir}; only the API is served.`);
  }

  server.addHook("onClose", async () => {
    dj?.stop();
    talk.stop();
    aiMusic.stop();
    hits.stop();
    stations.stop();
    app.backups.stop();
    db.close();
  });
  return { app, server };
}
