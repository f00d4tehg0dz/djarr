import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";

/**
 * Drives the whole controller with a fake playout, voice and brain:
 * schedule a block, report it on air, take a request.
 */
function fakes(brainReply: (body: any) => string) {
  const pushed: string[] = [];
  let queue = 0;
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.endsWith("/queue") && (!init || init.method !== "POST")) return Response.json({ length: queue });
    if (u.endsWith("/queue")) {
      pushed.push(String(init!.body));
      return Response.json({ queued: true });
    }
    if (u.endsWith("/synthesize")) return new Response(new Uint8Array([82, 73, 70, 70]), { status: 200 });
    if (u.endsWith("/api/chat")) {
      const body = JSON.parse(String(init!.body));
      return Response.json({ message: { content: brainReply(body) } });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { pushed, fetchImpl, setQueue: (n: number) => (queue = n) };
}

const apps: { close: () => Promise<unknown> }[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

async function station(brainReply: (body: any) => string) {
  const dir = mkdtempSync(join(tmpdir(), "djarr-"));
  const config = loadConfig({
    ADMIN_PASSWORD: "pw",
    DATA_DIR: dir,
    CLIPS_DIR: join(dir, "clips"),
    MUSIC_DIR: join(dir, "music"),
    LOG_LEVEL: "silent",
    DJ_ENABLED: "false",
  });
  const f = fakes(brainReply);
  const { app, server } = await buildApp(config, { dbFile: ":memory:", fetchImpl: f.fetchImpl, seed: { station: { name: "Test FM" } } });
  apps.push(server);
  const insert = app.db.prepare("INSERT INTO tracks (path, title, artist, genre, year, mtime) VALUES (?, ?, ?, ?, ?, 0)");
  insert.run("/music/a.mp3", "Blue Monday", "New Order", "synth-pop", 1983);
  insert.run("/music/b.mp3", "Teardrop", "Massive Attack", "trip hop", 1998);
  insert.run("/music/c.mp3", "Windowlicker", "Aphex Twin", "electronic", 1999);
  return { app, server, ...f };
}

describe("station", () => {
  it("schedules a talk break and a song, then logs them on air", async () => {
    const s = await station((body) => {
      const system = body.messages[0].content as string;
      if (system.includes("music director")) return '{"pick": 1, "reason": "opener"}';
      return '{"script": "Good morning, this is Test FM. Here comes a classic."}';
    });
    await s.app.dj.prepareBlock();
    expect(s.pushed).toHaveLength(2);
    expect(s.pushed[0]).toMatch(/^annotate:djarr_kind="voice",djarr_id="[^"]+",title="Test FM",artist="Nova",liq_disable_autocue="true",liq_cross_duration="0.1":.*\.wav$/);
    expect(s.pushed[1]).toMatch(/^annotate:djarr_kind="track",djarr_id="[^"]+":\/music\/[abc]\.mp3$/);

    const voiceId = s.pushed[0]!.match(/djarr_id="([^"]+)"/)![1]!;
    const trackId = s.pushed[1]!.match(/djarr_id="([^"]+)"/)![1]!;
    await s.server.inject({ method: "POST", url: "/internal/on-air", payload: { djarr_kind: "voice", djarr_id: voiceId } });
    let now = (await s.server.inject("/api/now-playing")).json();
    expect(now.onAir).toMatchObject({ kind: "voice", script: "Good morning, this is Test FM. Here comes a classic." });

    await s.server.inject({ method: "POST", url: "/internal/on-air", payload: { djarr_kind: "track", djarr_id: trackId } });
    now = (await s.server.inject("/api/now-playing")).json();
    expect(now.onAir.kind).toBe("track");
    const history = (await s.server.inject("/api/history")).json();
    expect(history.items).toHaveLength(2);
  });

  it("keeps the music going when the brain is down", async () => {
    const s = await station(() => "this is not json");
    await s.app.dj.prepareBlock();
    expect(s.pushed).toHaveLength(2); // template talk + song
  });

  it("does not schedule while playout still has something waiting", async () => {
    const s = await station(() => '{"pick": 1}');
    s.setQueue(1);
    await s.app.dj.tick();
    expect(s.pushed).toHaveLength(0);
  });

  it("turns a plain-language request into the next song", async () => {
    const s = await station((body) => {
      const system = body.messages[0].content as string;
      if (system.includes("search query")) return '{"artist": "Massive Attack", "title": null, "keywords": []}';
      return '{"script": "This one is for Sam."}';
    });
    const res = await s.server.inject({ method: "POST", url: "/api/requests", payload: { text: "something by massive attack please", name: "Sam" } });
    expect(res.statusCode).toBe(202);
    const id = res.json().id;
    await new Promise((r) => setTimeout(r, 50));
    expect((await s.server.inject(`/api/requests/${id}`)).json()).toMatchObject({ status: "matched", note: "Coming up: Teardrop by Massive Attack" });

    await s.app.dj.prepareBlock();
    expect(s.pushed[1]).toContain("/music/b.mp3");
    const trackId = s.pushed[1]!.match(/djarr_id="([^"]+)"/)![1]!;
    await s.server.inject({ method: "POST", url: "/internal/on-air", payload: { djarr_id: trackId } });
    expect((await s.server.inject(`/api/requests/${id}`)).json().status).toBe("played");
  });

  it("rate-limits requests per listener", async () => {
    const s = await station(() => "{}");
    s.app.settings.update({ requests: { perListenerPerHour: 1 } });
    const send = () => s.server.inject({ method: "POST", url: "/api/requests", payload: { text: "anything good" } });
    expect((await send()).statusCode).toBe(202);
    expect((await send()).statusCode).toBe(429);
  });

  it("protects admin routes and refuses the hosted brain stub", async () => {
    const s = await station(() => "{}");
    expect((await s.server.inject("/api/admin/settings")).statusCode).toBe(401);
    const auth = { authorization: "Bearer pw" };
    expect((await s.server.inject({ url: "/api/admin/settings", headers: auth })).statusCode).toBe(200);
    const hosted = await s.server.inject({ method: "PUT", url: "/api/admin/settings", headers: auth, payload: { brain: { provider: "hosted" } } });
    expect(hosted.statusCode).toBe(400);
    const ok = await s.server.inject({ method: "PUT", url: "/api/admin/settings", headers: auth, payload: { station: { language: "es" } } });
    expect(ok.json().station.language).toBe("es");
  });
});

