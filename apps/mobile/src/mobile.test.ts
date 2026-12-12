import { describe, expect, it } from "vitest";
import { channelsFor, connect, unlock } from "./connect";
import { parseStationLink, streamUrlFor } from "./link";
import { StationStore, stationId } from "./stations";

describe("parseStationLink", () => {
  it("reads the console's djarr://add links", () => {
    expect(parseStationLink("djarr://add?url=https%3A%2F%2Fradio.example.com&key=abc")).toEqual({ url: "https://radio.example.com", key: "abc" });
    expect(parseStationLink("djarr://add?url=http%3A%2F%2F192.168.1.20%3A8480")).toEqual({ url: "http://192.168.1.20:8480", key: null });
    expect(parseStationLink("djarr://add")).toBeNull();
  });

  it("accepts player links, stream links and bare hosts", () => {
    expect(parseStationLink("https://radio.example.com/?key=k1")).toEqual({ url: "https://radio.example.com", key: "k1" });
    expect(parseStationLink("https://radio.example.com/stream/radio?key=k2")).toEqual({ url: "https://radio.example.com", key: "k2" });
    expect(parseStationLink("radio.example.com")).toEqual({ url: "http://radio.example.com", key: null });
    expect(parseStationLink("192.168.1.20:8480/listen.m3u")).toEqual({ url: "http://192.168.1.20:8480", key: null });
    expect(parseStationLink("https://example.com/djarr/")).toEqual({ url: "https://example.com/djarr", key: null });
    expect(parseStationLink("")).toBeNull();
    expect(parseStationLink("ftp://nope")).toBeNull();
  });
});

describe("streamUrlFor", () => {
  const reported = { streamUrl: "https://radio.example.com/stream/radio", shareUrl: "https://radio.example.com" };
  it("uses the address the listener used when the stream is on the station's own host", () => {
    expect(streamUrlFor({ url: "http://192.168.1.20:8480", key: null }, reported)).toBe("http://192.168.1.20:8480/stream/radio");
    expect(streamUrlFor({ url: "https://radio.example.com", key: "a b" }, reported)).toBe("https://radio.example.com/stream/radio?key=a%20b");
  });
  it("keeps a stream hosted elsewhere", () => {
    const cdn = { streamUrl: "https://cdn.example.net/live.mp3", shareUrl: "https://radio.example.com" };
    expect(streamUrlFor({ url: "http://10.0.0.2", key: null }, cdn)).toBe("https://cdn.example.net/live.mp3");
  });
});

describe("StationStore", () => {
  function memory() {
    const m = new Map<string, string>();
    return { getItem: async (k: string) => m.get(k) ?? null, setItem: async (k: string, v: string) => void m.set(k, v) };
  }

  it("saves, updates and removes stations, newest first", async () => {
    const store = new StationStore(memory());
    await store.save({ url: "https://a.example", key: null }, "A FM");
    await store.save({ url: "https://b.example", key: "k" }, "B FM");
    expect((await store.list()).map((s) => s.name)).toEqual(["B FM", "A FM"]);
    // Re-adding keeps the key unless a new one is given.
    await store.save({ url: "https://b.example", key: null }, "B Radio");
    const b = await store.get(stationId("https://b.example"));
    expect(b).toMatchObject({ name: "B Radio", key: "k" });
    await store.remove(b!.id);
    expect((await store.list()).map((s) => s.name)).toEqual(["A FM"]);
  });

  it("survives corrupt storage", async () => {
    const kv = memory();
    await kv.setItem("djarr.stations.v1", "{not json");
    expect(await new StationStore(kv).list()).toEqual([]);
  });
});

