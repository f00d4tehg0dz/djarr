import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { JellyfinSource } from "../src/library/sources/jellyfin.js";
import { PlexSource } from "../src/library/sources/plex.js";
import { SubsonicSource } from "../src/library/sources/subsonic.js";
import { playablePath, syncSource } from "../src/library/sources/index.js";
import { TrackRepo } from "../src/library/tracks.js";
import { BudgetedBrain, tokensUsedToday } from "../src/brain/budget.js";

type Route = (url: URL, headers: Record<string, string>) => unknown;
function fakeServer(route: Route) {
  const seen: { url: URL; headers: Record<string, string> }[] = [];
  const fetchImpl = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    seen.push({ url, headers });
    const body = route(url, headers);
    return body === undefined ? new Response("nope", { status: 404 }) : Response.json(body);
  }) as typeof fetch;
  return { fetchImpl, seen };
}

describe("Navidrome / Subsonic", () => {
  it("pages through search3 with token auth and builds stream URLs", async () => {
    const songs = Array.from({ length: 3 }, (_, i) => ({ id: `s${i}`, title: `Song ${i}`, artist: "A", year: 2001, duration: 180 }));
    const { fetchImpl, seen } = fakeServer((url) => {
      const offset = Number(url.searchParams.get("songOffset"));
      return { "subsonic-response": { status: "ok", searchResult3: { song: songs.slice(offset, offset + 2) } } };
    });
    const src = new SubsonicSource({ url: "http://nd:4533/", user: "dj", password: "pw" }, fetchImpl, 2);
    const out = [];
    for await (const t of src.list()) out.push(t);
    expect(out.map((t) => t.id)).toEqual(["s0", "s1", "s2"]);
    const q = seen[0]!.url.searchParams;
    expect(q.get("u")).toBe("dj");
    expect(q.get("p")).toBeNull(); // password never sent
    expect(q.get("t")).toMatch(/^[0-9a-f]{32}$/);
    expect(src.streamUrl("s1")).toMatch(/^http:\/\/nd:4533\/rest\/stream\?u=dj&t=[0-9a-f]{32}&s=[0-9a-f]+&v=1\.16\.1&c=djarr&f=json&id=s1$/);
  });

  it("reports Subsonic errors", async () => {
    const { fetchImpl } = fakeServer(() => ({ "subsonic-response": { status: "failed", error: { message: "Wrong username or password" } } }));
    await expect(new SubsonicSource({ url: "http://nd", user: "x", password: "y" }, fetchImpl).ping()).rejects.toThrow(/Wrong username/);
  });
});

describe("Jellyfin", () => {
  it("lists audio items and converts ticks to seconds", async () => {
    const { fetchImpl, seen } = fakeServer(() => ({
      Items: [{ Id: "j1", Name: "Track", Artists: ["Band"], Album: "LP", Genres: ["Jazz", "Soul"], ProductionYear: 1970, RunTimeTicks: 1_800_000_000 }],
    }));
    const src = new JellyfinSource({ url: "http://jf:8096", apiKey: "k" }, fetchImpl);
    const out = [];
    for await (const t of src.list()) out.push(t);
    expect(out[0]).toEqual({ id: "j1", title: "Track", artist: "Band", album: "LP", genre: "Jazz, Soul", year: 1970, duration: 180 });
    expect(seen[0]!.url.searchParams.get("IncludeItemTypes")).toBe("Audio");
    expect(seen[0]!.headers.authorization).toContain('Token="k"');
    expect(src.streamUrl("j1")).toBe("http://jf:8096/Audio/j1/stream?static=true&api_key=k");
  });
});

describe("Plex", () => {
  it("finds music sections, lists tracks and streams by part key", async () => {
    const { fetchImpl } = fakeServer((url) => {
      if (url.pathname === "/library/sections") return { MediaContainer: { Directory: [{ key: "3", type: "artist" }, { key: "1", type: "movie" }] } };
      if (url.pathname === "/library/sections/3/all") {
        return {
          MediaContainer: {
            Metadata: [{ ratingKey: "77", title: "Halcyon", grandparentTitle: "Orbital", parentTitle: "Brown", parentYear: 1993, duration: 600000, Genre: [{ tag: "Electronic" }], Media: [{ Part: [{ key: "/library/parts/9/file.flac" }] }] }],
          },
        };
      }
      return undefined;
    });
    const src = new PlexSource({ url: "http://plex:32400", token: "tok" }, fetchImpl);
    const db = openDb(":memory:");
    const result = await syncSource(db, src);
    expect(result).toMatchObject({ source: "plex", seen: 1, added: 1 });
    const track = new TrackRepo(db).all()[0]!;
    expect(track).toMatchObject({ title: "Halcyon", artist: "Orbital", year: 1993, duration: 600, source: "plex" });
    expect(playablePath(track.path, [src])).toBe("http://plex:32400/library/parts/9/file.flac?X-Plex-Token=tok");
  });
});

describe("sync", () => {
  it("keeps the catalogue when the server is down and marks removed tracks missing", async () => {
    let items = [{ Id: "a", Name: "A" }, { Id: "b", Name: "B" }];
    let down = false;
    const { fetchImpl } = fakeServer(() => (down ? undefined : { Items: items }));
    const src = new JellyfinSource({ url: "http://jf", apiKey: "k" }, fetchImpl);
    const db = openDb(":memory:");
    const repo = new TrackRepo(db);
    await syncSource(db, src);
    expect(repo.count()).toBe(2);
    down = true;
    expect((await syncSource(db, src)).error).toBeTruthy();
    expect(repo.count()).toBe(2);
    down = false;
    items = [{ Id: "a", Name: "A" }];
    expect((await syncSource(db, src)).missing).toBe(1);
    expect(repo.countsBySource()).toEqual({ jellyfin: 1 });
  });

  it("refuses to play from a server that was switched off", () => {
    expect(() => playablePath("plex:1|/x", [])).toThrow(/not configured/);
    expect(playablePath("/music/a.mp3", [])).toBe("/music/a.mp3");
  });
});

describe("token budget", () => {
  it("counts usage and stops calling the brain once the cap is hit", async () => {
    const db = openDb(":memory:");
    let calls = 0;
    const inner = { id: "x", complete: async () => { calls++; return "x".repeat(400); } };
    const brain = new BudgetedBrain(inner, db, () => 150);
    await brain.complete([{ role: "user", content: "y".repeat(400) }]);
    expect(tokensUsedToday(db)).toBe(200);
    await expect(brain.complete([{ role: "user", content: "hi" }])).rejects.toThrow(/budget/);
    expect(calls).toBe(1);
  });
});
