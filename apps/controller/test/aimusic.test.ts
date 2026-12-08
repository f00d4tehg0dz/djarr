import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { blockAt, blockSchedule, inWindow, localEpochMinutes, playlistLabel, spokenGenre } from "../src/aimusic/channel.js";
import { coverArt, encodePng } from "../src/aimusic/cover.js";
import { inflateSync } from "node:zlib";
import { AceStepEngine, vocalLanguage } from "../src/aimusic/engine.js";
import { cleanLyrics, instrumentalPlan, templateSongs, toSongs } from "../src/aimusic/writer.js";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { Settings } from "../src/settings.js";

const apps: FastifyInstance[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

describe("AI music: writing", () => {
  it("keeps section tags and drops markdown in lyrics", () => {
    expect(cleanLyrics("**[Verse 1]**\nNeon *lights* on the bay 🌃\n\n\n[Chorus]\nWe run [softly]")).toBe(
      "[Verse 1]\nNeon lights on the bay\n\n[Chorus]\nWe run",
    );
  });

  it("parses brain replies and rejects thin ones", () => {
    const lyrics = "[Verse 1]\nCity lights are calling out my name tonight\n[Chorus]\nWe are golden";
    const songs = toSongs(
      {
        songs: [
          { title: "Golden Hour", caption: "bright synths, big chorus", bpm: 118, key: "C Major", lyrics },
          { title: "Too Short", caption: "pop", lyrics: "[Verse]\nhi" },
          { title: "", caption: "no title" },
          { title: "Night Drive", caption: "dreamy pop instrumental", bpm: 999 },
        ],
      },
      "pop",
      [false, false, false, true],
    );
    expect(songs.map((s) => s.title)).toEqual(["Golden Hour", "Night Drive"]);
    expect(songs[0]).toMatchObject({ caption: "pop, bright synths, big chorus", bpm: 118, keyScale: "C Major", instrumental: false });
    expect(songs[1]).toMatchObject({ lyrics: "[Instrumental]", bpm: null, instrumental: true });
    expect(toSongs("nonsense", "pop", [])).toEqual([]);
  });

  it("spreads instrumentals evenly and has template songs for no-brain stations", () => {
    expect(instrumentalPlan(10, 0.2).filter(Boolean)).toHaveLength(2);
    expect(instrumentalPlan(5, 0)).toEqual([false, false, false, false, false]);
    const t = templateSongs("hip-hop", 3, 0);
    expect(t).toHaveLength(3);
    expect(new Set(t.map((s) => s.title)).size).toBe(3);
    for (const s of t) expect(s.bpm).toBeGreaterThanOrEqual(80);
  });

  it("maps station languages to vocal languages", () => {
    expect(vocalLanguage("pt-br")).toBe("pt");
    expect(vocalLanguage("ja")).toBe("ja");
  });

  it("defaults to the five most popular genres and a 30 day rotation", () => {
    const s = Settings.parse({});
    expect(s.aiMusic).toMatchObject({ enabled: false, genres: ["pop", "hip-hop", "rock", "electronic", "r&b"], rotationDays: 30 });
  });
});

describe("AI music: cover art", () => {
  it("encodes a valid PNG", () => {
    const png = encodePng(2, 1, new Uint8Array([255, 0, 0, 0, 0, 255]));
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const idat = png.indexOf("IDAT");
    const len = png.readUInt32BE(idat - 4);
    expect([...inflateSync(png.subarray(idat + 4, idat + 4 + len))]).toEqual([0, 255, 0, 0, 0, 0, 255]);
  });

  it("draws the same cover for the same song, and different ones for different songs", () => {
    const a = coverArt("Golden Hour", "pop", 64);
    expect(coverArt("Golden Hour", "pop", 64).equals(a)).toBe(true);
    expect(coverArt("Golden Hour", "rock", 64).equals(a)).toBe(false);
    expect(coverArt("Night Drive", "pop", 64).equals(a)).toBe(false);
  });

  it("says genres the way a voice should", () => {
    expect(spokenGenre("r&b")).toBe("R and B");
    expect(spokenGenre("hip-hop")).toBe("hip hop");
  });
});

describe("AI music: time", () => {
  it("rotates genre blocks on the local clock", () => {
    const genres = ["pop", "rock", "jazz"];
    // 10:30 in Tokyo is 01:30 UTC.
    const at = new Date("2026-12-07T01:30:00Z");
    expect(localEpochMinutes(at, "Asia/Tokyo") - localEpochMinutes(at, "UTC")).toBe(540);
    const b = blockAt(genres, 60, "Asia/Tokyo", at);
    expect(b.endsAt.toISOString()).toBe("2026-12-07T02:00:00.000Z");
    const next = blockAt(genres, 60, "Asia/Tokyo", b.endsAt);
    expect(genres.indexOf(next.genre)).toBe((genres.indexOf(b.genre) + 1) % 3);
    const sched = blockSchedule(genres, 60, "Asia/Tokyo", at, 3);
    expect(sched).toHaveLength(4); // 01-02, 02-03, 03-04 and 04-05 (the window ends at 04:30)
    expect(sched[0]!.start.toISOString()).toBe("2026-12-07T01:00:00.000Z");
  });

  it("knows the nightly render window, across midnight too", () => {
    const at = (h: number) => new Date(`2026-12-07T${String(h).padStart(2, "0")}:15:00Z`);
    expect(inWindow({ start: "01:00", end: "06:00" }, "UTC", at(3))).toBe(true);
    expect(inWindow({ start: "01:00", end: "06:00" }, "UTC", at(12))).toBe(false);
    expect(inWindow({ start: "23:00", end: "05:00" }, "UTC", at(23))).toBe(true);
    expect(inWindow({ start: "23:00", end: "05:00" }, "UTC", at(2))).toBe(true);
    expect(inWindow({ start: "00:00", end: "00:00" }, "UTC", at(12))).toBe(true);
  });

  it("labels playlists by month in the station language", () => {
    expect(playlistLabel(new Date("2026-12-07T12:00:00Z"), "en-US", "UTC")).toBe("December 2026");
    expect(playlistLabel(new Date("2026-12-07T12:00:00Z"), "es-ES", "UTC")).toBe("Diciembre de 2026");
  });
});

/** A fake ACE-Step server: songs take two polls to finish. */
function fakeEngine() {
  const tasks = new Map<string, { polls: number; body: any }>();
  let n = 0;
  const handle = async (u: URL, init?: RequestInit): Promise<Response> => {
    if (u.pathname === "/health") return Response.json({ data: { status: "ok" }, code: 200 });
    if (u.pathname === "/release_task") {
      const id = `task-${++n}`;
      tasks.set(id, { polls: 0, body: JSON.parse(String(init!.body)) });
      return Response.json({ data: { task_id: id, status: "queued" }, code: 200, error: null });
    }
    if (u.pathname === "/query_result") {
      const ids = JSON.parse(String(init!.body)).task_id_list as string[];
      return Response.json({
        code: 200,
        error: null,
        data: ids.map((id) => {
          const t = tasks.get(id);
          if (!t) return { task_id: id, status: 2, error: "unknown task" };
          t.polls++;
          if (t.polls < 2) return { task_id: id, status: 0 };
          if (t.body.prompt.includes("FAIL")) return { task_id: id, status: 2, error: "out of memory" };
          return {
            task_id: id,
            status: 1,
            result: JSON.stringify([{ file: `/v1/audio?path=%2Ftmp%2F${id}.mp3`, status: 1, metas: { duration: t.body.audio_duration, bpm: t.body.bpm } }]),
          };
        }),
      });
    }
    if (u.pathname === "/v1/audio") return new Response(`MP3:${u.searchParams.get("path")}`);
    return new Response("nope", { status: 404 });
  };
  return { tasks, handle };
}

describe("AI music: engine client", () => {
  it("submits, polls and downloads with the API key", async () => {
    const engine = fakeEngine();
    const auth: (string | null)[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      auth.push(new Headers(init?.headers).get("authorization"));
      return engine.handle(new URL(url), init);
    }) as typeof fetch;
    const c = new AceStepEngine({ url: "http://acestep:8001/", apiKey: "k", model: "", thinking: true, steps: 8 }, fetchImpl);
    expect(await c.health()).toBe(true);
    const id = await c.submit({ caption: "pop", lyrics: "[Instrumental]", language: "en", seconds: 120, bpm: 500 });
    expect(engine.tasks.get(id)!.body).toMatchObject({ prompt: "pop", audio_duration: 120, bpm: 300, batch_size: 1, thinking: true, audio_format: "flac" });
    expect(await c.poll(id)).toEqual({ state: "running" });
    const done = await c.poll(id);
    expect(done).toEqual({ state: "done", file: `/v1/audio?path=%2Ftmp%2F${id}.mp3`, seconds: 120 });
    const bytes = await c.download((done as { file: string }).file);
    expect(new TextDecoder().decode(bytes)).toBe(`MP3:/tmp/${id}.mp3`);
    expect(auth.every((a) => a === "Bearer k")).toBe(true);
  });
});