describe("private stations", () => {
  it("needs the listener password for the API, the stream and the playlist", async () => {
    const s = await station(() => "{}");
    s.app.settings.update({ access: { visibility: "private", listenerPassword: "letmein" } });
    expect((await s.server.inject("/api/station")).json().requiresPassword).toBe(true);
    expect((await s.server.inject("/api/now-playing")).statusCode).toBe(401);
    expect((await s.server.inject({ url: "/internal/listener-auth", headers: { "x-original-uri": "/stream/radio" } })).statusCode).toBe(401);

    expect((await s.server.inject({ method: "POST", url: "/api/auth", payload: { password: "nope" } })).statusCode).toBe(401);
    const ok = await s.server.inject({ method: "POST", url: "/api/auth", payload: { password: "letmein" } });
    const key = ok.json().key as string;
    expect(ok.headers["set-cookie"]).toContain(`djarr_key=${key}`);

    expect((await s.server.inject({ url: "/api/now-playing", headers: { cookie: `djarr_key=${key}` } })).statusCode).toBe(200);
    expect((await s.server.inject({ url: "/internal/listener-auth", headers: { "x-original-uri": `/stream/radio?key=${key}` } })).statusCode).toBe(204);
    const m3u = await s.server.inject(`/listen.m3u?key=${key}`);
    expect(m3u.body).toContain(`/stream/radio?key=${key}`);

    // admin settings never leak secrets
    const admin = (await s.server.inject({ url: "/api/admin/settings", headers: { authorization: "Bearer pw" } })).json();
    expect(admin.access.listenerPassword).toBe("********");
    // saving the masked value back keeps the real password
    await s.server.inject({ method: "PUT", url: "/api/admin/settings", headers: { authorization: "Bearer pw" }, payload: admin });
    expect(s.app.settings.get().access.listenerPassword).toBe("letmein");
  });

  it("is open when the station is not private", async () => {
    const s = await station(() => "{}");
    expect((await s.server.inject("/api/now-playing")).statusCode).toBe(200);
    expect((await s.server.inject({ url: "/internal/listener-auth", headers: { "x-original-uri": "/stream/radio" } })).statusCode).toBe(204);
  });
});
