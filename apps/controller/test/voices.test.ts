import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { sanitizeScript, systemPrompt, type Brief } from "../src/dj/script.js";
import { languagePack } from "../src/i18n.js";
import { callPrompt } from "../src/talk/prompts.js";
import { CALL_IN_SHOW } from "../src/talk/shows.js";
import { speechStyle, styleLines } from "../src/voice-style.js";

const servers: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
});

describe("scripts written for chatterbox", () => {
  it("only turns on for chatterbox, and only allows sound cues in English", () => {
    expect(speechStyle(["kokoro"], "en")).toEqual({ natural: false, tags: false });
    expect(speechStyle(["kokoro", "chatterbox"], "en-us")).toEqual({ natural: true, tags: true, lang: "en" });
    expect(speechStyle(["chatterbox"], "es")).toEqual({ natural: true, tags: false, lang: "es" });
    expect(styleLines({ natural: false, tags: false })).toEqual([]);
    expect(styleLines({ natural: true, tags: false }).join("\n")).not.toContain("[laugh]");
    expect(styleLines({ natural: true, tags: true }).join("\n")).toContain("[laugh]");
  });

  it("keeps real sound cues through the sanitiser and drops everything else in brackets", () => {
    const raw = "*grins* Okay so... [laugh] that was [jingle] great — [Sigh] right? [laugh] [chuckle] [gasp] 🎶";
    expect(sanitizeScript(raw, 50)).toBe("Okay so... that was great — right?");
    expect(sanitizeScript(raw, 50, { keepTags: true })).toBe("Okay so... [laugh] that was great — [sigh] right? [laugh]");
  });

  it("keeps [pause] cues for Chatterbox, trims extras and ones at the edges", () => {
    const raw = "[pause] Well. [pause] Here's the thing [Long Pause] it's fine. [pause] Okay. [pause] Yes. [pause] No. [pause]";
    expect(sanitizeScript(raw, 50)).toBe("Well. Here's the thing it's fine. Okay. Yes. No.");
    expect(sanitizeScript(raw, 50, { keepPauses: true })).toBe("Well. [pause] Here's the thing [long pause] it's fine. Okay. Yes. No.");
    expect(sanitizeScript("Ha [laugh] wait [pause] what?", 50, { keepTags: true, keepPauses: true })).toBe("Ha [laugh] wait [pause] what?");
    expect(sanitizeScript("Ha [laugh] wait [pause] what?", 50, { keepPauses: true })).toBe("Ha wait [pause] what?");
  });

  it("keeps [short pause] after fillers and tidies the spelling", () => {
    expect(sanitizeScript("Um, [Short  Pause] I guess. [SHORT PAUSE]", 50, { keepPauses: true })).toBe("Um, [short pause] I guess.");
    expect(sanitizeScript("Um, [short pause] I guess.", 50)).toBe("Um, I guess.");
  });

  it("asks for fillers with pauses after them, in the script's own language", () => {
    const en = styleLines({ natural: true, tags: false, lang: "en" }).join("\n");
    expect(en).toContain("[short pause]");
    expect(en).toContain('"um"');
    expect(en).toContain("let me think");
    expect(en).toMatch(/callers hesitate the most/);
    expect(en).toMatch(/at most one filler/);
    const es = styleLines({ natural: true, tags: false, lang: "es" }).join("\n");
    expect(es).toContain('"este"');
    expect(es).not.toContain('"um"');
    expect(styleLines({ natural: true, tags: false, lang: "ja" }).join("\n")).toContain("えっと");
    expect(styleLines({ natural: true, tags: false, lang: "xx" }).join("\n")).toContain('"um"');
  });

  it("makes callers a bit nervous when Chatterbox reads them", () => {
    const pack = languagePack("en");
    const nervous = callPrompt(CALL_IN_SHOW, pack, { name: "Sam", age: 30, situation: "x" }, 1, 3, { natural: true, tags: false, lang: "en" });
    expect(nervous.user).toMatch(/Sam is a bit nervous/);
    expect(callPrompt(CALL_IN_SHOW, pack, { name: "Sam", age: 30, situation: "x" }, 1, 3).user).not.toMatch(/nervous/);
  });

  it("tells the brain how Chatterbox really reads punctuation and pauses", () => {
    const lines = styleLines({ natural: true, tags: false }).join("\n");
    expect(lines).toContain("[pause]");
    expect(lines).toContain("[long pause]");
    expect(lines).toMatch(/ellipses and long dashes are only read as a comma/);
  });

  it("puts the style into the DJ and talk prompts", () => {
    const pack = languagePack("en");
    const brief = { station: "Test FM", tagline: "", djName: "Nova", style: "warm", maxWords: 40, speech: { natural: true, tags: true } } as Brief;
    expect(systemPrompt(brief, pack)).toContain("[chuckle]");
    expect(systemPrompt({ ...brief, speech: undefined }, pack)).not.toContain("[chuckle]");
    const call = callPrompt(CALL_IN_SHOW, pack, { name: "Sam", age: 30, situation: "x" }, 1, 3, { natural: true, tags: false });
    expect(call.system).toContain("ellipses");
    expect(call.system).not.toContain("[laugh]");
  });
});