async function aiStation(opts: { brain: boolean; now: { t: Date } }) {
  const dir = mkdtempSync(join(tmpdir(), "djarr-ai-"));
  const engine = fakeEngine();
  const pushed: string[] = [];
  const synth: any[] = [];
  let aiQueue = 0;
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const u = new URL(String(url));
    if (u.host === "acestep:8001") return engine.handle(u, init);
    if (u.pathname === "/ai/queue") {
      if (init?.method === "POST") {
        pushed.push(String(init.body));
        return Response.json({ queued: true });
      }
      return Response.json({ length: aiQueue });
    }
    if (u.pathname.endsWith("/queue")) return Response.json({ length: 5 });
    if (u.pathname === "/synthesize") {
      synth.push(JSON.parse(String(init!.body)));
      return new Response(new Uint8Array(44));
    }
    if (u.pathname === "/api/chat") {
      const req = JSON.parse(String(init!.body));
      const user = String(req.messages.at(-1).content);
      const genre = /Genre: ([^.]+)\./.exec(user)![1]!;
      const count = Number(/Write (\d+) songs/.exec(user)![1]);
      const songs = Array.from({ length: count }, (_, i) => ({
        title: `${genre} song ${Math.random().toString(36).slice(2, 7)}`,
        caption: i === 0 && genre === "rock" ? "FAIL loud guitars" : `${genre} sound`,
        bpm: 110,
        key: "A Minor",
        lyrics: "[Verse 1]\nWe built a city out of light and sound tonight\n[Chorus]\nAnd we sing it loud",
      }));
      return Response.json({ message: { content: JSON.stringify({ songs }) } });
    }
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
      station: { name: "Test FM", language: "es" },
      voice: { engine: "kokoro" },
      brain: opts.brain ? { provider: "ollama", baseUrl: "http://brain" } : { provider: "none" },
      aiMusic: { enabled: true, genres: ["pop", "rock"], songsPerGenre: 2, instrumentalShare: 0, rotationDays: 30, leadDays: 7, renderWindow: { start: "01:00", end: "06:00" } },
    },
  });
  // Drive the channel's clock and poll fast.
  const ch = app.aiMusic as any;
  ch.deps.now = () => opts.now.t;
  ch.deps.pollMs = 1;
  apps.push(server);
  return { app, server, engine, pushed, synth, dir, setQueue: (n: number) => (aiQueue = n) };
}

