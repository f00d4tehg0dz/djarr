import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { artKey, imageType } from "../src/library/art.js";
import { pickForStation, stationPool } from "../src/stations/loop.js";
import { describeError } from "../src/talk/producer.js";
import type { Track } from "../src/library/tracks.js";

const apps: { close: () => Promise<unknown> }[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);

function track(id: number, over: Partial<Track> = {}): Track {
  return { id, path: `/music/${id}.mp3`, title: `Song ${id}`, artist: `Artist ${id}`, album: "", genre: "", year: null, duration: 200, bpm: null, source: "local", ...over };
}

async function setup(fetchImpl: typeof fetch, seed: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "djarr-"));
  const config = loadConfig({ ADMIN_PASSWORD: "pw", DATA_DIR: dir, MUSIC_DIR: join(dir, "music"), CLIPS_DIR: join(dir, "clips"), LOG_LEVEL: "silent", DJ_ENABLED: "false" });
  const { app, server } = await buildApp(config, { dbFile: ":memory:", fetchImpl, seed: { brain: { provider: "none" }, ...seed } });
  apps.push(server);
  return { app, server, dir };
}

describe("music station filters", () => {
  const lib = [
    track(1, { genre: "Jazz", year: 1959, artist: "Miles Davis" }),
    track(2, { genre: "Acid Jazz", year: 1994, artist: "Jamiroquai" }),
    track(3, { genre: "Rock", year: 1985, artist: "Dire Straits" }),
    track(4, { genre: "Synthpop", year: 1983, artist: "New Order" }),
    track(5, { genre: "Rock", year: null, artist: "Unknown Band" }),
  ];

  it("matches genre, artist and decade, and empty filters match everything", () => {
    expect(stationPool(lib, { genres: ["jazz"], artists: [], decades: [] }).map((t) => t.id)).toEqual([1, 2]);
    expect(stationPool(lib, { genres: [], artists: [], decades: [1980] }).map((t) => t.id)).toEqual([3, 4]);
    expect(stationPool(lib, { genres: ["rock"], artists: [], decades: [1980] }).map((t) => t.id)).toEqual([3]);
    expect(stationPool(lib, { genres: [], artists: ["miles"], decades: [] }).map((t) => t.id)).toEqual([1]);
    expect(stationPool(lib, { genres: [], artists: [], decades: [] })).toHaveLength(5);
  });

  it("goes by the artist's real genres when a tag lumps pop and rock together", () => {
    const tagged = [
      track(1, { genre: "Pop/Rock", artist: "Guns N' Roses" }),
      track(2, { genre: "Pop/Rock", artist: "Madonna" }),
      track(3, { genre: "Rock; Pop", artist: "Green Day" }),
      track(4, { genre: "Pop/Rock", artist: "Nobody Knows" }),
      track(5, { genre: "Synthpop", artist: "New Order" }),
    ];
    const mb: Record<string, string[]> = {
      "Guns N' Roses": ["hard rock", "heavy metal", "rock"],
      Madonna: ["pop", "dance-pop", "synth-pop"],
      "Green Day": ["punk rock", "pop punk", "alternative rock"],
      "New Order": ["synth-pop", "new wave", "alternative dance"],
    };
    const genresOf = (a: string) => mb[a];
    const ids = (g: string) => stationPool(tagged, { genres: [g], artists: [], decades: [] }, genresOf).map((t) => t.id);
    // Unknown artists fall back to the tag, loosely.
    expect(ids("pop")).toEqual([2, 4, 5]);
    expect(ids("rock")).toEqual([1, 3, 4]);
    // Without any MusicBrainz data it behaves like before.
    expect(stationPool(tagged, { genres: ["pop"], artists: [], decades: [] }).map((t) => t.id)).toEqual([1, 2, 3, 4, 5]);
  });

  it("gives every artist a fair turn, however many songs they have", () => {
    const pool = [...Array.from({ length: 90 }, (_, i) => track(i + 1, { artist: "Big Catalogue" })), ...Array.from({ length: 10 }, (_, i) => track(100 + i, { artist: `Band ${i}` }))];
    let big = 0;
    for (let n = 0; n < 1100; n++) if (pickForStation(pool, [], [])!.artist === "Big Catalogue") big++;
    // 11 artists: about 1 in 11, not 90 in 100.
    expect(big).toBeLessThan(200);
  });

  it("doesn't repeat recent songs or the last artist when it has a choice", () => {
    const pool = Array.from({ length: 12 }, (_, i) => track(i + 1, { artist: i < 6 ? "Same" : `A${i}` }));
    for (let n = 0; n < 50; n++) {
      const pick = pickForStation(pool, [7, 8, 9], ["Same"])!;
      expect([7, 8, 9]).not.toContain(pick.id);
      expect(pick.artist).not.toBe("Same");
    }
    expect(pickForStation([], [], [])).toBeNull();
    // A one-song station still plays.
    expect(pickForStation([track(1)], [1], ["Artist 1"])!.id).toBe(1);
  });
});

