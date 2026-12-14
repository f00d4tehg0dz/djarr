import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { languagePack } from "../src/i18n.js";
import { occurrences } from "../src/talk/channel.js";
import { Casting, musicPlan, plannedSegments, toLines } from "../src/talk/producer.js";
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
  const filler: string[] = [];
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
    if (u.pathname === "/talk/library") {
      filler.push(String(init!.body));
      return Response.json({ library: init!.body === "on" });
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
  return { app, server, pushed, synth, dir, filler };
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
    const kinds = items.map((i) => i.kind);
    // Opening, call, close, with music in both breaks and none after the close.
    expect(kinds.filter((k) => k === "talk").length).toBe(3);
    expect(kinds[0]).toBe("talk");
    expect(kinds.at(-1)).toBe("talk");
    // The fake brain only writes one short call, so music tops it up to the full 90 minutes.
    const songs = kinds.filter((k) => k === "music").length;
    expect(songs).toBeGreaterThan(2);
  });

  it("plans enough calls to fill the slot when the music per break is fixed", () => {
    const show = { ...CALL_IN_SHOW, durationMinutes: 60, segments: 3, songsPerBreak: 1 };
    // (3600 - 150) / (270 + 210) = 7.2
    expect(plannedSegments(show, 210)).toBe(7);
    expect(plannedSegments({ ...show, durationMinutes: 30 }, 210)).toBe(3);
    expect(plannedSegments({ ...show, musicBreaks: false }, 210)).toBe(13);
    expect(plannedSegments({ ...show, songsPerBreak: null }, 210)).toBe(3);
    expect(plannedSegments({ ...show, durationMinutes: 180, musicBreaks: false }, 210)).toBe(20);
  });

  it("spreads music across the breaks so the episode runs its full length", () => {
    const show = { ...CALL_IN_SHOW, durationMinutes: 60, songsPerBreak: 1 };
    // 40 minutes of talk in 5 parts: 4 breaks need 20 min of songs (6 at 200 s).
    expect(musicPlan(show, [300, 600, 600, 600, 300], 200)).toEqual([2, 2, 1, 1, 0]);
    // Plenty of talk: just the one song per break.
    expect(musicPlan(show, [600, 900, 900, 900, 300], 200)).toEqual([1, 1, 1, 1, 0]);
    expect(musicPlan({ ...show, musicBreaks: false }, [300, 300], 200)).toEqual([0, 0]);
  });

  it("gives every caller a voice of their own that fits them, and never stretches chatterbox voices", () => {
    const show = { ...CALL_IN_SHOW, host: { ...CALL_IN_SHOW.host, voiceEngine: "chatterbox" as const, voice: "am_fenrir" }, guest: { ...CALL_IN_SHOW.guest!, voiceEngine: "chatterbox" as const, voice: "af_sky" } };
    const casting = new Casting(show, { engine: "chatterbox", voice: "", speed: 1, delivery: "natural" }, languagePack("en"), () => 0);
    casting.castCallers([{ gender: "female" }, { gender: "male" }, { gender: "female" }, { gender: null }]);
    const line = (role: "caller") => ({ role, name: "x", text: "hi" });
    const voices = [0, 1, 2, 3].map((i) => casting.for(line("caller"), i));
    expect(new Set(voices.map((v) => v.choice.voice)).size).toBe(4);
    expect(voices.map((v) => v.choice.voice)).not.toContain("am_fenrir");
    expect(voices.map((v) => v.choice.voice)).not.toContain("af_sky");
    expect(voices[0]!.choice.voice).toMatch(/^[ab]f_/);
    expect(voices[1]!.choice.voice).toMatch(/^[ab]m_/);
    expect(voices[2]!.choice.voice).toMatch(/^[ab]f_/);
    expect(voices.every((v) => v.speed === 1 && v.choice.engine === "chatterbox")).toBe(true);
  });

  it("picks a guest voice of the other gender to the host when none is set", () => {
    const casting = new Casting(CALL_IN_SHOW, { engine: "chatterbox", voice: "am_michael", speed: 1, delivery: "natural" }, languagePack("en"));
    expect(casting.for({ role: "host", name: "Remy", text: "" }, 0).choice.voice).toBe("am_michael");
    expect(casting.for({ role: "guest", name: "June", text: "" }, 0).choice.voice).toMatch(/^[ab]f_/);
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

  it("keeps to AI music, never the library, while guests can listen", async () => {
    const t = await talkStation({ brain: true });
    t.app.settings.update({ access: { visibility: "accounts", guests: true } });
    const list = t.app.aiSongs.createPlaylist("June", "en", ["pop"]);
    t.app.aiSongs.addSongs(list.id, [{ genre: "pop", title: "Made Up", caption: "", lyrics: "", bpm: null, keyScale: null, instrumental: true }]);
    const song = t.app.aiSongs.songs(list.id)[0]!;
    t.app.aiSongs.update(song.id, { status: "ready", file: "/data/aimusic/made-up.mp3", duration: 180 });
    t.app.aiSongs.goLive(list.id);

    const id = t.app.producer.enqueue({ ...CALL_IN_SHOW, durationMinutes: 10 });
    await t.app.producer.idle();
    expect(t.app.talk.airNow(id)).toBe(true);
    for (let i = 0; i < 30 && t.pushed.length < 4; i++) {
      await t.app.talk.tick();
      await new Promise((r) => setTimeout(r, 5));
    }
    // Playout is told to stop filling gaps from the library.
    expect(t.filler).toContain("off");
    const music = t.pushed.filter((p) => /djarr_kind="track"/.test(p.body));
    expect(music.length).toBeGreaterThan(0);
    expect(music.every((p) => p.body.endsWith(":/data/aimusic/made-up.mp3"))).toBe(true);
    expect(t.pushed.some((p) => p.body.includes("/music/"))).toBe(false);

    // On air it shows with its AI cover, not library art.
    const djarrId = /djarr_id="([^"]+)"/.exec(music[0]!.body)![1];
    await t.server.inject({ method: "POST", url: "/internal/on-air", payload: { djarr_id: djarrId, djarr_channel: "talk" } });
    expect(t.app.onAir.currentTalk).toMatchObject({ kind: "track", title: "Made Up", trackId: null, aiSongId: song.id });

    // Guests off again: library music comes back.
    t.app.settings.update({ access: { guests: false } });
    (t.app.talk as any).fillerSent = null;
    await t.app.talk.tick();
    expect(t.filler.at(-1)).toBe("on");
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

describe("pausing new episodes", () => {
  const slotAt = (minutesFromNow: number) => {
    const at = new Date(Date.now() + minutesFromNow * 60_000);
    return { days: [at.getUTCDay()], start: `${String(at.getUTCHours()).padStart(2, "0")}:${String(at.getUTCMinutes()).padStart(2, "0")}`, showId: CALL_IN_SHOW.id };
  };

  it("makes nothing for the schedule while paused, and picks back up when switched on", async () => {
    const t = await talkStation({ brain: true });
    t.app.settings.update({ talk: { makeEpisodes: false, schedule: [slotAt(120)] } });
    t.app.talk.produceAhead();
    await t.app.producer.idle();
    expect(t.app.episodes.list()).toHaveLength(0);
    expect(t.synth).toHaveLength(0);
    t.app.settings.update({ talk: { makeEpisodes: true } });
    t.app.talk.produceAhead();
    await t.app.producer.idle();
    expect(t.app.episodes.list()).toHaveLength(1);
  });

  it("drops a scheduled episode that's half made, but finishes one you asked for", async () => {
    const t = await talkStation({ brain: true });
    t.app.settings.update({ talk: { schedule: [slotAt(120)] } });
    const manual = t.app.producer.enqueue(CALL_IN_SHOW);
    t.app.talk.produceAhead();
    // Pause as soon as the scheduled one starts recording.
    const slot = () => t.app.episodes.list().find((e) => e.slotKey);
    for (let i = 0; i < 500 && slot()?.status !== "rendering"; i++) await new Promise((r) => setTimeout(r, 2));
    expect(slot()?.status).toBe("rendering");
    t.app.settings.update({ talk: { makeEpisodes: false } });
    await t.app.producer.idle();
    expect(t.app.episodes.get(manual)!.status).toBe("ready");
    expect(slot()).toBeUndefined();
  });

  it("airs an episode of that show you already have when its slot comes up", async () => {
    const t = await talkStation({ brain: true });
    const old = t.app.producer.enqueue(CALL_IN_SHOW);
    await t.app.producer.idle();
    t.app.settings.update({ talk: { makeEpisodes: false, reruns: false, schedule: [slotAt(-1)] } });
    await t.app.talk.tick();
    expect(t.app.episodes.list()).toHaveLength(1);
    expect(t.app.talk.nowAiring()?.episodeId).toBe(old);
    expect(t.pushed[0]!.url).toBe("/talk/now");
  });
});
