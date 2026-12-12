import { readFile, writeFile } from "node:fs/promises";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { App } from "../app.js";
import { RateLimitedError } from "../dj/requests.js";
import { availableLanguages } from "../i18n.js";
import { adminToken, guestPath, keyFrom, listenerKey, locked, passwordMatches, safeEqual, tierOf, type Tier } from "../access.js";
import { coverArt } from "../aimusic/cover.js";

const RequestBody = z.object({
  text: z.string().trim().min(2).max(300),
  name: z.string().trim().max(40).optional(),
});

/** Listener-facing API: what's on, history, requests, live events. */
export function publicRoutes(server: FastifyInstance, app: App): void {
  server.get("/api/health", async () => ({ ok: true }));

  const secret = app.config.ADMIN_PASSWORD;
  const OPEN = new Set(["/api/health", "/api/station", "/api/auth", "/api/login", "/api/logout"]);
  const tier = (req: FastifyRequest): Tier => tierOf(req, app.gate());

  // Locked stations: listener-facing calls need a key or a sign-in; guests get the talk and AI channels.
  server.addHook("onRequest", async (req, reply) => {
    const path = req.url.split("?")[0]!;
    if (!path.startsWith("/api/") || path.startsWith("/api/admin/") || OPEN.has(path)) return;
    const t = tier(req);
    if (t === "full" || (t === "guest" && guestPath(path))) return;
    const access = app.settings.get().access;
    const what = access.visibility === "accounts" ? "Sign in" : "Enter the station password";
    return reply.code(401).send({ error: t === "guest" ? `${what} to listen to this.` : `This station is private. ${what}.` });
  });

  /** The cookie for same-site players; other sites and the apps keep the key themselves. */
  const keep = (reply: FastifyReply, key: string) =>
    reply.header("set-cookie", `djarr_key=${key}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax`);

  /** Station password (private stations). */
  server.post("/api/auth", async (req, reply) => {
    const access = app.settings.get().access;
    const password = String((req.body as { password?: string } | undefined)?.password ?? "");
    if (!locked(access)) return { ok: true, key: null };
    if (tooMany(req.ip)) return reply.code(429).send({ error: "Too many tries. Wait a few minutes and try again." });
    if (access.visibility === "private" && passwordMatches(password, access)) {
      const key = listenerKey(access.listenerPassword, secret);
      keep(reply, key);
      return { ok: true, key };
    }
    failed(req.ip);
    return reply.code(401).send({ error: "That password isn't right." });
  });

  /**
   * Sign in with an account (accounts stations). The operator can also sign in
   * as "admin" with the admin password, on any locked station.
   */
  server.post("/api/login", async (req, reply) => {
    const access = app.settings.get().access;
    const body = (req.body ?? {}) as { username?: string; password?: string };
    const username = String(body.username ?? "").trim();
    const password = String(body.password ?? "");
    if (!locked(access)) return { ok: true, key: null, username: null };
    if (tooMany(req.ip)) return reply.code(429).send({ error: "Too many tries. Wait a few minutes and try again." });
    if (username.toLowerCase() === "admin" && safeEqual(password, secret)) {
      const key = adminToken(secret);
      keep(reply, key);
      return { ok: true, key, username: "admin" };
    }
    const user = access.visibility === "accounts" && username && password ? app.users.verify(username, password) : null;
    if (!user) {
      failed(req.ip);
      return reply.code(401).send({ error: "That username and password don't match." });
    }
    const key = app.users.token(user.id);
    keep(reply, key);
    return { ok: true, key, username: user.username };
  });

  server.post("/api/logout", async (_req, reply) => {
    reply.header("set-cookie", "djarr_key=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax");
    return { ok: true };
  });

  // M3U for VLC, Sonos, car receivers and other stream players.
  server.get("/listen.m3u", async (req, reply) => {
    const access = app.settings.get().access;
    if (tier(req) !== "full") return reply.code(401).send("private station");
    const key = locked(access) ? keyFrom(req) : "";
    const s = app.settings.get();
    reply.header("content-type", "audio/x-mpegurl");
    return `#EXTM3U\n#EXTINF:-1,${s.station.name}\n${app.config.streamUrl}${key ? `?key=${encodeURIComponent(key)}` : ""}\n`;
  });

  server.get("/api/station", async (req) => {
    const s = app.settings.get();
    const you = tier(req);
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
      // Older apps only know about the station password.
      requiresPassword: locked(s.access),
      /** How listeners get in: the station password, an account, or nothing to do. */
      signIn: !locked(s.access) ? null : s.access.visibility === "accounts" ? "account" : "password",
      /** Guests can listen to the talk shows and AI music without signing in. */
      guests: locked(s.access) && s.access.guests,
      /** What this caller can hear: everything, the guest channels, or nothing yet. */
      you,
      setupComplete: s.setupComplete,
      plan: app.billing.plan().name,
      languages: availableLanguages(),
      talk: s.talk.enabled ? { enabled: true, name: `${s.station.name} Talk`, streamUrl: app.config.talkStreamUrl } : { enabled: false },
      ai: s.aiMusic.enabled ? { enabled: true, name: `${s.station.name} AI`, streamUrl: app.config.aiStreamUrl } : { enabled: false },
      stations: s.stations
        .filter((x) => x.enabled && you === "full")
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
    // On a locked station a shared cache (Cloudflare) mustn't hand the art to people who can't listen.
    const cache = locked(app.settings.get().access) ? "private" : "public";
    return reply.header("content-type", img.type).header("cache-control", `${cache}, max-age=604800`).send(img.data);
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
    // Guests only hear about the talk and AI channels.
    const guest = tier(req) !== "full";
    const allowed = (type: string) => !guest || type === "talk-on-air" || type === "ai-on-air";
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
    if (guest) res.write(": guest\n\n"); // nothing to send yet, but get the stream going
    else send("on-air", app.onAir.current);
    const off = app.events.subscribe((e) => {
      if (allowed(e.type)) send(e.type, e.data);
    });
    const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
    req.raw.on("close", () => {
      clearInterval(ping);
      off();
    });
  });
}

/** Sign-in attempts per address: ten wrong tries in ten minutes, then a short wait. */
const attempts = new Map<string, number[]>();
function recent(ip: string): number[] {
  const cutoff = Date.now() - 10 * 60_000;
  const list = (attempts.get(ip) ?? []).filter((t) => t > cutoff);
  if (list.length) attempts.set(ip, list);
  else attempts.delete(ip);
  return list;
}
function tooMany(ip: string): boolean {
  return recent(ip).length >= 10;
}
function failed(ip: string): void {
  attempts.set(ip, [...recent(ip), Date.now()]);
  if (attempts.size > 10_000) attempts.clear();
}
