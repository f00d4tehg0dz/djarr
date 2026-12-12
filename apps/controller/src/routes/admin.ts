import { presetsFor } from "../talk/templates.js";
import { runChecks } from "../checks.js";
import { vocalLanguage } from "../aimusic/engine.js";
import { timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { App } from "../app.js";
import { listenerKey } from "../access.js";
import { tokensUsedToday } from "../brain/budget.js";
import type { SettingsPatch } from "../settings.js";
import { fill, languagePack } from "../i18n.js";
import { chooseVoice } from "../voice.js";
import { backupTo, stageRestore } from "../backup.js";
import { SCHEMA_VERSION } from "../db.js";
import { stationPool } from "../stations/loop.js";
import { splitTag } from "../library/genres.js";
import { cleanUsername } from "../users.js";
import { z } from "zod";

const UserBody = z.object({
  username: z
    .string()
    .trim()
    .min(2, "Usernames need at least 2 characters.")
    .max(40, "Keep usernames under 40 characters.")
    .regex(/^[\w.@-]+$/, "Usernames can use letters, numbers, dots, dashes, underscores and @."),
  password: z.string().min(6, "Passwords need at least 6 characters.").max(200),
});

function authorized(req: FastifyRequest, password: string): boolean {
  const header = req.headers.authorization ?? "";
  let given = "";
  if (header.startsWith("Bearer ")) given = header.slice(7);
  else if (header.startsWith("Basic ")) {
    const decoded = Buffer.from(header.slice(6), "base64").toString();
    given = decoded.slice(decoded.indexOf(":") + 1);
  }
  const a = Buffer.from(given);
  const b = Buffer.from(password);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Operator API. The admin console is built on top of it. */
export function adminRoutes(server: FastifyInstance, app: App): void {
  server.register(async (admin) => {
    admin.addHook("onRequest", async (req, reply) => {
      if (!authorized(req, app.config.ADMIN_PASSWORD)) {
        reply.header("www-authenticate", 'Basic realm="djarr admin"');
        return reply.code(401).send({ error: "unauthorized" });
      }
    });

    admin.get("/api/admin/settings", async () => app.settings.redacted());

    /** How many library songs a music station's filters match, with a few examples. */
    admin.post("/api/admin/stations/preview", async (req) => {
      const b = (req.body ?? {}) as { genres?: string[]; artists?: string[]; decades?: number[] };
      const pool = stationPool(app.tracks.all(), { genres: b.genres ?? [], artists: b.artists ?? [], decades: b.decades ?? [] }, app.hits.genresOf());
      const sample = [...pool].sort(() => Math.random() - 0.5).slice(0, 5).map((t) => ({ title: t.title, artist: t.artist }));
      return { count: pool.length, sample };
    });

    /** Genres in the library with song counts, for the station editor's suggestions. */
    admin.get("/api/admin/library/genres", async () => {
      const counts = new Map<string, number>();
      const genresOf = app.hits.genresOf();
      for (const t of app.tracks.all()) {
        // The artist's MusicBrainz genres when we have them ("Pop/Rock" tags say little).
        const known = genresOf(t.artist)?.slice(0, 3);
        for (const k of known?.length ? known : splitTag(t.genre)) counts.set(k, (counts.get(k) ?? 0) + 1);
      }
      return { items: [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([genre, count]) => ({ genre, count })) };
    });

    // Backups: download a fresh one, list the automatic daily ones, restore one.
    admin.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: 1024 * 1024 * 1024 }, (_req, body, done) => done(null, body));

    admin.get("/api/admin/backup", async (_req, reply) => {
      const file = join(tmpdir(), `djarr-backup-${Date.now()}.db`);
      await backupTo(app.db, file);
      const stream = createReadStream(file);
      stream.on("close", () => void rm(file, { force: true }));
      return reply
        .header("content-type", "application/octet-stream")
        .header("content-disposition", `attachment; filename="djarr-${new Date().toISOString().slice(0, 10)}.db"`)
        .send(stream);
    });

    admin.get("/api/admin/backups", async () => ({ items: await app.backups.list() }));

    admin.get("/api/admin/backups/:name", async (req, reply) => {
      const name = (req.params as { name: string }).name;
      if (!(await app.backups.list()).some((b) => b.name === name)) return reply.code(404).send({ error: "not found" });
      return reply
        .header("content-type", "application/octet-stream")
        .header("content-disposition", `attachment; filename="${name}"`)
        .send(createReadStream(join(app.backups.dir, name)));
    });

    /** Upload a backup (raw file body). The controller restarts to swap it in. */
    admin.post("/api/admin/restore", async (req, reply) => {
      const body = req.body;
      if (!Buffer.isBuffer(body) || body.length < 100) return reply.code(400).send({ error: "Send the backup file as the request body." });
      try {
        const info = await stageRestore(app.config.DATA_DIR, body, SCHEMA_VERSION);
        setTimeout(() => app.restart(), 500).unref();
        return { ok: true, stationName: info.stationName, restarting: true };
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    });

    admin.put("/api/admin/settings", async (req, reply) => {
      const patch = (req.body ?? {}) as SettingsPatch;
      if (patch.brain?.provider === "hosted" && !app.billing.hostedBrainAvailable()) {
        return reply.code(400).send({ error: "The hosted brain is coming later. Pick a local or cloud provider for now." });
      }
      try {
        app.settings.update(patch);
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
      return app.settings.redacted();
    });

    admin.post("/api/admin/library/scan", async () => {
      const result = await app.library.rescan();
      void app.hits.refresh().catch(() => undefined);
      return { ...result, total: app.tracks.count(), bySource: app.tracks.countsBySource() };
    });

    // Hits: how far the lookups have got, and a peek at what counts as a hit.
    admin.get("/api/admin/hits", async () => {
      const top = app.db
        .prepare("SELECT title, artist, hit FROM tracks WHERE missing = 0 AND hit IS NOT NULL ORDER BY hit DESC, random() LIMIT 12")
        .all() as { title: string; artist: string; hit: number }[];
      return { ...app.hits.status(), sample: top };
    });
    admin.post("/api/admin/hits/refresh", async (req) => {
      const { force } = (req.body ?? {}) as { force?: boolean };
      void app.hits.refresh({ force: !!force }).catch(() => undefined);
      return { started: true };
    });

    admin.get("/api/admin/checks", async () => ({ items: await runChecks(app, app.fetchImpl) }));
    admin.get("/api/admin/library", async () => ({ total: app.tracks.count(), bySource: app.tracks.countsBySource() }));

    admin.post("/api/admin/sources/:name/test", async (req, reply) => {
      const name = (req.params as { name: string }).name;
      if (!["navidrome", "jellyfin", "plex"].includes(name)) return reply.code(404).send({ error: "unknown source" });
      try {
        await app.library.test(name as "navidrome" | "jellyfin" | "plex", (req.body ?? {}) as Record<string, unknown>);
        return { ok: true };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    });

    admin.get("/api/admin/usage", async () => {
      const s = app.settings.get();
      return { tokensToday: tokensUsedToday(app.db), dailyBudget: s.brain.dailyTokenBudget };
    });

    /** Links to hand out: the player page and a direct stream URL for apps and VLC. */
    admin.get("/api/admin/share", async () => {
      const s = app.settings.get();
      const base = app.config.PUBLIC_URL.replace(/\/$/, "");
      const key = s.access.visibility === "private" && s.access.listenerPassword
        ? listenerKey(s.access.listenerPassword, app.config.ADMIN_PASSWORD)
        : null;
      const q = key ? `?key=${key}` : "";
      return {
        visibility: s.access.visibility,
        playerUrl: `${app.config.playerUrl}/${q}`,
        streamUrl: `${app.config.streamUrl}${q}`,
        playlistUrl: `${base}/listen.m3u${q}`,
        appLink: `djarr://add?url=${encodeURIComponent(base)}${key ? `&key=${key}` : ""}`,
      };
    });

    // Listener accounts, for stations where people sign in.
    admin.get("/api/admin/users", async () => ({ items: app.users.list() }));
    admin.post("/api/admin/users", async (req, reply) => {
      const body = UserBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message ?? "Check the username and password." });
      if (cleanUsername(body.data.username) === "admin") return reply.code(400).send({ error: "\"admin\" is taken: it signs in with the admin password." });
      try {
        return reply.code(201).send(app.users.create(body.data.username, body.data.password));
      } catch (err) {
        if (/UNIQUE/.test((err as Error).message)) return reply.code(409).send({ error: "There's already an account with that username." });
        throw err;
      }
    });
    /** A new password; signs that person out everywhere. */
    admin.put("/api/admin/users/:id/password", async (req, reply) => {
      const password = UserBody.shape.password.safeParse((req.body as { password?: unknown } | undefined)?.password);
      if (!password.success) return reply.code(400).send({ error: password.error.issues[0]?.message ?? "Pick a longer password." });
      const ok = app.users.setPassword(Number((req.params as { id: string }).id), password.data);
      return ok ? { ok: true } : reply.code(404).send({ error: "not found" });
    });
    admin.delete("/api/admin/users/:id", async (req, reply) => {
      const ok = app.users.delete(Number((req.params as { id: string }).id));
      return ok ? { ok: true } : reply.code(404).send({ error: "not found" });
    });

    /** Who is presenting right now, by the schedule. */
    admin.get("/api/admin/on-air-host", async () => app.dj.onAir());

    /** Fetch headlines now, without airing them, so the operator can check the feeds. */
    admin.post("/api/admin/news/preview", async (req, reply) => {
      const s = app.settings.get();
      const body = (req.body ?? {}) as { feeds?: string[] };
      const feeds = body.feeds?.length ? body.feeds : s.news.feeds.length ? s.news.feeds : languagePack(s.station.language).news.map((f) => f.url);
      if (!feeds.length) return reply.code(400).send({ error: "No feeds configured for this language. Add one." });
      const headlines = await app.news.headlines(feeds, s.news.maxHeadlines);
      return { feeds, headlines };
    });

    /** Default news feeds for each language. */
    admin.get("/api/admin/news/defaults", async () => {
      const s = app.settings.get();
      return { language: s.station.language, feeds: languagePack(s.station.language).news };
    });

    /** Jingles and beds found in the station-audio folder. */
    admin.get("/api/admin/imaging", async () => {
      const inv = await app.imaging.inventory();
      const name = (p: string) => p.split("/").pop()!;
      return { dir: app.config.STATION_AUDIO_DIR, jingles: inv.jingles.map(name), beds: inv.beds.map(name) };
    });

    // Talk channel: episodes and production.
    admin.get("/api/admin/talk/templates", async () => {
      const s = app.settings.get();
      const clips = s.voice.engine === "chatterbox" ? await app.voice.libraryClips() : [];
      return { items: presetsFor(s.voice.engine, s.station.language, clips) };
    });
    admin.get("/api/admin/talk/episodes", async () => ({
      producing: app.producer.producing,
      airing: app.talk.nowAiring(),
      items: app.episodes.list(50).map((e) => ({
        id: e.id,
        showId: e.showId,
        title: e.title,
        status: e.status,
        progress: e.progress,
        error: e.error,
        slotKey: e.slotKey,
        createdAt: e.createdAt,
        readyAt: e.readyAt,
        airings: e.airings,
        talkMinutes: e.manifest ? Math.round(e.manifest.talkSeconds / 60) : null,
        songs: e.manifest ? e.manifest.items.filter((i) => i.kind === "music").length : null,
      })),
    }));

    admin.get("/api/admin/talk/episodes/:id", async (req, reply) => {
      const ep = app.episodes.get((req.params as { id: string }).id);
      if (!ep) return reply.code(404).send({ error: "not found" });
      const transcript = (ep.manifest?.items ?? []).flatMap((i) => (i.kind === "talk" ? [{ label: i.label, lines: i.lines }] : []));
      return { ...ep, manifest: undefined, transcript };
    });

    admin.post("/api/admin/talk/produce", async (req, reply) => {
      const { showId, air } = (req.body ?? {}) as { showId?: string; air?: boolean };
      const show = app.settings.get().talk.shows.find((x) => x.id === showId);
      if (!show) return reply.code(404).send({ error: "No show with that id. Save first if you just added it." });
      if (!app.dj.brain()) return reply.code(400).send({ error: "The talk channel needs a brain (a language model). Set one up under Brain." });
      const id = app.producer.enqueue(show);
      if (air) app.talk.airWhenReady(id);
      return reply.code(202).send({ id });
    });

    admin.post("/api/admin/talk/episodes/:id/air", async (req, reply) => {
      const ok = app.talk.airNow((req.params as { id: string }).id);
      return ok ? { ok: true } : reply.code(400).send({ error: "Only a ready episode can go on air." });
    });

    admin.delete("/api/admin/talk/episodes/:id", async (req, reply) => {
      const id = (req.params as { id: string }).id;
      const ep = app.episodes.get(id);
      if (!ep) return reply.code(404).send({ error: "not found" });
      if (ep.status === "writing" || ep.status === "rendering" || ep.status === "queued") {
        return reply.code(409).send({ error: "This episode is still being made." });
      }
      if (app.talk.nowAiring()?.episodeId === id) return reply.code(409).send({ error: "This episode is on air." });
      app.episodes.delete(id);
      await rm(join(app.config.DATA_DIR, "talk", id), { recursive: true, force: true });
      return { ok: true };
    });

    // AI music channel: playlists, rendering, rotation.
    admin.get("/api/admin/ai", async () => app.aiMusic.status());

    admin.get("/api/admin/ai/playlists/:id/songs", async (req, reply) => {
      const id = Number((req.params as { id: string }).id);
      if (!app.aiSongs.playlist(id)) return reply.code(404).send({ error: "not found" });
      return { items: app.aiSongs.songs(id).map(({ taskId: _t, file: _f, ...rest }) => rest) };
    });

    /** Start the next playlist now instead of waiting for the rotation. */
    admin.post("/api/admin/ai/playlists", async (_req, reply) => {
      if (!app.settings.get().aiMusic.enabled) return reply.code(400).send({ error: "Turn the AI music channel on first." });
      return reply.code(201).send(app.aiMusic.newPlaylist());
    });

    /** Put a playlist on air now (it needs at least one finished song). */
    admin.post("/api/admin/ai/playlists/:id/live", async (req, reply) => {
      const p = app.aiSongs.playlist(Number((req.params as { id: string }).id));
      if (!p) return reply.code(404).send({ error: "not found" });
      if (p.status === "live") return { ok: true };
      if (!app.aiSongs.songs(p.id, "ready").length) return reply.code(409).send({ error: "This playlist has no finished songs yet." });
      await app.aiMusic.swap(p);
      return { ok: true };
    });

    admin.delete("/api/admin/ai/playlists/:id", async (req, reply) => {
      const p = app.aiSongs.playlist(Number((req.params as { id: string }).id));
      if (!p) return reply.code(404).send({ error: "not found" });
      if (p.status === "live") return reply.code(409).send({ error: "This playlist is on air." });
      await app.aiMusic.deletePlaylist(p.id);
      return { ok: true };
    });

    /** Render now instead of waiting for the nightly window (until the playlist is done). */
    admin.post("/api/admin/ai/render-now", async (req) => {
      const { on } = (req.body ?? {}) as { on?: boolean };
      app.aiMusic.renderNow = on !== false;
      return { renderNow: app.aiMusic.renderNow };
    });

    admin.post("/api/admin/ai/playlists/:id/retry", async (req, reply) => {
      const id = Number((req.params as { id: string }).id);
      if (!app.aiSongs.playlist(id)) return reply.code(404).send({ error: "not found" });
      return { retried: app.aiSongs.retryFailed(id) };
    });

    admin.delete("/api/admin/ai/songs/:id", async (req, reply) => {
      const song = app.aiSongs.song(Number((req.params as { id: string }).id));
      if (!song) return reply.code(404).send({ error: "not found" });
      if (song.status === "rendering") return reply.code(409).send({ error: "This song is being rendered." });
      app.aiSongs.deleteSong(song.id);
      if (song.file) await rm(song.file, { force: true });
      return { ok: true };
    });

    admin.post("/api/admin/ai/engine/test", async () => ({ ok: await app.aiMusic.engine().health() }));
    // A short test song, start to finish, to see whether (and why not) the engine works.
    admin.post("/api/admin/ai/engine/trial", async (_req, reply) => {
      const lang = vocalLanguage(app.settings.get().station.language);
      return app.engineTrial.start(lang, app.settings.get().aiMusic.engine.format) ? { ok: true } : reply.code(409).send({ error: "A test song is already being made." });
    });
    admin.get("/api/admin/ai/engine/trial", async () => app.engineTrial.view());
    admin.get("/api/admin/ai/engine/trial.mp3", async (_req, reply) => {
      const c = app.engineTrial.current;
      if (c.state !== "done") return reply.code(404).send({ error: "No test song yet." });
      const type = { mp3: "audio/mpeg", flac: "audio/flac", wav: "audio/wav" }[app.engineTrial.format] ?? "application/octet-stream";
      return reply.type(type).header("cache-control", "no-store").send(Buffer.from(c.audio));
    });

    // The voice library: Kokoro's voices and your own clips (for Chatterbox), with previews.
    const voiceUrl = (path: string) => `${app.config.VOICE_URL.replace(/\/$/, "")}${path}`;
    const voiceError = async (res: Response) => {
      const body = (await res.json().catch(() => ({}))) as { detail?: string };
      return typeof body.detail === "string" ? body.detail : `The voice service answered ${res.status}.`;
    };

    admin.get("/api/admin/voices", async (_req, reply) => {
      try {
        const res = await app.fetchImpl(voiceUrl("/voices"), { signal: AbortSignal.timeout(10_000) });
        if (!res.ok) return reply.code(424).send({ error: await voiceError(res) });
        return await res.json();
      } catch (err) {
        return reply.code(424).send({ error: `Can't reach the voice service: ${(err as Error).message}` });
      }
    });

    admin.put<{ Params: { name: string }; Body: { audio?: string } }>("/api/admin/voices/clips/:name", { bodyLimit: 12 * 1024 * 1024 }, async (req, reply) => {
      const res = await app.fetchImpl(voiceUrl(`/voices/clips/${encodeURIComponent(req.params.name)}`), {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ audio: req.body?.audio ?? "" }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) return reply.code(res.status === 422 ? 400 : res.status).send({ error: await voiceError(res) });
      return await res.json();
    });

    // Custom voices: tagged voices that download into your own library.
    admin.get("/api/admin/voices/catalog", async (_req, reply) => {
      try {
        const res = await app.fetchImpl(voiceUrl("/voices/catalog"), { signal: AbortSignal.timeout(10_000) });
        if (!res.ok) return reply.code(424).send({ error: await voiceError(res) });
        return await res.json();
      } catch (err) {
        return reply.code(424).send({ error: `Can't reach the voice service: ${(err as Error).message}` });
      }
    });

    admin.post<{ Body: { ids?: string[]; community?: boolean; force?: boolean } }>("/api/admin/voices/catalog/import", async (req, reply) => {
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((x) => typeof x === "string").slice(0, 500) : [];
      try {
        const res = await app.fetchImpl(voiceUrl("/voices/catalog/import"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ids, community: req.body?.community === true, force: req.body?.force === true }),
          // Fifty-odd short downloads; give a slow connection room.
          signal: AbortSignal.timeout(300_000),
        });
        if (!res.ok) return reply.code(424).send({ error: await voiceError(res) });
        return await res.json();
      } catch (err) {
        return reply.code(424).send({ error: `Can't reach the voice service: ${(err as Error).message}` });
      }
    });

    admin.delete<{ Params: { name: string } }>("/api/admin/voices/clips/:name", async (req, reply) => {
      const res = await app.fetchImpl(voiceUrl(`/voices/clips/${encodeURIComponent(req.params.name)}`), { method: "DELETE", signal: AbortSignal.timeout(10_000) });
      if (!res.ok) return reply.code(res.status).send({ error: await voiceError(res) });
      return { ok: true };
    });

    admin.post<{ Body: { engine?: string; voice?: string; text?: string } }>("/api/admin/voices/preview", async (req, reply) => {
      const s = app.settings.get();
      const pack = languagePack(s.station.language);
      const engine = (req.body?.engine || s.voice.engine) as "piper" | "kokoro" | "chatterbox" | "tone" | "none";
      if (engine === "none") return reply.code(400).send({ error: "Pick a voice engine first." });
      const voice = req.body?.voice || chooseVoice({ ...s.voice, engine, voice: "" }, pack)?.voice;
      if (!voice) return reply.code(400).send({ error: "That engine has no voice for this language." });
      const text =
        req.body?.text?.trim().slice(0, 400) ||
        `${fill(pack.phrases.ident, { station: s.station.name })} ${fill(pack.phrases.intro, { title: "Golden Hour", artist: "The Night Owls" })}`;
      try {
        const audio = await app.voice.synthesize(text, { engine, voice, lang: pack.code }, s.voice.speed, { noFallback: engine === "chatterbox" });
        return reply.type("audio/wav").header("cache-control", "no-store").send(Buffer.from(audio));
      } catch (err) {
        return reply.code(424).send({ error: (err as Error).message });
      }
    });

    admin.get("/api/admin/requests", async () => ({ items: app.requests.recent(50) }));

    admin.post("/api/admin/brain/test", async (_req, reply) => {
      const brain = app.dj.brain();
      if (!brain) return reply.code(400).send({ ok: false, error: "No brain configured." });
      try {
        const started = Date.now();
        const text = await brain.complete([{ role: "user", content: "Say 'on air' and nothing else." }], { maxTokens: 20 });
        if (!text.trim()) return { ok: false, error: "The brain answered, but with no words. Try again or pick another model." };
        return { ok: true, reply: text.trim(), ms: Date.now() - started };
      } catch (err) {
        // 200 on purpose: Cloudflare and some proxies swap a 502 body for their
        // own HTML error page, and the console would only see "JSON.parse".
        return { ok: false, error: (err as Error).message };
      }
    });

    admin.get("/api/admin/billing", async () => ({
      plan: app.billing.plan(),
      hostedBrainAvailable: app.billing.hostedBrainAvailable(),
    }));
  });
}
