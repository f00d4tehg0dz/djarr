import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { languagePack } from "../src/i18n.js";
import { occurrences } from "../src/talk/channel.js";
import { Casting, toLines } from "../src/talk/producer.js";
import { CALL_IN_SHOW, ShowTemplate } from "../src/talk/shows.js";
import { SHOW_PRESETS } from "../src/talk/templates.js";
import { encodeWav, joinClips, parseWav } from "../src/talk/wav.js";
import { Settings } from "../src/settings.js";

function tone(seconds: number, rate: number): Uint8Array {
  const n = Math.round(seconds * rate);
  const samples = new Float32Array(n);
  for (let i = 0; i < n; i++) samples[i] = 0.3 * Math.sin((2 * Math.PI * 440 * i) / rate);
  return encodeWav({ rate, samples });
}

describe("wav", () => {
  it("round-trips and joins clips at different rates with gaps", () => {
    const a = parseWav(tone(0.5, 22050));
    expect(a.rate).toBe(22050);
    expect(a.samples.length).toBe(11025);
    const { wav, seconds } = joinClips([tone(0.5, 22050), tone(1, 24000)], { rate: 24000, gapSeconds: 0.25 });
    expect(seconds).toBeCloseTo(2, 2);
    expect(parseWav(wav).samples.length).toBe(48000);
  });

  it("rejects things that aren't WAV", () => {
    expect(() => parseWav(new TextEncoder().encode("hello world, not audio"))).toThrow(/not a WAV/);
  });
});

describe("show templates", () => {
  it("are all valid shows with unique ids", () => {
    for (const p of SHOW_PRESETS) expect(() => ShowTemplate.parse(p.show), p.show.id).not.toThrow();
    expect(new Set(SHOW_PRESETS.map((p) => p.show.id)).size).toBe(SHOW_PRESETS.length);
  });

  it("are served to the console", async () => {
    const t = await talkStation({ brain: true });
    const res = await t.server.inject({ url: "/api/admin/talk/templates", headers: { authorization: "Bearer pw" } });
    expect(res.json().items.length).toBe(SHOW_PRESETS.length);
  });

  it("each come with voices that suit the cast, a different one for each character", () => {
    for (const p of SHOW_PRESETS) {
      expect(p.voices.host, p.show.id).toMatch(/^[ab][fm]_[a-z]+$/);
      expect(Boolean(p.voices.guest), p.show.id).toBe(Boolean(p.show.guest));
      expect(p.voices.guest, p.show.id).not.toBe(p.voices.host);
    }
  });

  it("arrive with those voices set when Chatterbox is on, and as they were otherwise", async () => {
    const t = await talkStation({ brain: true });
    const get = async () => (await t.server.inject({ url: "/api/admin/talk/templates", headers: { authorization: "Bearer pw" } })).json().items as typeof SHOW_PRESETS;
    t.app.settings.update({ voice: { engine: "piper" } });
    expect((await get())[0]!.show.host).toMatchObject({ voiceEngine: "", voice: "" });
    t.app.settings.update({ voice: { engine: "chatterbox" }, station: { language: "es" } });
    const hood = (await get()).find((p) => p.show.id === "under-the-hood")!;
    expect(hood.show.host).toMatchObject({ name: "Vin", voiceEngine: "chatterbox", voice: "am_fenrir" });
    expect(hood.show.guest).toMatchObject({ name: "Rosie", voiceEngine: "chatterbox", voice: "af_sky" });
    // Kokoro's recommended voices are English, so a Spanish Kokoro station keeps its own.
    t.app.settings.update({ voice: { engine: "kokoro" } });
    expect((await get())[0]!.show.host.voice).toBe("");
    expect(SHOW_PRESETS[0]!.show.host.voice).toBe("");
  });
});

