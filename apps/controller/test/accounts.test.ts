import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { checkPassword, hashPassword } from "../src/users.js";

const apps: { close: () => Promise<unknown> }[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

async function station(env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "djarr-acc-"));
  const config = loadConfig({
    ADMIN_PASSWORD: "pw",
    DATA_DIR: dir,
    CLIPS_DIR: join(dir, "clips"),
    MUSIC_DIR: join(dir, "music"),
    LOG_LEVEL: "silent",
    DJ_ENABLED: "false",
    PUBLIC_URL: "https://radio.example.com",
    ...env,
  });
  const fetchImpl = (async () => new Response("nope", { status: 404 })) as unknown as typeof fetch;
  const { app, server } = await buildApp(config, {
    dbFile: ":memory:",
    fetchImpl,
    seed: { station: { name: "Test FM" }, talk: { enabled: true }, aiMusic: { enabled: true }, stations: [{ slot: 1, name: "Rock", enabled: true }] as any },
  });
  apps.push(server);
  return { app, server };
}

const admin = { authorization: "Bearer pw" };
const streamAuth = (s: Awaited<ReturnType<typeof station>>, uri: string, headers: Record<string, string> = {}) =>
  s.server.inject({ url: "/internal/listener-auth", headers: { "x-original-uri": uri, ...headers } }).then((r) => r.statusCode);

describe("passwords", () => {
  it("hashes and checks", () => {
    const h = hashPassword("hunter22");
    expect(h).toMatch(/^scrypt\$/);
    expect(checkPassword("hunter22", h)).toBe(true);
    expect(checkPassword("hunter23", h)).toBe(false);
  });
});

describe("accounts stations", () => {
  it("lets the operator make accounts, and only signed-in listeners in", async () => {
    const s = await station();
    s.app.settings.update({ access: { visibility: "accounts" } });

    const info = (await s.server.inject("/api/station")).json();
    expect(info).toMatchObject({ signIn: "account", guests: false, you: "none", requiresPassword: true, stations: [] });
    expect((await s.server.inject("/api/now-playing")).statusCode).toBe(401);
    expect((await s.server.inject("/api/talk/now-playing")).statusCode).toBe(401);
    expect(await streamAuth(s, "/stream/radio")).toBe(401);
    expect(await streamAuth(s, "/stream/talk")).toBe(401);

    // The console makes an account.
    expect((await s.server.inject({ method: "POST", url: "/api/admin/users", payload: { username: "Sam", password: "secret1" } })).statusCode).toBe(401);
    const made = await s.server.inject({ method: "POST", url: "/api/admin/users", headers: admin, payload: { username: "Sam", password: "secret1" } });
    expect(made.statusCode).toBe(201);
    expect(made.json()).toMatchObject({ username: "sam" });
    expect(made.json().password_hash).toBeUndefined();
    expect((await s.server.inject({ method: "POST", url: "/api/admin/users", headers: admin, payload: { username: "sam", password: "secret2" } })).statusCode).toBe(409);
    expect((await s.server.inject({ method: "POST", url: "/api/admin/users", headers: admin, payload: { username: "admin", password: "secret2" } })).statusCode).toBe(400);
    expect((await s.server.inject({ method: "POST", url: "/api/admin/users", headers: admin, payload: { username: "jo", password: "123" } })).statusCode).toBe(400);
    const list = (await s.server.inject({ url: "/api/admin/users", headers: admin })).json().items;
    expect(list).toEqual([expect.objectContaining({ username: "sam", lastSeenAt: null })]);

    // Signing in.
    expect((await s.server.inject({ method: "POST", url: "/api/login", payload: { username: "sam", password: "wrong" } })).statusCode).toBe(401);
    const ok = await s.server.inject({ method: "POST", url: "/api/login", payload: { username: " SAM ", password: "secret1" } });
    expect(ok.statusCode).toBe(200);
    const key = ok.json().key as string;
    expect(key.length).toBeLessThan(48); // it rides along in cookies and stream URLs
    expect(ok.headers["set-cookie"]).toContain(`djarr_key=${key}`);

    // Cookie (same site), header (apps, Vercel) and ?key= (streams) all work.
    expect((await s.server.inject({ url: "/api/now-playing", headers: { cookie: `djarr_key=${key}` } })).statusCode).toBe(200);
    expect((await s.server.inject({ url: "/api/history", headers: { "x-djarr-key": key } })).statusCode).toBe(200);
    expect(await streamAuth(s, `/stream/radio?key=${key}`)).toBe(204);
    expect(await streamAuth(s, `/stream/station-1?key=${key}`)).toBe(204);
    expect((await s.server.inject({ url: "/api/station", headers: { "x-djarr-key": key } })).json()).toMatchObject({ you: "full", stations: [expect.objectContaining({ name: "Rock" })] });
    expect((await s.server.inject(`/listen.m3u?key=${key}`)).body).toContain(`/stream/radio?key=${encodeURIComponent(key)}`);
    expect(s.app.users.list()[0]!.lastSeenAt).not.toBeNull();

    // A new password signs them out everywhere; so does deleting the account.
    const id = list[0].id;
    await s.server.inject({ method: "PUT", url: `/api/admin/users/${id}/password`, headers: admin, payload: { password: "another1" } });
    expect(await streamAuth(s, `/stream/radio?key=${key}`)).toBe(401);
    const again = (await s.server.inject({ method: "POST", url: "/api/login", payload: { username: "sam", password: "another1" } })).json().key;
    expect(await streamAuth(s, `/stream/radio?key=${again}`)).toBe(204);
    await s.server.inject({ method: "DELETE", url: `/api/admin/users/${id}`, headers: admin });
    expect(await streamAuth(s, `/stream/radio?key=${again}`)).toBe(401);

    // Tampered tokens get nowhere.
    expect(await streamAuth(s, `/stream/radio?key=${again.slice(0, -2)}xx`)).toBe(401);
  });

  it("lets the operator sign in to the player with the admin password", async () => {
    const s = await station();
    s.app.settings.update({ access: { visibility: "accounts" } });
    expect((await s.server.inject({ method: "POST", url: "/api/login", payload: { username: "admin", password: "nope" } })).statusCode).toBe(401);
    const key = (await s.server.inject({ method: "POST", url: "/api/login", payload: { username: "Admin", password: "pw" } })).json().key;
    expect(await streamAuth(s, `/stream/radio?key=${key}`)).toBe(204);
  });

  it("slows down password guessing", async () => {
    const s = await station();
    s.app.settings.update({ access: { visibility: "accounts" } });
    for (let i = 0; i < 10; i++) await s.server.inject({ method: "POST", url: "/api/login", remoteAddress: "10.9.9.9", payload: { username: "x", password: "y" } } as any);
    const r = await s.server.inject({ method: "POST", url: "/api/login", remoteAddress: "10.9.9.9", payload: { username: "admin", password: "pw" } } as any);
    expect(r.statusCode).toBe(429);
  });
});

