import { vi } from "vitest";
import { Settings as SettingsSchema } from "../../controller/src/settings.js";
import type { Settings, Station } from "../src/api";

/** A full settings object, straight from the controller's schema, so the fixtures never drift. */
export function settings(patch: Record<string, unknown> = {}): Settings {
  return SettingsSchema.parse({ setupComplete: true, ...patch }) as unknown as Settings;
}

export function station(patch: Partial<Station> = {}): Station {
  return {
    name: "Test FM",
    tagline: "Always on",
    language: "en",
    dj: "Nova",
    show: null,
    streamUrl: "http://radio.test/stream/radio",
    shareUrl: "http://radio.test",
    requestsEnabled: true,
    visibility: "unlisted",
    requiresPassword: false,
    setupComplete: true,
    plan: "Self-hosted",
    languages: [{ code: "en", name: "English" }],
    talk: { enabled: false },
    ai: { enabled: false },
    ...patch,
  } as Station;
}

type Handler = (body: any, req: { method: string; url: URL; headers: Headers }) => unknown;
export interface Call {
  method: string;
  path: string;
  body: any;
  auth: string | null;
}

/**
 * A stand-in for the controller: routes are "METHOD /path" (query ignored).
 * A handler returning a Response is sent as is; anything else becomes JSON.
 */
export function backend(routes: Record<string, Handler | unknown>) {
  const calls: Call[] = [];
  const fetchMock = vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, "http://radio.test");
    const method = (init.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers);
    const body = typeof init.body === "string" && init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, path: url.pathname, body, auth: headers.get("authorization") });
    const key = `${method} ${url.pathname}`;
    if (!(key in routes)) return new Response(JSON.stringify({ error: `no route ${key}` }), { status: 404 });
    const r = routes[key];
    const out = typeof r === "function" ? await (r as Handler)(body, { method, url, headers }) : r;
    return out instanceof Response ? out : new Response(JSON.stringify(out), { headers: { "content-type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, routes: routes as Record<string, unknown> };
}

/** Server-sent events the test can push. */
export class FakeEventSource {
  static last: FakeEventSource | null = null;
  listeners = new Map<string, ((e: MessageEvent) => void)[]>();
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeEventSource.last = this;
  }
  addEventListener(type: string, fn: (e: MessageEvent) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  emit(type: string, data: unknown) {
    for (const fn of this.listeners.get(type) ?? []) fn(new MessageEvent(type, { data: JSON.stringify(data) }));
  }
  close() {}
}

export function browserStubs() {
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal(
    "MediaMetadata",
    class {
      constructor(public init: unknown) {}
    },
  );
  Object.defineProperty(navigator, "mediaSession", { value: { metadata: null }, configurable: true });
  const played: string[] = [];
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
    played.push(this.src);
    return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
  return { played };
}

export function onAir(title: string, patch: Record<string, unknown> = {}) {
  return { kind: "track", title, artist: "", trackId: 1, script: null, requestId: null, startedAt: new Date().toISOString(), host: null, show: null, ...patch };
}