async function drain(app: any): Promise<string[]> {
  const steps: string[] = [];
  for (let i = 0; i < 50; i++) {
    const r = await app.aiMusic.step();
    steps.push(r);
    if (r === "idle" || r === "waiting") break;
  }
  return steps;
}

describe("AI music: channel", () => {
  it("writes, renders at night, goes live, queues by genre block and rotates after 30 days", async () => {
    const now = { t: new Date("2026-12-07T12:00:00Z") };
    const t = await aiStation({ brain: true, now });
    const { app } = t;

    await app.aiMusic.rotate();
    const first = app.aiSongs.byStatus("building")!;
    expect(first.label).toBe("Diciembre de 2026");

    // Midday: briefs are written, but nothing renders outside the window.
    expect(await drain(app)).toEqual(["wrote", "wrote", "waiting"]);
    expect(app.aiSongs.songs(first.id).map((s) => s.status)).toEqual(["brief", "brief", "brief", "brief"]);

    // 03:00: render. One rock song fails three times and is given up on.
    now.t = new Date("2026-12-08T03:00:00Z");
    const steps = await drain(app);
    expect(steps.filter((s) => s === "rendered")).toHaveLength(3);
    expect(steps.at(-1)).toBe("idle");
    const songs = app.aiSongs.songs(first.id);
    expect(songs.filter((s) => s.status === "ready")).toHaveLength(3);
    expect(songs.find((s) => s.status === "failed")).toMatchObject({ attempts: 3, error: "out of memory" });
    const ready = songs.find((s) => s.status === "ready")!;
    expect(readFileSync(ready.file!, "utf8")).toMatch(/^MP3:/);
    // Spanish station: Spanish vocals.
    expect([...t.engine.tasks.values()][0]!.body.vocal_language).toBe("es");

    // The first playlist goes live as soon as songs exist.
    await app.aiMusic.rotate();
    expect(app.aiSongs.playlist(first.id)!.status).toBe("live");

    // Queue: the block opens with a spoken line in the station language, then a song from the block's genre.
    const block = app.aiMusic.schedule(1)[0]!.genre;
    expect(await app.aiMusic.queueNext()).toBe(true);
    expect(t.synth[0].text).toBe(`Esto es Test FM AI. A continuación: ${spokenGenre(block)}, con canciones escritas e interpretadas por IA.`);
    expect(t.pushed[0]).toMatch(/djarr_kind="voice",djarr_channel="ai".*liq_disable_autocue="true"/);
    expect(t.pushed[1]).toContain('djarr_channel="ai"');
    // The intro is logged but doesn't replace the song on screen.
    await t.server.inject({ method: "POST", url: "/internal/on-air", payload: { djarr_channel: "ai", djarr_kind: "voice", title: "Test FM AI", artist: block } });
    expect(app.onAir.currentAi).toBeNull();
    // Same block: no second intro.
    await app.aiMusic.queueNext();
    expect(t.synth).toHaveLength(1);
    const id = /djarr_id="([^"]+)"/.exec(t.pushed[1]!)![1]!;
    const prepared = app.aiMusic.prepared.get(id)!;
    expect(prepared.song.genre).toBe(block);

    // Playout reports it on air.
    const res = await t.server.inject({ method: "POST", url: "/internal/on-air", payload: { djarr_channel: "ai", djarr_id: id, title: prepared.song.title } });
    expect(res.statusCode).toBe(200);
    const np = (await t.server.inject({ url: "/api/ai/now-playing" })).json();
    expect(np).toMatchObject({ onAir: { title: prepared.song.title, show: block }, song: { genre: block }, playlist: "Diciembre de 2026" });
    expect(np.song.lyrics).toContain("[Chorus]");
    expect(app.aiSongs.song(prepared.song.id)!.plays).toBe(1);
    const hist = (await t.server.inject({ url: "/api/ai/history" })).json();
    expect(hist.items[0]).toMatchObject({ title: prepared.song.title });
    expect(hist.items[1]).toMatchObject({ kind: "voice" });
    // Cover art: a PNG, drawn once and kept next to the song.
    expect(np.song.cover).toBe(`/api/ai/songs/${prepared.song.id}/cover.png`);
    const cover = await t.server.inject({ url: np.song.cover });
    expect(cover.headers["content-type"]).toBe("image/png");
    expect(cover.rawPayload.subarray(1, 4).toString()).toBe("PNG");
    expect(existsSync(prepared.song.file!.replace(/\.mp3$/, ".png"))).toBe(true);
    const station = (await t.server.inject({ url: "/api/station" })).json();
    expect(station.ai).toEqual({ enabled: true, name: "Test FM AI", streamUrl: "https://radio.example.com/stream/ai" });

    // Day 23: the next playlist starts (7 days ahead of the rotation), labelled for the month it airs.
    now.t = new Date("2026-12-31T12:00:00Z");
    await app.aiMusic.rotate();
    const second = app.aiSongs.byStatus("building")!;
    expect(second.label).toBe("Enero de 2027");
    now.t = new Date("2027-01-01T02:00:00Z");
    await drain(app);
    expect(app.aiMusic.complete(second)).toBe(true);
    // Still the old one until day 30.
    await app.aiMusic.rotate();
    expect(app.aiSongs.byStatus("live")!.id).toBe(first.id);
    now.t = new Date("2027-01-07T12:00:01Z");
    await app.aiMusic.rotate();
    expect(app.aiSongs.byStatus("live")!.id).toBe(second.id);
    expect(app.aiSongs.playlist(first.id)!.status).toBe("archived");

    // Admin view.
    const admin = (await t.server.inject({ url: "/api/admin/ai", headers: { authorization: "Bearer pw" } })).json();
    expect(admin.engine.online).toBe(true);
    expect(admin.playlists.map((p: any) => p.status)).toEqual(["live", "archived"]);
    expect(admin.playlists[0].counts.pop.ready).toBe(2);
  });

  it("deletes replaced playlists when the archive is off, and works without a brain", async () => {
    const now = { t: new Date("2026-12-07T02:00:00Z") };
    const t = await aiStation({ brain: false, now });
    t.app.settings.update({ aiMusic: { keepArchive: false } });
    await t.app.aiMusic.rotate();
    await drain(t.app);
    const first = t.app.aiSongs.byStatus("building")!;
    // Template instrumentals.
    expect(t.app.aiSongs.songs(first.id).every((s) => s.instrumental && s.lyrics === "[Instrumental]")).toBe(true);
    await t.app.aiMusic.rotate();
    const oldFile = t.app.aiSongs.songs(first.id, "ready")[0]!.file!;
    expect(existsSync(oldFile)).toBe(true);

    // Admin starts the next one early and puts it live by hand.
    const created = await t.server.inject({ method: "POST", url: "/api/admin/ai/playlists", headers: { authorization: "Bearer pw" } });
    expect(created.statusCode).toBe(201);
    const nextId = created.json().id;
    const early = await t.server.inject({ method: "POST", url: `/api/admin/ai/playlists/${nextId}/live`, headers: { authorization: "Bearer pw" } });
    expect(early.statusCode).toBe(409);
    await drain(t.app);
    const live = await t.server.inject({ method: "POST", url: `/api/admin/ai/playlists/${nextId}/live`, headers: { authorization: "Bearer pw" } });
    expect(live.statusCode).toBe(200);
    expect(t.app.aiSongs.playlist(first.id)).toBeUndefined();
    expect(existsSync(oldFile)).toBe(false);
    // The live playlist can't be deleted.
    const del = await t.server.inject({ method: "DELETE", url: `/api/admin/ai/playlists/${nextId}`, headers: { authorization: "Bearer pw" } });
    expect(del.statusCode).toBe(409);
  });

  it("adds a new genre to the live playlist without waiting for the rotation", async () => {
    const now = { t: new Date("2026-12-07T02:00:00Z") };
    const t = await aiStation({ brain: false, now });
    await t.app.aiMusic.rotate();
    await drain(t.app);
    await t.app.aiMusic.rotate();
    const live = t.app.aiSongs.byStatus("live")!;
    expect(t.app.aiMusic.complete(live)).toBe(true);
    t.app.settings.update({ aiMusic: { genres: ["pop", "rock", "jazz"] } });
    await t.app.aiMusic.rotate();
    expect(t.app.aiMusic.complete(t.app.aiSongs.playlist(live.id)!)).toBe(false);
    await drain(t.app);
    expect(t.app.aiSongs.counts(live.id).jazz).toMatchObject({ ready: 2 });
  });

  it("lets a playlist that is still being made follow genre changes", async () => {
    const now = { t: new Date("2026-12-07T12:00:00Z") };
    const t = await aiStation({ brain: false, now });
    await t.app.aiMusic.rotate();
    t.app.settings.update({ aiMusic: { genres: ["jazz", "lo-fi", "pop"] } });
    await t.app.aiMusic.rotate();
    expect(t.app.aiSongs.byStatus("building")!.genres).toEqual(["jazz", "lo-fi", "pop"]);
    expect(await drain(t.app)).toEqual(["wrote", "wrote", "wrote", "waiting"]);
  });

  it("waits when the engine is down, and renders by day when asked", async () => {
    const now = { t: new Date("2026-12-07T12:00:00Z") };
    const t = await aiStation({ brain: false, now });
    t.app.settings.update({ aiMusic: { engine: { url: "http://nowhere:1" } } });
    await t.app.aiMusic.rotate();
    await t.server.inject({ method: "POST", url: "/api/admin/ai/render-now", headers: { authorization: "Bearer pw" }, payload: { on: true } });
    expect(await drain(t.app)).toEqual(["wrote", "wrote", "waiting"]);
    expect(await t.app.aiMusic.step()).toBe("waiting");
    // Silence rather than library music when nothing is ready.
    expect(await t.app.aiMusic.queueNext()).toBe(false);
    expect(t.pushed).toEqual([]);
    // The engine URL is a setting the admin console masks nothing of; the key is masked.
    t.app.settings.update({ aiMusic: { engine: { apiKey: "secret" } } });
    expect(t.app.settings.redacted().aiMusic.engine.apiKey).toBe("********");
  });
});
