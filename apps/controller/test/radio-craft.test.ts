import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { languagePack } from "../src/i18n.js";
import { StationAudio } from "../src/imaging.js";
import { NewsService, newsTemplate, parseFeed, writeNews } from "../src/dj/news.js";
import { localWeekMinute, preferGenres, slotCovers, whoIsOnAir } from "../src/dj/schedule.js";
import { Settings } from "../src/settings.js";
import { templateScript } from "../src/dj/script.js";

const RSS = `<?xml version="1.0"?><rss version="2.0"><channel><title>Daily Wire &amp; Post</title>
<item><title><![CDATA[Council approves new <b>bike lanes</b>]]></title><pubDate>${new Date().toUTCString()}</pubDate></item>
<item><title>Storm warning for the coast &#8212; tonight</title></item>
<item><title>Old story</title><pubDate>Mon, 01 Jan 2001 00:00:00 GMT</pubDate></item>
</channel></rss>`;

const ATOM = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Atom Times</title>
<entry><title>Library opens late on Fridays</title><updated>${new Date().toISOString()}</updated></entry></feed>`;

describe("schedule", () => {
  // 2026-12-07 is a Monday.
  const monday10 = new Date("2026-12-07T10:30:00Z");

  it("reads day and minute in the station timezone", () => {
    expect(localWeekMinute(monday10, "UTC")).toEqual({ day: 1, minute: 630 });
    expect(localWeekMinute(monday10, "Asia/Tokyo")).toEqual({ day: 1, minute: 19 * 60 + 30 });
  });

  it("handles slots that run past midnight", () => {
    const late = { days: [5], start: "22:00", end: "02:00", personaId: "x", show: "" };
    expect(slotCovers(late, 5, 23 * 60)).toBe(5);
    expect(slotCovers(late, 6, 60)).toBe(5); // Saturday 01:00 belongs to Friday's show
    expect(slotCovers(late, 6, 3 * 60)).toBeNull();
    expect(slotCovers(late, 5, 60)).toBeNull(); // Friday 01:00 is Thursday's slot, not scheduled
  });

  it("puts the scheduled persona on air, and the default DJ otherwise", () => {
    const s = Settings.parse({
      dj: { name: "Nova", talkEvery: 2 },
      personas: [{ id: "max", name: "Max", style: "laid back", genres: ["jazz"], voiceEngine: "kokoro", voice: "am_adam" }],
      schedule: [{ days: [1], start: "09:00", end: "12:00", personaId: "max", show: "Morning Jazz" }],
    });
    const on = whoIsOnAir(s, monday10);
    expect(on).toMatchObject({ personaId: "max", name: "Max", show: "Morning Jazz", talkEvery: 2, genres: ["jazz"] });
    expect(on.voice).toMatchObject({ engine: "kokoro", voice: "am_adam" });
    expect(whoIsOnAir(s, new Date("2026-12-07T13:00:00Z"))).toMatchObject({ personaId: "default", name: "Nova", show: null });
  });

  it("gives listeners each DJ's bio, falling back to their style", () => {
    const s = Settings.parse({
      dj: { name: "Nova", style: "warm and witty" },
      personas: [{ id: "max", name: "Max", style: "laid back", bio: "Spins deep cuts after midnight" }],
      schedule: [{ days: [1], start: "09:00", end: "12:00", personaId: "max" }],
    });
    expect(whoIsOnAir(s, monday10).bio).toBe("Spins deep cuts after midnight");
    expect(whoIsOnAir(s, new Date("2026-12-07T13:00:00Z")).bio).toBe("warm and witty");
  });

  it("drops the old filler tagline so players show the DJ instead", () => {
    expect(Settings.parse({}).station.tagline).toBe("");
    expect(Settings.parse({ station: { tagline: "Music picked by a DJ who never sleeps" } }).station.tagline).toBe("");
    expect(Settings.parse({ station: { tagline: "Hits from the coast" } }).station.tagline).toBe("Hits from the coast");
  });

  it("leans towards a persona's genres only when there is enough to rotate", () => {
    const tracks = [{ genre: "Jazz" }, { genre: "acid jazz" }, { genre: "rock" }, { genre: "Jazz Fusion" }];
    expect(preferGenres(tracks, ["jazz"])).toHaveLength(3);
    expect(preferGenres(tracks, ["polka"])).toHaveLength(4);
    expect(preferGenres(tracks, [])).toHaveLength(4);
  });
});

describe("news", () => {
  it("parses RSS and Atom titles, decoding CDATA and entities", () => {
    const rss = parseFeed(RSS);
    expect(rss.map((h) => h.title)).toEqual(["Council approves new bike lanes", "Storm warning for the coast — tonight", "Old story"]);
    expect(rss[0]!.source).toBe("Daily Wire & Post");
    expect(parseFeed(ATOM)).toMatchObject([{ title: "Library opens late on Fridays", source: "Atom Times" }]);
  });

  it("drops stale headlines and interleaves sources", async () => {
    const fetchImpl = (async (url: string) => new Response(String(url).includes("atom") ? ATOM : RSS)) as typeof fetch;
    const news = new NewsService(fetchImpl);
    const got = await news.headlines(["https://a.example/rss", "https://b.example/atom"], 3);
    expect(got.map((h) => h.title)).toEqual([
      "Council approves new bike lanes",
      "Library opens late on Fridays",
      "Storm warning for the coast — tonight",
    ]);
  });

  it("falls back to reading titles with the source named", async () => {
    const h = parseFeed(RSS).slice(0, 2);
    expect(newsTemplate(h, languagePack("en"))).toBe(
      "Here are the headlines from Daily Wire & Post. Council approves new bike lanes. Storm warning for the coast — tonight.",
    );
    const out = await writeNews(h, languagePack("de"), null, { name: "Nova", station: "Test FM" });
    expect(out).toMatchObject({ by: "template" });
    expect(out.text.startsWith("Die Schlagzeilen, von Daily Wire & Post.")).toBe(true);
  });

  it("every language pack has the phrases the DJ needs", () => {
    for (const code of ["en", "es", "fr", "de", "it", "ja", "pt-br", "zh", "nl", "pl", "sv", "hi"]) {
      const p = languagePack(code);
      expect(p.code).toBe(code);
      for (const k of ["ident", "timeCheck", "backAnnounce", "intro", "request", "weather", "news", "showStart"] as const) {
        expect(p.phrases[k], `${code}.${k}`).toBeTruthy();
      }
      expect(Array.isArray(p.news)).toBe(true);
    }
  });

  it("opens a show in the template script", () => {
    const text = templateScript(
      {
        station: "Test FM", tagline: "", djName: "Max", style: "", maxWords: 40, localTime: "9:00", localDate: "", daypart: "morning",
        ident: true, timeCheck: false, weather: null, showStart: { show: "Morning Jazz" }, previous: null,
        next: { title: "So What", artist: "Miles Davis", album: "", genre: "", year: null }, request: null,
      },
      languagePack("en"),
    );
    expect(text).toBe("This is Morning Jazz, with me, Max. Here's So What by Miles Davis.");
  });
});

describe("station imaging", () => {
  it("lists jingles and WAV beds and never repeats a jingle back to back", async () => {
    const dir = mkdtempSync(join(tmpdir(), "djarr-img-"));
    mkdirSync(join(dir, "jingles"));
    mkdirSync(join(dir, "beds"));
    for (const f of ["id1.mp3", "id2.ogg", "notes.txt", ".hidden.mp3"]) writeFileSync(join(dir, "jingles", f), "x");
    for (const f of ["bed.wav", "bed.mp3"]) writeFileSync(join(dir, "beds", f), "x");
    const img = new StationAudio(dir, () => 0);
    const inv = await img.inventory();
    expect(inv.jingles.map((p) => p.split("/").pop())).toEqual(["id1.mp3", "id2.ogg"]);
    expect(inv.beds.map((p) => p.split("/").pop())).toEqual(["bed.wav"]);
    const a = await img.jingle();
    const b = await img.jingle();
    expect(a).not.toBe(b);
    expect(await new StationAudio(null).jingle()).toBeNull();
  });
});

const apps: { close: () => Promise<unknown> }[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

describe("radio craft in the DJ loop", () => {
  it("opens a scheduled show with a jingle and the host's voice, then reads the news over a bed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "djarr-"));
    mkdirSync(join(dir, "audio", "jingles"), { recursive: true });
    mkdirSync(join(dir, "audio", "beds"), { recursive: true });
    writeFileSync(join(dir, "audio", "jingles", "sweeper.mp3"), "x");
    writeFileSync(join(dir, "audio", "beds", "news-bed.wav"), "x");
    const pushed: string[] = [];
    const synth: any[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/queue") && init?.method === "POST") {
        pushed.push(String(init.body));
        return Response.json({ queued: true });
      }
      if (u.endsWith("/queue")) return Response.json({ length: 0 });
      if (u.endsWith("/synthesize")) {
        synth.push(JSON.parse(String(init!.body)));
        return new Response(new Uint8Array([82, 73, 70, 70]));
      }
      if (u.startsWith("https://news.example/")) return new Response(RSS);
      return new Response("nope", { status: 404 });
    }) as typeof fetch;
    const config = loadConfig({
      ADMIN_PASSWORD: "pw", DATA_DIR: dir, CLIPS_DIR: join(dir, "clips"), MUSIC_DIR: join(dir, "music"),
      STATION_AUDIO_DIR: join(dir, "audio"), LOG_LEVEL: "silent", DJ_ENABLED: "false",
    });
    const { app, server } = await buildApp(config, {
      dbFile: ":memory:",
      fetchImpl,
      seed: {
        station: { name: "Test FM" },
        brain: { provider: "none" },
        voice: { engine: "tone" },
        news: { enabled: true, feeds: ["https://news.example/rss"], maxHeadlines: 2 },
        personas: [{ id: "max", name: "Max", style: "laid back", genres: ["jazz"] }],
        // start == end: all day, every day
        schedule: [{ start: "00:00", end: "00:00", personaId: "max", show: "Jazz All Day" }],
      },
    });
    apps.push(server);
    const insert = app.db.prepare("INSERT INTO tracks (path, title, artist, genre, mtime) VALUES (?, ?, ?, ?, 0)");
    insert.run("/music/a.mp3", "So What", "Miles Davis", "jazz");
    insert.run("/music/b.mp3", "Take Five", "Dave Brubeck", "jazz");
    insert.run("/music/c.mp3", "Footprints", "Wayne Shorter", "jazz");
    insert.run("/music/d.mp3", "Smells Like Teen Spirit", "Nirvana", "grunge");

    await app.dj.prepareBlock();
    // First block of the day: no jingle before the very first show (nothing to hand over from).
    const kinds = pushed.map((p) => /djarr_kind="(\w+)"/.exec(p)![1]);
    expect(kinds).toEqual(["news", "voice", "track"]);
    expect(pushed[2]).toMatch(/:\/music\/[abc]\.mp3$/); // a jazz track, never Nirvana
    expect(synth[0].text).toContain("Daily Wire & Post");
    expect(synth[0].bed).toBe(join(dir, "audio", "beds", "news-bed.wav"));
    expect(synth[1].text).toContain("This is Jazz All Day, with me, Max.");

    // The show changes: a jingle and a handover from the default DJ.
    app.settings.update({ schedule: [] });
    pushed.length = 0;
    await app.dj.prepareBlock();
    expect(pushed.map((p) => /djarr_kind="(\w+)"/.exec(p)![1])).toEqual(["jingle", "voice", "track"]);
    expect(pushed[0]).toMatch(/liq_disable_autocue="true",liq_cross_duration="0.1":.*sweeper\.mp3$/);
    expect(synth.at(-1).text).toContain("with me, Nova");

    // Station API shows who's on air and the schedule.
    const res = await server.inject({ url: "/api/station" });
    expect(res.json()).toMatchObject({ dj: "Nova", djBio: "warm, upbeat, concise, a little witty", show: null });

    // On air: news is logged with its script and host.
    const id = /djarr_id="([^"]+)"/.exec(pushed[0]!)![1];
    const r = await server.inject({ method: "POST", url: "/internal/on-air", payload: { djarr_kind: "jingle", djarr_id: id } });
    expect(r.statusCode).toBe(200);
    expect(app.onAir.current).toMatchObject({ kind: "jingle", host: "Nova" });
  });
});

describe("queue look-ahead", () => {
  it("never picks a song that is queued but not yet on air", async () => {
    const dir = mkdtempSync(join(tmpdir(), "djarr-"));
    const pushed: string[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("/queue") && init?.method === "POST") {
        pushed.push(String(init.body));
        return Response.json({ queued: true });
      }
      return Response.json({ length: 0 });
    }) as typeof fetch;
    const config = loadConfig({ ADMIN_PASSWORD: "pw", DATA_DIR: dir, CLIPS_DIR: join(dir, "c"), MUSIC_DIR: join(dir, "m"), LOG_LEVEL: "silent", DJ_ENABLED: "false" });
    const { app, server } = await buildApp(config, { dbFile: ":memory:", fetchImpl, seed: { brain: { provider: "none" }, voice: { engine: "none" } } });
    apps.push(server);
    const insert = app.db.prepare("INSERT INTO tracks (path, title, artist, mtime) VALUES (?, ?, ?, 0)");
    for (let i = 1; i <= 4; i++) insert.run(`/music/${i}.mp3`, `Song ${i}`, `Band ${i}`);
    for (let i = 0; i < 4; i++) await app.dj.prepareBlock();
    const paths = pushed.map((p) => p.split(":").pop());
    expect(new Set(paths).size).toBe(4);
  });
});