describe("guests", () => {
  it("only get the talk shows and AI music", async () => {
    const s = await station();
    s.app.settings.update({ access: { visibility: "accounts", guests: true } });

    const info = (await s.server.inject("/api/station")).json();
    expect(info).toMatchObject({ signIn: "account", guests: true, you: "guest", stations: [] });
    expect(info.talk.enabled).toBe(true);
    expect(info.ai.enabled).toBe(true);

    // Allowed: the talk and AI channels.
    for (const url of ["/api/talk/now-playing", "/api/talk/schedule", "/api/talk/history", "/api/ai/now-playing", "/api/ai/schedule", "/api/ai/history"]) {
      expect((await s.server.inject(url)).statusCode, url).toBe(200);
    }
    expect(await streamAuth(s, "/stream/talk")).toBe(204);
    expect(await streamAuth(s, "/stream/ai?t=123")).toBe(204);

    // Not allowed: the main station, library stations, requests, album art, the playlist file.
    for (const url of ["/api/now-playing", "/api/history", "/api/schedule", "/api/stations/now-playing", "/api/stations/1/history", "/api/art/1", "/api/requests/1"]) {
      const r = await s.server.inject(url);
      expect(r.statusCode, url).toBe(401);
      expect(r.json().error).toBe("Sign in to listen to this.");
    }
    expect((await s.server.inject({ method: "POST", url: "/api/requests", payload: { text: "anything by anyone" } })).statusCode).toBe(401);
    expect((await s.server.inject("/listen.m3u")).statusCode).toBe(401);
    for (const uri of ["/stream/radio", "/stream/station-1", "/stream/talk/../radio", "/stream/talk%2F..%2Fradio", "/stream/", "/stream/talkx"]) {
      expect(await streamAuth(s, uri), uri).toBe(401);
    }
  });

  it("work on password-protected stations too, and the password still unlocks everything", async () => {
    const s = await station();
    s.app.settings.update({ access: { visibility: "private", listenerPassword: "letmein", guests: true } });
    expect((await s.server.inject("/api/station")).json()).toMatchObject({ signIn: "password", guests: true, you: "guest" });
    expect(await streamAuth(s, "/stream/talk")).toBe(204);
    expect(await streamAuth(s, "/stream/radio")).toBe(401);
    const key = (await s.server.inject({ method: "POST", url: "/api/auth", payload: { password: "letmein" } })).json().key;
    expect(await streamAuth(s, `/stream/radio?key=${key}`)).toBe(204);
  });

  it("change nothing on open stations", async () => {
    const s = await station();
    s.app.settings.update({ access: { visibility: "unlisted", guests: true } });
    expect((await s.server.inject("/api/station")).json()).toMatchObject({ signIn: null, guests: false, you: "full" });
    expect(await streamAuth(s, "/stream/radio")).toBe(204);
    expect((await s.server.inject("/api/now-playing")).statusCode).toBe(200);
  });

  it("only hear about the talk and AI channels on the live event stream", async () => {
    const s = await station();
    s.app.settings.update({ access: { visibility: "accounts", guests: true } });
    await s.server.listen({ port: 0, host: "127.0.0.1" });
    const port = (s.server.server.address() as { port: number }).port;
    const ctrl = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/api/events`, { signal: ctrl.signal });
    const reader = res.body!.getReader();
    await new Promise((r) => setTimeout(r, 50));
    s.app.events.publish({ type: "on-air", data: { kind: "track", title: "Secret Song", artist: "Band", trackId: 1, script: null, requestId: null, startedAt: "", host: null, show: null } });
    s.app.events.publish({ type: "station-on-air", data: { kind: "track", title: "Rock Song", artist: "Band", trackId: 2, script: null, requestId: null, startedAt: "", host: null, show: null, slot: 1 } });
    s.app.events.publish({ type: "ai-on-air", data: { kind: "track", title: "Made Up", artist: "Test FM AI", trackId: null, script: null, requestId: null, startedAt: "", host: null, show: null } });
    let text = "";
    try {
      while (!text.includes("Made Up")) text += new TextDecoder().decode((await reader.read()).value);
    } finally {
      ctrl.abort();
    }
    expect(text).toContain("event: ai-on-air");
    expect(text).not.toContain("Secret Song");
    expect(text).not.toContain("Rock Song");
    expect(text).not.toMatch(/event: on-air/);
  });
});