describe("talk schedule", () => {
  const shows = [{ ...CALL_IN_SHOW, durationMinutes: 90 }];

  it("finds the live and upcoming airings in the station timezone", () => {
    const now = new Date("2026-12-07T22:30:00Z"); // Monday, 23:30 in Paris
    const occ = occurrences([{ days: [1], start: "23:00", showId: CALL_IN_SHOW.id }], shows, "Europe/Paris", now, 24 * 8);
    expect(occ[0]).toMatchObject({ key: "talk-it-out@2026-12-07T23:00" });
    expect(occ[0]!.start.toISOString()).toBe("2026-12-07T22:00:00.000Z");
    expect(occ[1]!.key).toBe("talk-it-out@2026-12-14T23:00");
    // Once it has ended, it's gone.
    const later = occurrences([{ days: [1], start: "23:00", showId: CALL_IN_SHOW.id }], shows, "Europe/Paris", new Date("2026-12-07T23:31:00Z"), 24);
    expect(later).toEqual([]);
  });

  it("ignores slots for shows that don't exist", () => {
    expect(occurrences([{ days: [1], start: "10:00", showId: "nope" }], shows, "UTC", new Date(), 200)).toEqual([]);
  });
});

describe("scripts and casting", () => {
  it("maps speakers to roles and cleans text", () => {
    const lines = toLines(
      { lines: [{ speaker: "Remy", text: "*laughs* Welcome back!" }, { speaker: "June", text: "Hi **everyone**." }, { speaker: "caller", text: "Hi, it's Sam." }] },
      CALL_IN_SHOW,
      { name: "Sam", age: 29, situation: "x" },
    );
    expect(lines).toEqual([
      { role: "host", name: "Remy", text: "Welcome back!" },
      { role: "guest", name: "June", text: "Hi everyone." },
      { role: "caller", name: "Sam", text: "Hi, it's Sam." },
    ]);
    expect(toLines({ lines: "nope" }, CALL_IN_SHOW, null)).toBeNull();
  });

  it("gives host, guest and callers different voices where the language has them", () => {
    const s = Settings.parse({ voice: { engine: "kokoro" } });
    const c = new Casting(CALL_IN_SHOW, s.voice, languagePack("en"));
    const host = c.for({ role: "host", name: "", text: "" }, 0).choice.voice;
    const guest = c.for({ role: "guest", name: "", text: "" }, 0).choice.voice;
    const callers = [0, 1, 2].map((i) => c.for({ role: "caller", name: "", text: "" }, i).choice.voice);
    expect(host).toBe("af_heart");
    expect(guest).not.toBe(host);
    expect(new Set(callers).size).toBe(3);
    expect(callers).not.toContain(guest);
  });
});

const apps: { close: () => Promise<unknown> }[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

function brain(body: any): string {
  const system = body.messages[0].content as string;
  const user = body.messages[1].content as string;
  if (system.includes('"callers"')) {
    return JSON.stringify({ title: "Mixed Signals", callers: [{ name: "Sam", age: 29, situation: "My best friend is dating my ex." }, { name: "Priya", age: 41, situation: "My teenager won't talk to me." }] });
  }
  const line = (speaker: string, i: number) => ({ speaker, text: `Line ${i} from ${speaker}.` });
  if (user.includes("opening")) return JSON.stringify({ lines: [line("host", 1), line("guest", 2), line("host", 3)] });
  if (user.includes("close of the episode")) return JSON.stringify({ lines: [line("host", 1), line("guest", 2), line("host", 3)] });
  if (user.includes("Write call 2")) return "sorry, I can't do JSON today"; // a bad reply: the call is skipped
  return JSON.stringify({ lines: Array.from({ length: 8 }, (_, i) => line(["host", "caller", "guest"][i % 3]!, i)) });
}

async function talkStation(opts: { brain: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), "djarr-talk-"));
  const pushed: { url: string; body: string }[] = [];
  const synth: any[] = [];
  const queues: Record<string, number> = { "/queue": 5, "/talk/queue": 0 };
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith("/queue") || u.pathname.endsWith("/now")) {
      if (init?.method === "POST") {
        pushed.push({ url: u.pathname, body: String(init.body) });
        return Response.json({ queued: true });
      }
      return Response.json({ length: queues[u.pathname] ?? 0 });
    }
    if (u.pathname === "/synthesize") {
      synth.push(JSON.parse(String(init!.body)));
      return new Response(tone(0.5, 24000));
    }
    if (u.pathname === "/api/chat") return Response.json({ message: { content: brain(JSON.parse(String(init!.body))) } });
    return new Response("nope", { status: 404 });
  }) as typeof fetch;
  const config = loadConfig({
    ADMIN_PASSWORD: "pw", DATA_DIR: dir, CLIPS_DIR: join(dir, "clips"), MUSIC_DIR: join(dir, "music"), LOG_LEVEL: "silent", DJ_ENABLED: "false",
    PUBLIC_URL: "https://radio.example.com",
  });
  const { app, server } = await buildApp(config, {
    dbFile: ":memory:",
    fetchImpl,
    seed: {
      station: { name: "Test FM" },
      brain: opts.brain ? { provider: "ollama", baseUrl: "http://brain" } : { provider: "none" },
      voice: { engine: "kokoro" },
      talk: { enabled: true, schedule: [] },
    },
  });
  apps.push(server);
  const insert = app.db.prepare("INSERT INTO tracks (path, title, artist, duration, mtime) VALUES (?, ?, ?, 200, 0)");
  for (let i = 1; i <= 6; i++) insert.run(`/music/${i}.mp3`, `Song ${i}`, `Band ${i}`);
  return { app, server, pushed, synth, dir };
}