describe("connect", () => {
  const station = { name: "Test FM", tagline: "", language: "en", dj: "Nova", show: null, streamUrl: "http://x/stream/radio", shareUrl: "http://x", requestsEnabled: true };
  function server(opts: { private: boolean; goodKey?: string }) {
    return (async (url: string, init?: RequestInit) => {
      const u = String(url);
      const key = (init?.headers as Record<string, string> | undefined)?.["x-djarr-key"];
      if (u.endsWith("/api/station")) return Response.json({ ...station, requiresPassword: opts.private });
      if (u.endsWith("/api/auth")) {
        const body = JSON.parse(String(init!.body));
        return body.password === "letmein" ? Response.json({ ok: true, key: opts.goodKey }) : Response.json({ error: "wrong password" }, { status: 401 });
      }
      if (u.endsWith("/api/now-playing")) {
        return opts.private && key !== opts.goodKey ? Response.json({ error: "locked" }, { status: 401 }) : Response.json({ onAir: null });
      }
      return new Response("<html>", { status: 200 });
    }) as typeof fetch;
  }

  it("connects to an open station", async () => {
    expect(await connect({ url: "http://x", key: null }, server({ private: false }))).toMatchObject({ status: "ok" });
  });

  it("asks for the password when a private station's key is missing or revoked", async () => {
    const f = server({ private: true, goodKey: "good" });
    expect(await connect({ url: "http://x", key: null }, f)).toMatchObject({ status: "needs-password" });
    expect(await connect({ url: "http://x", key: "old" }, f)).toMatchObject({ status: "needs-password", ref: { key: null } });
    expect(await connect({ url: "http://x", key: "good" }, f)).toMatchObject({ status: "ok" });
    expect(await unlock({ url: "http://x", key: null }, "letmein", f)).toEqual({ url: "http://x", key: "good" });
    expect(await unlock({ url: "http://x", key: null }, "nope", f)).toBeNull();
  });

  it("signs in with an account, or lets a guest in, on stations that say who you are", async () => {
    const f = (async (url: string, init?: RequestInit) => {
      const u = String(url);
      const key = (init?.headers as Record<string, string> | undefined)?.["x-djarr-key"];
      if (u.endsWith("/api/station")) {
        return Response.json({ ...station, requiresPassword: true, signIn: "account", guests: true, you: key === "u1.tok" ? "full" : "guest", talk: { enabled: true, name: "T", streamUrl: "http://x/stream/talk" } });
      }
      if (u.endsWith("/api/login")) {
        const body = JSON.parse(String(init!.body));
        return body.username === "sam" && body.password === "secret1" ? Response.json({ ok: true, key: "u1.tok" }) : Response.json({ error: "no" }, { status: 401 });
      }
      return new Response("nope", { status: 404 });
    }) as typeof fetch;
    const r = await connect({ url: "http://x", key: null }, f);
    expect(r).toMatchObject({ status: "needs-password", info: { signIn: "account", guests: true } });
    expect(await connect({ url: "http://x", key: "revoked" }, f)).toMatchObject({ status: "needs-password", ref: { key: null } });
    expect(await unlock({ url: "http://x", key: null }, "secret1", f, "sam")).toEqual({ url: "http://x", key: "u1.tok" });
    expect(await unlock({ url: "http://x", key: null }, "wrong", f, "sam")).toBeNull();
    expect(await connect({ url: "http://x", key: "u1.tok" }, f)).toMatchObject({ status: "ok" });
    if (r.status !== "needs-password") throw new Error("expected sign-in");
    expect(channelsFor(r.info, true)).toEqual(["talk"]);
    expect(channelsFor(r.info, false)).toEqual(["radio", "talk"]);
  });

  it("explains when the address isn't a djarr station", async () => {
    const notDjarr = (async () => new Response("<html>hello</html>")) as unknown as typeof fetch;
    expect(await connect({ url: "http://x", key: null }, notDjarr)).toEqual({ status: "error", message: "That doesn't look like a djarr station." });
    const down = (async () => {
      throw new TypeError("network");
    }) as unknown as typeof fetch;
    expect(await connect({ url: "http://x", key: null }, down)).toMatchObject({ status: "error" });
  });
});
