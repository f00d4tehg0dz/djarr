import { readFile, writeFile } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { App } from "../app.js";
import { RateLimitedError } from "../dj/requests.js";
import { availableLanguages } from "../i18n.js";
import { listenerAllowed, listenerKey, passwordMatches } from "../access.js";
import { coverArt } from "../aimusic/cover.js";

const RequestBody = z.object({
  text: z.string().trim().min(2).max(300),
  name: z.string().trim().max(40).optional(),
});

/** Listener-facing API: what's on, history, requests, live events. */
export function publicRoutes(server: FastifyInstance, app: App): void {
  server.get("/api/health", async () => ({ ok: true }));

  const secret = app.config.ADMIN_PASSWORD;
  const OPEN = new Set(["/api/health", "/api/station", "/api/auth"]);

  // Private stations: everything listener-facing needs the listener key.
  server.addHook("onRequest", async (req, reply) => {
    const path = req.url.split("?")[0]!;
    if (!path.startsWith("/api/") || path.startsWith("/api/admin/") || OPEN.has(path)) return;
    if (!listenerAllowed(req, app.settings.get().access, secret)) {
      return reply.code(401).send({ error: "This station is private. Enter the station password." });
    }
  });

  server.post("/api/auth", async (req, reply) => {
    const access = app.settings.get().access;
    const password = String((req.body as { password?: string } | undefined)?.password ?? "");
    if (access.visibility !== "private") return { ok: true, key: null };
    if (!passwordMatches(password, access)) return reply.code(401).send({ error: "That password isn't right." });
    const key = listenerKey(access.listenerPassword, secret);
    reply.header("set-cookie", `djarr_key=${key}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax`);
    return { ok: true, key };
  });

  // M3U for VLC, Sonos, car receivers and other stream players.
  server.get("/listen.m3u", async (req, reply) => {
    const access = app.settings.get().access;
    if (!listenerAllowed(req, access, secret)) return reply.code(401).send("private station");
    const key = access.visibility === "private" && access.listenerPassword ? `?key=${listenerKey(access.listenerPassword, secret)}` : "";
    const s = app.settings.get();
    reply.header("content-type", "audio/x-mpegurl");
    return `#EXTM3U\n#EXTINF:-1,${s.station.name}\n${app.config.streamUrl}${key}\n`;
  });

  server.get("/api/station", async () => {
    const s = app.settings.get();
    const host = app.dj.onAir();
    return {
      name: s.station.name,
      tagline: s.station.tagline,
      language: s.station.language,
      dj: host.name,
      djBio: host.bio,
      show: host.show,
      streamUrl: app.config.streamUrl,
      shareUrl: app.config.playerUrl,
      requestsEnabled: s.requests.enabled,
      visibility: s.access.visibility,
      requiresPassword: s.access.visibility === "private" && s.access.listenerPassword !== "",
      setupComplete: s.setupComplete,
      plan: app.billing.plan().name,
      languages: availableLanguages(),
      talk: s.talk.enabled ? { enabled: true, name: `${s.station.name} Talk`, streamUrl: app.config.talkStreamUrl } : { enabled: false },
      ai: s.aiMusic.enabled ? { enabled: true, name: `${s.station.name} AI`, streamUrl: app.config.aiStreamUrl } : { enabled: false },
      stations: s.stations
        .filter((x) => x.enabled)
        .sort((a, b) => a.slot - b.slot)
        .map((x) => ({ slot: x.slot, name: x.name, description: x.description, streamUrl: app.config.stationStreamUrl(x.slot) })),
    };
  });

  // Extra music stations.
  server.get("/api/stations/now-playing", async () => ({
    items: [...app.onAir.currentStations.entries()].map(([slot, onAir]) => ({ slot, onAir })),
  }));
  server.get("/api/stations/:slot/history", async (req) => {
    const slot = Number((req.params as { slot: string }).slot);
    const limit = Math.min(Number((req.query as { limit?: string }).limit ?? 20) || 20, 100);
    return { items: Number.isInteger(slot) ? app.onAir.history(limit, `station-${slot}`) : [] };
  });

  /** Album art for a library song (embedded, folder, media server or Cover Art Archive). */
  server.get("/api/art/:trackId", async (req, reply) => {
    const id = Number((req.params as { trackId: string }).trackId);
    const img = Number.isInteger(id) ? await app.art.forTrack(id) : null;
    if (!img) return reply.code(404).header("cache-control", "public, max-age=3600").send({ error: "no art" });
    return reply.header("content-type", img.type).header("cache-control", "public, max-age=604800").send(img.data);
  });

  // The talk channel.
  server.get("/api/talk/now-playing", async () => ({ onAir: app.onAir.currentTalk, episode: app.talk.nowAiring() }));
  server.get("/api/talk/history", async (req) => {
    const limit = Math.min(Number((req.query as { limit?: string }).limit ?? 20) || 20, 100);
    return { items: app.onAir.history(limit, "talk") };
  });
  /** This week's talk shows, in station time. */
  server.get("/api/talk/schedule", async () => {
    const s = app.settings.get();
    return {
      timezone: s.station.timezone,
      upcoming: app.talk.schedule(24 * 7).map((o) => ({
        show: o.show.title,
        host: o.show.host.name,
        guest: o.show.guest?.name ?? null,
        premise: o.show.premise,
        start: o.start.toISOString(),
        end: o.end.toISOString(),
      })),
    };
  });

  // The AI music channel.
  server.get("/api/ai/now-playing", async () => {
    const on = app.onAir.currentAi;
    const song = on?.aiSongId ? app.aiSongs.song(on.aiSongId) : undefined;
    const playlist = song ? app.aiSongs.playlist(song.playlistId) : undefined;
    return {
      onAir: on,
      song: song
        ? {
            title: song.title,
            genre: song.genre,
            caption: song.caption,
            lyrics: song.instrumental ? "" : song.lyrics,
            instrumental: song.instrumental,
            cover: `/api/ai/songs/${song.id}/cover.png`,
          }
        : null,
      playlist: playlist?.label ?? null,
    };
  });
  /** Cover art for a generated song, drawn once and kept next to the song. */
  server.get("/api/ai/songs/:id/cover.png", async (req, reply) => {
    const song = app.aiSongs.song(Number((req.params as { id: string }).id));
    if (!song) return reply.code(404).send({ error: "not found" });
    const cached = song.file ? song.file.replace(/\.[a-z0-9]+$/i, ".png") : null;
    let png: Buffer | null = cached ? await readFile(cached).catch(() => null) : null;
    if (!png) {
      png = coverArt(song.title, song.genre);
      if (cached) await writeFile(cached, png).catch(() => undefined);
    }
    return reply.header("content-type", "image/png").header("cache-control", "public, max-age=86400").send(png);
  });
  server.get("/api/ai/history", async (req) => {
    const limit = Math.min(Number((req.query as { limit?: string }).limit ?? 20) || 20, 100);
    return { items: app.onAir.history(limit, "ai") };
  });
  /** Upcoming genre blocks and this month's playlist. */
  server.get("/api/ai/schedule", async () => {
    const s = app.settings.get();
    const p = app.aiMusic.onAirPlaylist();
    return {
      timezone: s.station.timezone,
      playlist: p
        ? {
            label: p.label,
            songs: app.aiSongs.songs(p.id, "ready").map((x) => ({ id: x.id, title: x.title, genre: x.genre, cover: `/api/ai/songs/${x.id}/cover.png` })),
          }
        : null,
      blocks: app.aiMusic.schedule(12).map((b) => ({ genre: b.genre, start: b.start.toISOString(), end: b.end.toISOString() })),
    };
  });

  /** The weekly schedule of shows, for the player's "Schedule" panel. */
  server.get("/api/schedule", async () => {
    const s = app.settings.get();
    const names = new Map(s.personas.map((p) => [p.id, p.name]));
    return {
      timezone: s.station.timezone,
      slots: s.schedule
        .filter((slot) => names.has(slot.personaId))
        .map((slot) => ({ days: slot.days, start: slot.start, end: slot.end, show: slot.show || null, host: names.get(slot.personaId)! })),
      defaultHost: s.dj.name,
    };
  });

  server.get("/api/now-playing", async () => ({ onAir: app.onAir.current }));

  server.get("/api/history", async (req) => {
    const limit = Math.min(Number((req.query as { limit?: string }).limit ?? 20) || 20, 100);
    return { items: app.onAir.history(limit) };
  });

  server.post("/api/requests", async (req, reply) => {
    const s = app.settings.get();
    if (!s.requests.enabled || !app.billing.can("requests")) {
      return reply.code(403).send({ error: "Requests are switched off on this station." });
    }
    const body = RequestBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "Tell the DJ what you'd like to hear (2 to 300 characters)." });
    try {
      const row = app.requests.submit(body.data.text, body.data.name ?? "", req.ip, s.requests.perListenerPerHour);
      return reply.code(202).send({ id: row.id, status: row.status });
    } catch (err) {
      if (err instanceof RateLimitedError) return reply.code(429).send({ error: err.message });
      throw err;
    }
  });

  server.get("/api/requests/:id", async (req, reply) => {
    const row = app.requests.get(Number((req.params as { id: string }).id));
    if (!row) return reply.code(404).send({ error: "not found" });
    return { id: row.id, status: row.status, note: row.note };
  });

  // Server-sent events: on-air changes and request updates.
  server.get("/api/events", (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      // Keep the CORS headers set earlier, for a player hosted on another site.
      ...(reply.getHeaders() as Record<string, string>),
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    const send = (type: string, data: unknown) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    send("on-air", app.onAir.current);
    const off = app.events.subscribe((e) => send(e.type, e.data));
    const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
    req.raw.on("close", () => {
      clearInterval(ping);
      off();
    });
  });
}