describe("talk channel", () => {
  it("writes, voices and assembles an episode with music breaks", async () => {
    const t = await talkStation({ brain: true });
    const id = t.app.producer.enqueue(CALL_IN_SHOW);
    await t.app.producer.idle();
    const ep = t.app.episodes.get(id)!;
    expect(ep).toMatchObject({ status: "ready", title: "Mixed Signals", error: null });
    const items = ep.manifest!.items;
    const talk = items.filter((i) => i.kind === "talk");
    // Opening, call 1 (call 2 was unusable and skipped), close.
    expect(talk.map((i) => i.label)).toEqual(["Opening", "Call: Sam", "Close"]);
    for (const i of talk) expect(existsSync(i.file)).toBe(true);
    // The disclaimer is spoken at both ends.
    const opening = talk[0]!.lines.map((l) => l.text).join(" ");
    expect(opening).toContain("Talk It Out is entertainment.");
    expect(talk[2]!.lines.at(-1)!.text).toContain("fictional characters");
    // 90 minutes minus a few seconds of talk, at 200 s a song: 27 songs, split across the two gaps.
    const songs = items.filter((i) => i.kind === "music").length;
    expect(songs).toBe(27);
    expect(items[0]!.kind).toBe("talk");
    expect(items.at(-1)!.kind).toBe("talk");
    // Different voices for host, guest and caller.
    const voices = new Set(t.synth.map((x) => x.voice));
    expect(voices.size).toBeGreaterThanOrEqual(3);
  });

  it("plays a fixed number of songs per break when the show asks for it", async () => {
    const t = await talkStation({ brain: true });
    const id = t.app.producer.enqueue({ ...CALL_IN_SHOW, songsPerBreak: 1 });
    await t.app.producer.idle();
    const items = t.app.episodes.get(id)!.manifest!.items;
    // Opening, call, close: two breaks of one song each.
    expect(items.map((i) => i.kind)).toEqual(["talk", "music", "talk", "music", "talk"]);
  });

  it("airs an episode by itself once it's made, when asked", async () => {
    const t = await talkStation({ brain: true });
    const res = await t.server.inject({ method: "POST", url: "/api/admin/talk/produce", headers: { authorization: "Bearer pw" }, payload: { showId: CALL_IN_SHOW.id, air: true } });
    expect(res.statusCode).toBe(202);
    await t.app.producer.idle();
    for (let i = 0; i < 20 && !t.pushed.length; i++) {
      await t.app.talk.tick();
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(t.pushed[0]!.url).toBe("/talk/now");
    expect(t.app.talk.nowAiring()?.episodeId).toBe(res.json().id);
  });

  it("fails clearly without a brain", async () => {
    const t = await talkStation({ brain: false });
    const id = t.app.producer.enqueue(CALL_IN_SHOW);
    await t.app.producer.idle();
    expect(t.app.episodes.get(id)).toMatchObject({ status: "failed", error: expect.stringContaining("needs a brain") });
    const res = await t.server.inject({ method: "POST", url: "/api/admin/talk/produce", headers: { authorization: "Bearer pw" }, payload: { showId: CALL_IN_SHOW.id } });
    expect(res.statusCode).toBe(400);
  });

  it("airs an episode on its own queue, logs it on the talk channel, then reruns", async () => {
    const t = await talkStation({ brain: true });
    const id = t.app.producer.enqueue({ ...CALL_IN_SHOW, durationMinutes: 10 });
    await t.app.producer.idle();
    expect(t.app.talk.airNow(id)).toBe(true);
    for (let i = 0; i < 20 && t.pushed.length < 2; i++) {
      await t.app.talk.tick();
      await new Promise((r) => setTimeout(r, 5));
    }
    // The opening cuts in at once; the rest queues behind it.
    expect(t.pushed[0]!.url).toBe("/talk/now");
    expect(t.pushed.slice(1).every((p) => p.url === "/talk/queue")).toBe(true);
    expect(t.pushed[0]!.body).toMatch(/djarr_kind="talk".*djarr_channel="talk".*title="Talk It Out: Opening".*liq_disable_autocue="true".*\.wav$/);
    expect(t.pushed[1]!.body).toMatch(/djarr_kind="track".*djarr_channel="talk".*:\/music\/\d\.mp3$/);

    // Playout reports it on air.
    const djarrId = /djarr_id="([^"]+)"/.exec(t.pushed[0]!.body)![1];
    await t.server.inject({ method: "POST", url: "/internal/on-air", payload: { djarr_id: djarrId, djarr_channel: "talk" } });
    expect(t.app.onAir.currentTalk).toMatchObject({ kind: "talk", show: "Talk It Out", host: "Remy", script: "Opening" });
    expect(t.app.onAir.current).toBeNull();
    const now = await t.server.inject({ url: "/api/talk/now-playing" });
    expect(now.json().episode).toMatchObject({ episodeId: id, title: "Mixed Signals" });
    expect((await t.server.inject({ url: "/api/history" })).json().items).toEqual([]);
    expect((await t.server.inject({ url: "/api/talk/history" })).json().items).toHaveLength(1);

    // Run the episode out; with reruns on and only one episode, it starts again.
    const total = t.app.episodes.get(id)!.manifest!.items.length;
    for (let i = 0; i < total + 2; i++) await t.app.talk.tick();
    expect(t.app.episodes.get(id)!.airings).toBe(2);
  });

  it("produces ahead for scheduled slots and lists the week", async () => {
    const t = await talkStation({ brain: true });
    const soon = new Date(Date.now() + 2 * 3600_000);
    const hhmm = `${String(soon.getUTCHours()).padStart(2, "0")}:${String(soon.getUTCMinutes()).padStart(2, "0")}`;
    t.app.settings.update({ talk: { schedule: [{ days: [soon.getUTCDay()], start: hhmm, showId: CALL_IN_SHOW.id }] } });
    t.app.talk.produceAhead();
    t.app.talk.produceAhead(); // idempotent
    await t.app.producer.idle();
    const eps = t.app.episodes.list();
    expect(eps).toHaveLength(1);
    expect(eps[0]!.slotKey).toMatch(/^talk-it-out@\d{4}-\d\d-\d\dT\d\d:\d\d$/);
    const week = (await t.server.inject({ url: "/api/talk/schedule" })).json();
    expect(week.upcoming[0]).toMatchObject({ show: "Talk It Out", host: "Remy", guest: "June" });
    const station = (await t.server.inject({ url: "/api/station" })).json();
    expect(station.talk).toEqual({ enabled: true, name: "Test FM Talk", streamUrl: "https://radio.example.com/stream/talk" });
    const list = (await t.server.inject({ url: "/api/admin/talk/episodes", headers: { authorization: "Bearer pw" } })).json();
    expect(list.items[0]).toMatchObject({ status: "ready", songs: expect.any(Number), talkMinutes: expect.any(Number) });
    const one = (await t.server.inject({ url: `/api/admin/talk/episodes/${eps[0]!.id}`, headers: { authorization: "Bearer pw" } })).json();
    expect(one.transcript[0].label).toBe("Opening");
  });
});
