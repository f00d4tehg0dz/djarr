import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { HIT_THRESHOLD, hitsFirst, localScores, normArtist, normTitle, onlineScores } from "../src/library/hits.js";

describe("hits scoring", () => {
  it("normalises titles and artists for matching", () => {
    expect(normTitle("Last Resort (Remastered 2020)")).toBe("last resort");
    expect(normTitle("Numb - 2023 Remaster")).toBe("numb");
    expect(normTitle("Don't Stop Me Now feat. Someone")).toBe("dont stop me now");
    expect(normArtist("The Killers")).toBe("killers");
    expect(normArtist("Calvin Harris feat. Ellie Goulding")).toBe("calvin harris");
  });

  it("scores from the library alone: repeats and best-ofs up, remixes and skits down", () => {
    const rows = [
      { id: 1, title: "Big Song", artist: "Band", album: "Album One" },
      { id: 2, title: "Big Song", artist: "Band", album: "Greatest Hits" },
      { id: 3, title: "Album Track", artist: "Band", album: "Album One" },
      { id: 4, title: "Big Song (Club Remix)", artist: "Band", album: "Remixes" },
      { id: 5, title: "Interlude", artist: "Band", album: "Album One" },
    ];
    const s = localScores(rows);
    // Big Song made the best-of, so it's a hit on its original album too.
    expect(s.get(1)!).toBeGreaterThanOrEqual(HIT_THRESHOLD);
    expect(s.get(2)!).toBeCloseTo(0.85, 2);
    expect(s.get(3)!).toBeLessThan(HIT_THRESHOLD);
    expect(s.get(4)!).toBeLessThan(0.1);
    expect(s.get(5)!).toBeLessThan(0.1);
  });

  it("doesn't call a song a hit just because a deluxe edition repeats it", () => {
    const s = localScores([
      { id: 1, title: "Song", artist: "Band", album: "Album" },
      { id: 2, title: "Song", artist: "Band", album: "Album (Deluxe Edition)" },
      { id: 3, title: "Other", artist: "Band", album: "Live and Loud" },
      { id: 4, title: "Other", artist: "Band", album: "Collection" },
    ]);
    expect(s.get(1)!).toBeLessThan(HIT_THRESHOLD);
    expect(s.get(4)!).toBeLessThan(HIT_THRESHOLD);
  });

  it("ranks by an artist's most-played songs", () => {
    const rows = [
      { id: 1, title: "Last Resort", artist: "Papa Roach", album: "Infest" },
      { id: 2, title: "Deep Cut", artist: "Papa Roach", album: "Infest" },
      { id: 3, title: "Between Angels and Insects", artist: "Papa Roach", album: "Infest" },
    ];
    const s = onlineScores(rows, ["Last Resort", "Scars", "Between Angels and Insects"]);
    expect(s.get(1)).toBe(1);
    expect(s.get(3)!).toBeGreaterThan(HIT_THRESHOLD);
    expect(s.get(2)!).toBeLessThan(HIT_THRESHOLD);
  });

  it("plays mostly hits but keeps deep cuts in the mix", () => {
    const pool = [
      ...Array.from({ length: 5 }, (_, i) => ({ id: i, hit: 0.9 })),
      ...Array.from({ length: 5 }, (_, i) => ({ id: 10 + i, hit: 0.4 })),
      { id: 99, hit: 0.05 },
    ];
    expect(hitsFirst(pool, 75, () => 0.1).every((t) => t.hit >= HIT_THRESHOLD)).toBe(true);
    const deep = hitsFirst(pool, 75, () => 0.9);
    expect(deep.every((t) => t.hit < HIT_THRESHOLD)).toBe(true);
    expect(deep.some((t) => t.id === 99)).toBe(false); // never the remixes
    expect(hitsFirst(pool, 0)).toBe(pool);
  });
});