describe("music stations end to end", () => {
  it("feeds an enabled slot, starts it, stops a removed one, and logs what plays", async () => {
    const state: Record<number, { on: boolean; queue: string[] }> = {};
    for (let i = 1; i <= 6; i++) state[i] = { on: false, queue: [] };
    state[3]!.on = true; // left running from before
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const m = /\/station\/(\d)\/(\w+)$/.exec(String(url));
      if (!m) return new Response("nope", { status: 404 });
      const s = state[Number(m[1])]!;
      if (m[2] === "state") return Response.json({ on: s.on, length: s.queue.length });
      if (m[2] === "start") s.on = true;
      if (m[2] === "stop") (s.on = false), (s.queue = []);
      if (m[2] === "queue") s.queue.push(String(init!.body));
      return Response.json({ ok: true });
    }) as typeof fetch;
    const { app, server } = await setup(fetchImpl, {
      stations: [{ slot: 1, name: "Jazz Lounge", description: "Late-night jazz", genres: ["jazz"] }],
    });
    const insert = app.db.prepare("INSERT INTO tracks (path, title, artist, album, genre, mtime) VALUES (?, ?, ?, ?, ?, 0)");
    insert.run("/music/a.mp3", "So What", "Miles Davis", "Kind of Blue", "jazz");
    insert.run("/music/b.mp3", "Take Five", "Dave Brubeck", "Time Out", "jazz");
    insert.run("/music/c.mp3", "Smells Like Teen Spirit", "Nirvana", "Nevermind", "grunge");

    await app.stations.tick();
    await app.stations.tick();
    expect(state[1]!.on).toBe(true);
    expect(state[1]!.queue).toHaveLength(2);
    expect(state[1]!.queue.every((q) => /djarr_track="\d+".*\/music\/[ab]\.mp3$/.test(q))).toBe(true);
    expect(new Set(state[1]!.queue).size).toBe(2); // two different songs
    expect(state[3]!.on).toBe(false);

    // The player sees the station and what's on it.
    const station = (await server.inject({ url: "/api/station" })).json();
    expect(station.stations).toEqual([{ slot: 1, name: "Jazz Lounge", description: "Late-night jazz", streamUrl: "http://localhost:8080/stream/station-1" }]);
    const id = /djarr_track="(\d+)"/.exec(state[1]!.queue[0]!)![1];
    await server.inject({ method: "POST", url: "/internal/on-air", payload: { djarr_channel: "station-1", djarr_track: id, filename: "/music/x.mp3" } });
    const now = (await server.inject({ url: "/api/stations/now-playing" })).json();
    expect(now.items[0]).toMatchObject({ slot: 1, onAir: { kind: "track", trackId: Number(id) } });
    expect(["Kind of Blue", "Time Out"]).toContain(now.items[0].onAir.album);
    const hist = (await server.inject({ url: "/api/stations/1/history" })).json();
    expect(hist.items[0]).toMatchObject({ trackId: Number(id) });
    // The main station's history is separate.
    expect((await server.inject({ url: "/api/history" })).json().items).toEqual([]);

    // Switched off: the slot stops.
    app.settings.update({ stations: [] });
    await app.stations.tick();
    expect(state[1]!.on).toBe(false);
  });

  it("refuses two stations on the same slot", async () => {
    const { app } = await setup((async () => new Response("", { status: 404 })) as unknown as typeof fetch);
    expect(() => app.settings.update({ stations: [{ slot: 2, name: "A" }, { slot: 2, name: "B" }] as never })).toThrow();
  });

  it("previews how many songs a station would have", async () => {
    const { app, server } = await setup((async () => new Response("", { status: 404 })) as unknown as typeof fetch);
    const insert = app.db.prepare("INSERT INTO tracks (path, title, artist, genre, year, mtime) VALUES (?, ?, ?, ?, ?, 0)");
    insert.run("/m/1.mp3", "A", "X", "House", 1992);
    insert.run("/m/2.mp3", "B", "Y", "Deep House; Garage", 1998);
    insert.run("/m/3.mp3", "C", "Z", "Rock", 1992);
    const auth = { authorization: `Basic ${Buffer.from("admin:pw").toString("base64")}` };
    const r = await server.inject({ method: "POST", url: "/api/admin/stations/preview", headers: auth, payload: { genres: ["house"], decades: [1990] } });
    expect(r.json().count).toBe(2);
    const g = await server.inject({ url: "/api/admin/library/genres", headers: auth });
    expect(g.json().items[0]).toEqual({ genre: "house", count: 1 });
    expect(g.json().items.map((x: { genre: string }) => x.genre)).toEqual(expect.arrayContaining(["deep house", "garage", "rock"]));
  });
});

