import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";

const servers: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
});

async function station(models: string[], voiceUp = true, chatterboxUp?: boolean, device?: string, warning?: string) {
  const dir = mkdtempSync(join(tmpdir(), "djarr-checks-"));
  const fetchImpl = (async (url: string) => {
    const u = new URL(String(url));
    if (u.pathname === "/api/tags") return Response.json({ models: models.map((name) => ({ name })) });
    if (u.pathname === "/health" && u.port === "8020" && !voiceUp) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    if (u.pathname === "/health") return Response.json({ ok: true });
    if (u.pathname === "/engines") return Response.json({ kokoro: { available: true }, chatterbox: { available: true, reachable: chatterboxUp, device, warning } });
    if (u.pathname === "/status-json.xsl") return Response.json({ icestats: { source: { listenurl: "http://localhost:8000/radio" } } });
    return Response.json({ length: 0 });
  }) as typeof fetch;
  const config = loadConfig({ ADMIN_PASSWORD: "pw", DATA_DIR: dir, CLIPS_DIR: join(dir, "c"), MUSIC_DIR: join(dir, "m"), LOG_LEVEL: "silent", DJ_ENABLED: "false" });
  const { app, server } = await buildApp(config, { dbFile: ":memory:", fetchImpl, seed: { brain: { provider: "ollama", model: "qwen3:4b", baseUrl: "http://nas:11434" } } });
  servers.push(server);
  return { app, server };
}

const get = async (server: Awaited<ReturnType<typeof station>>["server"]) =>
  (await server.inject({ url: "/api/admin/checks", headers: { authorization: "Bearer pw" } })).json().items as { id: string; level: string; detail: string; fix?: string }[];

describe("system check", () => {
  it("says to pull a missing model and flags an empty library", async () => {
    const { server } = await station(["llama3:8b"]);
    const items = await get(server);
    const brain = items.find((i) => i.id === "brain")!;
    expect(brain.level).toBe("bad");
    expect(brain.fix).toBe("Run: ollama pull qwen3:4b");
    expect(items.find((i) => i.id === "library")!.level).toBe("bad");
    expect(items.find((i) => i.id === "talk")!.level).toBe("off");
  });

  it("is happy when the model is there, and names a voice service it can't reach", async () => {
    const { server } = await station(["qwen3:4b"], false);
    const items = await get(server);
    expect(items.find((i) => i.id === "brain")!.level).toBe("ok");
    expect(items.find((i) => i.id === "voice")).toMatchObject({ level: "bad", detail: expect.stringContaining("ECONNREFUSED") });
    expect(items.find((i) => i.id === "playout")!.level).toBe("ok");
    expect(items.find((i) => i.id === "streams")!.level).toBe("ok");
  });

  it("names a station whose stream isn't live and points at ICECAST_MAX_SOURCES", async () => {
    const { app, server } = await station(["qwen3:4b"]);
    app.settings.update({ stations: [{ slot: 1, name: "Rock Hits" }] });
    const streams = (await get(server)).find((i) => i.id === "streams")!;
    expect(streams.level).toBe("bad");
    expect(streams.detail).toContain("“Rock Hits” (/stream/station-1)");
    expect(streams.fix).toContain("ICECAST_MAX_SOURCES");
  });

  it("only checks Chatterbox when it's in use, and says Kokoro covers for it", async () => {
    const off = await station(["qwen3:4b"], true, false);
    expect((await get(off.server)).find((i) => i.id === "chatterbox")).toBeUndefined();
    off.app.settings.update({ voice: { engine: "chatterbox" } });
    expect((await get(off.server)).find((i) => i.id === "chatterbox")).toMatchObject({ level: "warn", detail: expect.stringContaining("Kokoro") });
    const on = await station(["qwen3:4b"], true, true);
    on.app.settings.update({ personas: [{ id: "max", name: "Max", voiceEngine: "chatterbox" }] });
    expect((await get(on.server)).find((i) => i.id === "chatterbox")!.level).toBe("ok");
  });

  it("says whether Chatterbox is on the GPU or the CPU", async () => {
    const cpu = await station(["qwen3:4b"], true, true, "cpu");
    cpu.app.settings.update({ voice: { engine: "chatterbox" } });
    expect((await get(cpu.server)).find((i) => i.id === "chatterbox")).toMatchObject({ detail: expect.stringContaining("CPU"), fix: expect.stringContaining("xpu") });
    const arc = await station(["qwen3:4b"], true, true, "xpu");
    arc.app.settings.update({ voice: { engine: "chatterbox" } });
    expect((await get(arc.server)).find((i) => i.id === "chatterbox")!.detail).toContain("Intel Arc GPU");
    const lost = await station(["qwen3:4b"], true, true, "cpu", "Asked for XPU but there's no /dev/dri in the container. Running on the CPU for now.");
    lost.app.settings.update({ voice: { engine: "chatterbox" } });
    expect((await get(lost.server)).find((i) => i.id === "chatterbox")).toMatchObject({ level: "warn", detail: expect.stringContaining("/dev/dri") });
  });
});