describe("hits lookups", () => {
  const servers: { close(): Promise<unknown> }[] = [];
  afterEach(async () => {
    while (servers.length) await servers.pop()!.close();
  });

  it("finds each artist's top songs and marks them", async () => {
    const dir = mkdtempSync(join(tmpdir(), "djarr-hits-"));
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      const u = new URL(String(url));
      calls.push(u.host + u.pathname);
      if (u.host === "musicbrainz.org" && calls.filter((c) => c.startsWith("musicbrainz")).length === 1) return new Response("slow down", { status: 503 });
      if (u.host === "musicbrainz.org" && u.pathname === "/ws/2/artist/mbid-1")
        return Response.json({ genres: [{ name: "Rap Rock", count: 3 }, { name: "Nu Metal", count: 9 }, { name: "alternative metal", count: 5 }] });
      if (u.host === "musicbrainz.org") return Response.json({ artists: [{ id: "mbid-1", name: "Papa Roach", score: 100 }] });
      if (u.pathname.startsWith("/1/popularity/top-recordings-for-artist/mbid-1"))
        return Response.json([
          { recording_name: "Scars", total_listen_count: 500 },
          { recording_name: "Last Resort", total_listen_count: 9000 },
        ]);
      return Response.json({ length: 0 });
    }) as typeof fetch;
    const config = loadConfig({ ADMIN_PASSWORD: "pw", DATA_DIR: dir, CLIPS_DIR: join(dir, "c"), MUSIC_DIR: join(dir, "m"), LOG_LEVEL: "silent", DJ_ENABLED: "false" });
    const { app, server } = await buildApp(config, { dbFile: ":memory:", fetchImpl, seed: { brain: { provider: "none" } } });
    servers.push(server);
    (app.hits as unknown as { deps: { gapMs: number } }).deps.gapMs = 0;
    const insert = app.db.prepare("INSERT INTO tracks (path, title, artist, album, mtime) VALUES (?, ?, ?, ?, 0)");
    insert.run("/m/1.mp3", "Last Resort", "Papa Roach", "Infest");
    insert.run("/m/2.mp3", "Dead Cell", "Papa Roach", "Infest");
    insert.run("/m/3.mp3", "Scars", "Papa Roach", "Getting Away with Murder");

    await app.hits.refresh();
    const hit = (title: string) => app.tracks.all().find((t) => t.title === title)!.hit!;
    expect(hit("Last Resort")).toBe(1);
    expect(hit("Scars")).toBeGreaterThan(HIT_THRESHOLD);
    expect(hit("Dead Cell")).toBeLessThan(HIT_THRESHOLD);
    // The first MusicBrainz call was rate limited (503) and retried.
    expect(calls).toEqual([
      "musicbrainz.org/ws/2/artist/",
      "musicbrainz.org/ws/2/artist/",
      "musicbrainz.org/ws/2/artist/mbid-1",
      "api.listenbrainz.org/1/popularity/top-recordings-for-artist/mbid-1",
    ]);
    // Genres come along for the station filters, most voted first.
    expect(app.hits.genresOf()("Papa Roach")).toEqual(["nu metal", "alternative metal", "rap rock"]);

    // Cached: a second run makes no lookups.
    await app.hits.refresh();
    expect(calls).toHaveLength(4);
    const status = (await server.inject({ url: "/api/admin/hits", headers: { authorization: "Bearer pw" } })).json();
    expect(status).toMatchObject({ artists: 1, checked: 1, found: 1, hits: 2 });
  });

  it("keeps looking up genres when ListenBrainz asks for a token, and says so", async () => {
    const dir = mkdtempSync(join(tmpdir(), "djarr-hits-"));
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      const u = new URL(String(url));
      calls.push(u.host + u.pathname);
      if (u.host === "musicbrainz.org" && /\/ws\/2\/artist\/mbid-/.test(u.pathname)) return Response.json({ genres: [{ name: "pop", count: 4 }] });
      if (u.host === "musicbrainz.org") {
        const name = /artist:"([^"]+)"/.exec(u.searchParams.get("query") ?? "")![1]!;
        return Response.json({ artists: [{ id: `mbid-${name}`, name, score: 100 }] });
      }
      return new Response("unauthorized", { status: 401 });
    }) as typeof fetch;
    const config = loadConfig({ ADMIN_PASSWORD: "pw", DATA_DIR: dir, CLIPS_DIR: join(dir, "c"), MUSIC_DIR: join(dir, "m"), LOG_LEVEL: "silent", DJ_ENABLED: "false" });
    const { app, server } = await buildApp(config, { dbFile: ":memory:", fetchImpl, seed: { brain: { provider: "none" } } });
    servers.push(server);
    (app.hits as unknown as { deps: { gapMs: number } }).deps.gapMs = 0;
    const insert = app.db.prepare("INSERT INTO tracks (path, title, artist, album, mtime) VALUES (?, ?, ?, ?, 0)");
    for (const a of ["ABBA", "Madonna", "Cher"]) insert.run(`/m/${a}.mp3`, "Song", a, "Album");

    await app.hits.refresh();
    // One ListenBrainz call, then it stops asking but finishes the genres.
    expect(calls.filter((c) => c.startsWith("api.listenbrainz")).length).toBe(1);
    expect(["ABBA", "Madonna", "Cher"].map((a) => app.hits.genresOf()(a))).toEqual([["pop"], ["pop"], ["pop"]]);
    expect(app.hits.status().lastError).toMatch(/token/);
    // Still due for the hits once a token is set.
    calls.length = 0;
    await app.hits.refresh();
    expect(calls.some((c) => c.startsWith("api.listenbrainz"))).toBe(true);
  });
});
