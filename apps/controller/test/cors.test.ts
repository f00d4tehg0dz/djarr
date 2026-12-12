import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";

/** A web player hosted on another site (Vercel) talking to the controller. */
const closers: { close: () => Promise<unknown> }[] = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!.close();
});

async function controller(env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "djarr-"));
  const config = loadConfig({
    ADMIN_PASSWORD: "pw",
    DATA_DIR: dir,
    CLIPS_DIR: join(dir, "clips"),
    MUSIC_DIR: join(dir, "music"),
    LOG_LEVEL: "silent",
    DJ_ENABLED: "false",
    WEB_DIR: join(dir, "no-web"),
    PUBLIC_URL: "https://radio.example.com",
    ...env,
  });
  const { server } = await buildApp(config, { dbFile: ":memory:", fetchImpl: (async () => new Response("", { status: 404 })) as typeof fetch });
  closers.push(server);
  return server;
}

describe("player on another site", () => {
  it("lets PLAYER_URL call the API and points share links at it", async () => {
    const server = await controller({ PLAYER_URL: "https://djarr.vercel.app/" });

    const pre = await server.inject({
      method: "OPTIONS",
      url: "/api/admin/settings",
      headers: { origin: "https://djarr.vercel.app", "access-control-request-method": "GET", "access-control-request-headers": "authorization" },
    });
    expect(pre.statusCode).toBe(204);
    expect(pre.headers["access-control-allow-origin"]).toBe("https://djarr.vercel.app");
    expect(String(pre.headers["access-control-allow-headers"])).toContain("authorization");

    const st = await server.inject({ url: "/api/station", headers: { origin: "https://djarr.vercel.app" } });
    expect(st.headers["access-control-allow-origin"]).toBe("https://djarr.vercel.app");
    expect(st.json().shareUrl).toBe("https://djarr.vercel.app");
    expect(st.json().streamUrl).toBe("https://radio.example.com/stream/radio");

    // A 401 still carries the header, so the console can show the real error.
    const denied = await server.inject({ url: "/api/admin/settings", headers: { origin: "https://djarr.vercel.app" } });
    expect(denied.statusCode).toBe(401);
    expect(denied.headers["access-control-allow-origin"]).toBe("https://djarr.vercel.app");

    const share = await server.inject({ url: "/api/admin/share", headers: { authorization: "Bearer pw" } });
    expect(share.json().playerUrl).toBe("https://djarr.vercel.app/");
    expect(share.json().playlistUrl).toBe("https://radio.example.com/listen.m3u");
  });

  it("ignores other sites, and allows wildcard previews from CORS_ORIGINS", async () => {
    const server = await controller({ PLAYER_URL: "https://djarr.vercel.app", CORS_ORIGINS: "https://djarr-*.vercel.app" });
    const other = await server.inject({ url: "/api/station", headers: { origin: "https://evil.example" } });
    expect(other.headers["access-control-allow-origin"]).toBeUndefined();
    const preview = await server.inject({ url: "/api/station", headers: { origin: "https://djarr-git-main-adrian.vercel.app" } });
    expect(preview.headers["access-control-allow-origin"]).toBe("https://djarr-git-main-adrian.vercel.app");
    const sneaky = await server.inject({ url: "/api/station", headers: { origin: "https://djarr-x.vercel.app.evil.example" } });
    expect(sneaky.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("changes nothing when the player is served by djarr itself", async () => {
    const server = await controller();
    const st = await server.inject({ url: "/api/station", headers: { origin: "https://djarr.vercel.app" } });
    expect(st.headers["access-control-allow-origin"]).toBeUndefined();
    expect(st.json().shareUrl).toBe("https://radio.example.com");
  });

  it("refuses a PLAYER_URL that isn't a URL", () => {
    expect(() => loadConfig({ ADMIN_PASSWORD: "pw", PLAYER_URL: "djarr.vercel.app" })).toThrow(/isn't a URL/);
  });
});

describe("live events from another site", () => {
  it("keeps the CORS headers on the event stream", async () => {
    const server = await controller({ PLAYER_URL: "https://djarr.vercel.app" });
    await server.listen({ port: 0, host: "127.0.0.1" });
    const { port } = server.server.address() as { port: number };
    const ctrl = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/api/events`, { headers: { origin: "https://djarr.vercel.app" }, signal: ctrl.signal });
    expect(res.headers.get("access-control-allow-origin")).toBe("https://djarr.vercel.app");
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    ctrl.abort();
  });
});