describe("album art", () => {
  it("sniffs image types and shares one cache entry per album", () => {
    expect(imageType(JPEG)).toBe("image/jpeg");
    expect(imageType(Buffer.from("hello world!"))).toBeNull();
    const a = artKey({ id: 1, artist: "Miles Davis", album: "Kind of Blue" });
    expect(artKey({ id: 2, artist: "miles davis ", album: "KIND OF BLUE" })).toBe(a);
    expect(artKey({ id: 3, artist: "Miles Davis", album: "" })).toBe("t3");
  });

  it("uses a cover next to the file, then the Cover Art Archive, and remembers misses", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      const u = String(url);
      calls.push(u);
      if (u.startsWith("https://musicbrainz.org/ws/2/release/")) {
        return Response.json({ releases: [{ id: "low", score: 40 }, { id: "mbid-1", score: 100 }] });
      }
      if (u === "https://coverartarchive.org/release/mbid-1/front-500") return new Response(JPEG);
      if (u.startsWith("https://musicbrainz.org/")) return Response.json({ recordings: [] });
      return new Response("nope", { status: 404 });
    }) as typeof fetch;
    const { app, server, dir } = await setup(fetchImpl);
    (app.art as unknown as { deps: { onlineGapMs: number } }).deps.onlineGapMs = 0;
    const albumDir = join(dir, "music", "Kind of Blue");
    mkdirSync(albumDir, { recursive: true });
    writeFileSync(join(albumDir, "01 So What.mp3"), "not really an mp3");
    writeFileSync(join(albumDir, "Folder.JPG"), JPEG);
    const insert = app.db.prepare("INSERT INTO tracks (path, title, artist, album, mtime) VALUES (?, ?, ?, ?, 0)");
    const local = Number(insert.run(join(albumDir, "01 So What.mp3"), "So What", "Miles Davis", "Kind of Blue").lastInsertRowid);
    const online = Number(insert.run("/elsewhere/x.mp3", "Money for Nothing", "Dire Straits", "Brothers in Arms").lastInsertRowid);
    const nothing = Number(insert.run("/elsewhere/y.mp3", "Mystery", "Nobody", "").lastInsertRowid);

    const r1 = await server.inject({ url: `/api/art/${local}` });
    expect(r1.statusCode).toBe(200);
    expect(r1.headers["content-type"]).toBe("image/jpeg");
    expect(calls).toEqual([]); // found on disk, no lookups

    const r2 = await server.inject({ url: `/api/art/${online}` });
    expect(r2.statusCode).toBe(200);
    expect(calls.some((c) => c.includes("musicbrainz.org/ws/2/release/") && decodeURIComponent(c).includes('release:"Brothers in Arms" AND artist:"Dire Straits"'))).toBe(true);
    expect(calls).not.toContain("https://coverartarchive.org/release/low/front-500");

    expect((await server.inject({ url: `/api/art/${nothing}` })).statusCode).toBe(404);
    const before = calls.length;
    expect((await server.inject({ url: `/api/art/${nothing}` })).statusCode).toBe(404);
    expect(calls.length).toBe(before); // the miss is cached

    // Turned off: no online lookups at all.
    app.settings.update({ art: { online: false } });
    const off = Number(insert.run("/elsewhere/z.mp3", "Other", "Someone", "Some Album").lastInsertRowid);
    const n = calls.length;
    expect((await server.inject({ url: `/api/art/${off}` })).statusCode).toBe(404);
    expect(calls.length).toBe(n);
  });

  it("asks the media server for its cover", async () => {
    const fetchImpl = (async (url: string) =>
      String(url).includes("/rest/getCoverArt") ? new Response(JPEG) : new Response("nope", { status: 404 })) as typeof fetch;
    const { app, server } = await setup(fetchImpl, {
      sources: { navidrome: { enabled: true, url: "http://navi:4533", user: "u", password: "p" } },
      art: { online: false },
    });
    const id = Number(
      app.db.prepare("INSERT INTO tracks (path, title, artist, album, mtime, source) VALUES ('navidrome:abc', 'T', 'A', 'B', 0, 'navidrome')").run().lastInsertRowid,
    );
    const r = await server.inject({ url: `/api/art/${id}` });
    expect(r.statusCode).toBe(200);
  });
});

describe("talk errors", () => {
  it("says which service couldn't be reached and why", () => {
    const err = Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED", address: "192.168.50.80", port: 30068 } });
    expect(describeError(err, "the brain")).toBe("Couldn't reach the brain at 192.168.50.80:30068: connection refused. Check its address in the console.");
    const dns = Object.assign(new Error("fetch failed"), { cause: { code: "ENOTFOUND", hostname: "ollama" } });
    expect(describeError(dns, "the brain")).toContain("at ollama: unknown host name");
    expect(describeError(new Error("The brain didn't return a usable episode plan."), "the brain")).toBe("The brain didn't return a usable episode plan.");
  });
});