describe("voice library", () => {
  async function station() {
    const dir = mkdtempSync(join(tmpdir(), "djarr-voices-"));
    const seen: { url: string; body: any }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit = {}) => {
      const u = new URL(String(url));
      const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
      seen.push({ url: `${init.method ?? "GET"} ${u.pathname}`, body });
      if (u.pathname === "/voices") return Response.json({ kokoro: [{ id: "am_michael", name: "Michael", lang: "en", accent: "American English", gender: "male", kind: "kokoro" }], clips: [] });
      if (u.pathname === "/voices/catalog") return Response.json({ voices: [{ id: "vc-oliver", installed: false }], skipped: 32 });
      if (u.pathname === "/voices/catalog/import") return Response.json({ imported: 29, already: 0, failed: [] });
      if (u.pathname === "/voices/clips/bad") return Response.json({ detail: "That isn't a WAV file." }, { status: 400 });
      if (u.pathname.startsWith("/voices/clips/")) return Response.json(init.method === "DELETE" ? { ok: true } : { id: "mine", seconds: 12 });
      if (u.pathname === "/synthesize") return new Response(new Uint8Array([82, 73, 70, 70]), { headers: { "content-type": "audio/wav" } });
      return Response.json({});
    }) as typeof fetch;
    const config = loadConfig({ ADMIN_PASSWORD: "pw", DATA_DIR: dir, CLIPS_DIR: join(dir, "c"), MUSIC_DIR: join(dir, "m"), LOG_LEVEL: "silent", DJ_ENABLED: "false" });
    const { app, server } = await buildApp(config, { dbFile: ":memory:", fetchImpl });
    servers.push(server);
    const call = (method: string, url: string, payload?: unknown) =>
      server.inject({ method: method as "GET", url, payload: payload as object, headers: { authorization: "Bearer pw" } });
    return { app, call, seen };
  }

  it("lists voices, keeps and deletes clips, and previews in the station's delivery", async () => {
    const { app, call, seen } = await station();
    expect((await call("GET", "/api/admin/voices")).json().kokoro[0].id).toBe("am_michael");
    expect((await call("PUT", "/api/admin/voices/clips/mine", { audio: "UklGRg==" })).json()).toEqual({ id: "mine", seconds: 12 });
    const bad = await call("PUT", "/api/admin/voices/clips/bad", { audio: "eA==" });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe("That isn't a WAV file.");
    expect((await call("DELETE", "/api/admin/voices/clips/mine")).statusCode).toBe(200);

    app.settings.update({ voice: { engine: "chatterbox", delivery: "lively" } });
    const res = await call("POST", "/api/admin/voices/preview", { voice: "am_michael" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("audio/wav");
    const synth = seen.find((x) => x.url === "POST /synthesize")!.body;
    expect(synth).toMatchObject({ engine: "chatterbox", voice: "am_michael", delivery: "lively", lang: "en", fallback: false });
    expect(synth.text.length).toBeGreaterThan(10);
  });

  it("lists the Voice Creator catalog and imports it through the voice service", async () => {
    const { call, seen } = await station();
    expect((await call("GET", "/api/admin/voices/catalog")).json().voices[0].id).toBe("vc-oliver");
    const res = await call("POST", "/api/admin/voices/catalog/import", { community: true, ids: ["vc-oliver", 7] });
    expect(res.json().imported).toBe(29);
    expect(seen.find((x) => x.url === "POST /voices/catalog/import")!.body).toEqual({ ids: ["vc-oliver"], community: true, force: false });
  });
});
