import type { App } from "./app.js";

export type CheckLevel = "ok" | "warn" | "bad" | "off";

export interface Check {
  id: string;
  name: string;
  level: CheckLevel;
  detail: string;
  /** What to do about it, when something's wrong. */
  fix?: string;
}

const host = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

async function reach(fetchImpl: typeof fetch, url: string, init: RequestInit = {}): Promise<{ ok: boolean; status: number; body: string; error?: string }> {
  try {
    const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(5000) });
    return { ok: res.ok, status: res.status, body: await res.text().catch(() => "") };
  } catch (err) {
    const e = err as Error & { cause?: { code?: string } };
    return { ok: false, status: 0, body: "", error: e.cause?.code ?? e.message };
  }
}

/**
 * The console's system check: each part of the station, whether it works,
 * and a plain hint when it doesn't. Every probe has a short timeout.
 */
export async function runChecks(app: App, fetchImpl: typeof fetch = fetch): Promise<Check[]> {
  const s = app.settings.get();
  const { config } = app;

  const brain = async (): Promise<Check> => {
    const b = s.brain;
    const name = "Brain";
    if (b.provider === "none") return { id: "brain", name, level: "warn", detail: "No brain: the DJ reads short templates and talk shows can't be made.", fix: "Pick a brain under Brain." };
    if (b.provider !== "ollama") return { id: "brain", name, level: "ok", detail: `${b.provider}, model ${b.model}. Use Test the brain to try a real reply.` };
    const base = b.baseUrl.replace(/\/$/, "");
    const r = await reach(fetchImpl, `${base}/api/tags`);
    if (!r.ok)
      return {
        id: "brain", name, level: "bad",
        detail: `Can't reach Ollama at ${host(base)}${r.error ? ` (${r.error})` : ` (answered ${r.status})`}.`,
        fix: "Check the Brain URL. From inside Docker, use the host's LAN address, not localhost.",
      };
    let models: string[] = [];
    try {
      models = ((JSON.parse(r.body) as { models?: { name: string }[] }).models ?? []).map((m) => m.name);
    } catch {
      // An odd reply: treat as no models.
    }
    const want = b.model.includes(":") ? b.model : `${b.model}:latest`;
    if (!models.includes(want) && !models.includes(b.model))
      return { id: "brain", name, level: "bad", detail: `Ollama is up but doesn't have ${b.model}.`, fix: `Run: ollama pull ${b.model}` };
    return { id: "brain", name, level: "ok", detail: `Ollama at ${host(base)} with ${b.model}.` };
  };

  const voice = async (): Promise<Check> => {
    const r = await reach(fetchImpl, `${config.VOICE_URL.replace(/\/$/, "")}/health`);
    return r.ok
      ? { id: "voice", name: "Voice", level: "ok", detail: "The voice service is up." }
      : { id: "voice", name: "Voice", level: "bad", detail: `Can't reach the voice service at ${host(config.VOICE_URL)}${r.error ? ` (${r.error})` : ""}.`, fix: "Check the voice container's logs." };
  };

  const chatterbox = async (): Promise<Check | null> => {
    const used = s.voice.engine === "chatterbox" || s.personas.some((p) => p.voiceEngine === "chatterbox") || s.talk.shows.some((t) => t.host.voiceEngine === "chatterbox" || t.guest?.voiceEngine === "chatterbox");
    if (!used) return null;
    const name = "Chatterbox voice";
    const r = await reach(fetchImpl, `${config.VOICE_URL.replace(/\/$/, "")}/engines`);
    let up: boolean | undefined;
    let device: string | undefined;
    let warning: string | undefined;
    try {
      const cb = (JSON.parse(r.body) as { chatterbox?: { reachable?: boolean; device?: string | null; warning?: string | null } }).chatterbox;
      up = cb?.reachable;
      device = cb?.device ?? undefined;
      warning = cb?.warning ?? undefined;
    } catch {
      up = undefined;
    }
    if (up) {
      // It was told to use a GPU and couldn't, so it's on the CPU: slow, and worth fixing.
      if (warning)
        return {
          id: "chatterbox",
          name,
          level: "warn",
          detail: `Chatterbox is up but on the CPU: ${warning}`,
          fix: "Pass the GPU in (devices: /dev/dri:/dev/dri for an Intel Arc) and restart the chatterbox container. Its log says what it can see at startup.",
        };
      if (device === "cpu")
        return {
          id: "chatterbox",
          name,
          level: "ok",
          detail: "Chatterbox is up, running on the CPU.",
          fix: "Have an Intel Arc card? Use the djarr-chatterbox-xpu image with /dev/dri passed in. NVIDIA? Use the chatterbox-nvidia profile.",
        };
      const on = device === "xpu" ? " on the Intel Arc GPU" : device === "cuda" ? " on the NVIDIA GPU" : "";
      return { id: "chatterbox", name, level: "ok", detail: `Chatterbox is up${on} and reading the links.` };
    }
    return {
      id: "chatterbox",
      name,
      level: "warn",
      detail: up === undefined ? "Couldn't ask the voice service about Chatterbox." : "Chatterbox isn't reachable, so Kokoro is reading its lines for now.",
      fix: "Start it with the chatterbox profile (or chatterbox-intel on an Arc GPU) and set CHATTERBOX_URL on the voice container. The first line takes a while: it downloads the models.",
    };
  };

  const playout = async (): Promise<Check[]> => {
    const r = await reach(fetchImpl, `${config.PLAYOUT_URL.replace(/\/$/, "")}/health`);
    if (!r.ok)
      return [{ id: "playout", name: "Playout", level: "bad", detail: `Can't reach playout at ${host(config.PLAYOUT_URL)}${r.error ? ` (${r.error})` : ""}.`, fix: "Check the playout container's logs." }];
    const out: Check[] = [{ id: "playout", name: "Playout", level: "ok", detail: "Playout is up and streaming." }];
    // Playout reports every song; silence from it means it can't reach us.
    const since = app.onAir.lastReportAt;
    const upFor = process.uptime();
    if (since === null && upFor > 600)
      out.push({
        id: "reports", name: "Now playing", level: "bad",
        detail: "Playout hasn't reported a single song since the controller started, so the player can't show what's on or the album art.",
        fix: "Give controller and playout the same INTERNAL_TOKEN, and set playout's CONTROLLER_URL to http://controller:8080. Playout's log says which one is wrong.",
      });
    else if (since !== null && Date.now() - since > 20 * 60_000)
      out.push({ id: "reports", name: "Now playing", level: "warn", detail: `No song change reported for ${Math.round((Date.now() - since) / 60_000)} minutes.`, fix: "Check playout's log for 'could not reach controller'." });
    else if (since !== null) out.push({ id: "reports", name: "Now playing", level: "ok", detail: "Playout is reporting songs." });
    return out;
  };

  const library = (): Check => {
    const n = app.tracks.count();
    return n > 0
      ? { id: "library", name: "Music library", level: "ok", detail: `${n.toLocaleString("en")} songs.` }
      : { id: "library", name: "Music library", level: "bad", detail: "The library is empty.", fix: "Add a folder or media server under Music, then Rescan." };
  };

  const talk = (): Check => {
    if (!s.talk.enabled) return { id: "talk", name: "Talk channel", level: "off", detail: "Switched off." };
    const eps = app.episodes.list(10);
    const ready = eps.filter((e) => e.status === "ready").length;
    const lastFailed = eps.find((e) => e.status === "failed");
    if (!ready && lastFailed) return { id: "talk", name: "Talk channel", level: "bad", detail: `No episode is ready. The last one failed: ${lastFailed.error ?? "unknown error"}`, fix: "Fix the cause above, then Make an episode under Talk shows." };
    if (!ready) return { id: "talk", name: "Talk channel", level: "warn", detail: "No episode is ready yet, so the channel plays music.", fix: "Make an episode under Talk shows." };
    const airing = app.talk.nowAiring();
    const paused = s.talk.makeEpisodes ? "" : " New episodes are paused.";
    return { id: "talk", name: "Talk channel", level: "ok", detail: `${ready} episode${ready === 1 ? "" : "s"} ready${airing ? `; on air: ${airing.title}` : ""}.${paused}` };
  };

  const music = async (): Promise<Check> => {
    if (!s.aiMusic.enabled) return { id: "aimusic", name: "AI music engine", level: "off", detail: "Switched off." };
    const online = await app.aiMusic.engine().health();
    return online
      ? { id: "aimusic", name: "AI music engine", level: "ok", detail: `Up at ${host(s.aiMusic.engine.url)}. Make a test song under AI music to be sure it can render.` }
      : { id: "aimusic", name: "AI music engine", level: "bad", detail: `Can't reach the engine at ${host(s.aiMusic.engine.url)}.`, fix: "Start it (compose profile aimusic or aimusic-intel) and check its logs; the first start downloads several GB of models." };
  };

  /** Which streams Icecast is actually serving, against the ones that should be on. */
  const streams = async (): Promise<Check> => {
    const name = "Streams";
    const r = await reach(fetchImpl, `${config.ICECAST_URL.replace(/\/$/, "")}/status-json.xsl`);
    if (!r.ok) return { id: "streams", name, level: "warn", detail: `Couldn't read Icecast's status at ${host(config.ICECAST_URL)}${r.error ? ` (${r.error})` : ""}.` };
    let live = new Set<string>();
    try {
      const src = (JSON.parse(r.body) as { icestats?: { source?: { listenurl?: string } | { listenurl?: string }[] } }).icestats?.source;
      const list = Array.isArray(src) ? src : src ? [src] : [];
      live = new Set(list.map((x) => (x.listenurl ?? "").split("/").pop() ?? "").filter(Boolean));
    } catch {
      // Unreadable: treat as nothing live.
    }
    const want: { mount: string; label: string }[] = [{ mount: config.STREAM_MOUNT, label: "the main station" }];
    if (s.talk.enabled) want.push({ mount: config.TALK_MOUNT, label: "talk" });
    if (s.aiMusic.enabled) want.push({ mount: config.AI_MOUNT, label: "AI music" });
    for (const st of s.stations.filter((x) => x.enabled)) want.push({ mount: `station-${st.slot}`, label: `“${st.name}”` });
    const missing = want.filter((w) => !live.has(w.mount));
    if (!missing.length) return { id: "streams", name, level: "ok", detail: `All ${want.length} stream${want.length === 1 ? " is" : "s are"} live.` };
    const stationMissing = missing.some((m) => m.mount.startsWith("station-"));
    return {
      id: "streams",
      name,
      level: "bad",
      detail: `Not live: ${missing.map((m) => `${m.label} (/stream/${m.mount})`).join(", ")}. ${live.size} stream${live.size === 1 ? " is" : "s are"} live.`,
      fix:
        `Icecast takes ${want.length} streams here, so ICECAST_MAX_SOURCES on the icecast container must be at least ${want.length} (10 covers everything). ` +
        (stationMissing ? "A station also stays off when none of your songs match its genres, artists or decades: check the song count under Stations." : "Check playout's log."),
    };
  };

  const [b, v, cb, p, m, st] = await Promise.all([brain(), voice(), chatterbox(), playout(), music(), streams()]);
  return [b, v, ...(cb ? [cb] : []), ...p, st, library(), talk(), m];
}
