import { useEffect, useState } from "react";
import QRCode from "qrcode";
import type { AdminApi, Settings } from "../api";
import { Area, Check, Num, Select, Text } from "./fields";
import { HitsSection } from "./hits";
import { VoiceLibrary } from "./voices";
import { AccountsCard } from "./accounts";

export interface SectionProps {
  s: Settings;
  set: <K extends keyof Settings>(section: K, patch: Partial<Settings[K]>) => void;
  /** Replace a whole top-level value (for lists such as personas and schedule). */
  put: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
  admin: AdminApi;
  languages: { code: string; name: string }[];
  /** Save pending edits before an action that reads the saved settings. */
  saveFirst?: () => Promise<void>;
  /** Shown inside the first-run wizard: keep it to the essentials. */
  wizard?: boolean;
}

const PROVIDERS = [
  { value: "ollama", label: "Ollama (local)" },
  { value: "openai", label: "OpenAI-compatible (LM Studio, llama.cpp, vLLM, OpenRouter, OpenAI)" },
  { value: "anthropic", label: "Anthropic" },
  { value: "gemini", label: "Google Gemini" },
  { value: "hosted", label: "djarr hosted brain (coming later)" },
  { value: "none", label: "No brain (simple links only)" },
];
/** What to suggest in the Model box, and the tip under the test button. */
const MODEL_TIPS: Record<string, { placeholder: string; tip: string }> = {
  ollama: { placeholder: "qwen3:4b", tip: "Small models that work well: qwen3:4b, qwen3:1.7b, gemma3:4b." },
  openai: { placeholder: "model name", tip: "Use the model name your server lists." },
  anthropic: { placeholder: "claude-haiku-5-5", tip: "Haiku is plenty for radio links and costs the least. Newer Claude models pick their own creativity, so the temperature setting only affects older ones." },
  gemini: { placeholder: "gemini model name", tip: "Flash models are plenty for radio links." },
};

const DEFAULT_URLS: Record<string, string> = {
  ollama: "http://ollama:11434",
  openai: "https://api.openai.com/v1",
  anthropic: "",
  gemini: "",
};

const TIMEZONES: string[] = (() => {
  try {
    return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch {
    return [];
  }
})();

/** The browser's time zone, a better first guess than UTC. */
export function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function StationSection({ s, set, languages }: SectionProps) {
  const loc = s.station.location;
  return (
    <>
      <div className="grid2">
        <Text label="Station name" value={s.station.name} onChange={(name) => set("station", { name })} />
        <Text label="Tagline (optional)" value={s.station.tagline} placeholder={`Music picked by ${s.dj.name}`} hint="Leave empty and the player says who's picking the music." onChange={(tagline) => set("station", { tagline })} />
        <Select
          label="On-air language"
          value={s.station.language}
          onChange={(language) => set("station", { language })}
          options={languages.map((l) => ({ value: l.code, label: l.name }))}
        />
        <label className="field">
          <span>Time zone</span>
          <input list="djarr-timezones" value={s.station.timezone} placeholder="Europe/London" onChange={(e) => set("station", { timezone: e.target.value })} />
          <datalist id="djarr-timezones">
            {TIMEZONES.map((z) => <option key={z} value={z} />)}
          </datalist>
          <small className="muted">Used for time checks and the show schedules.</small>
        </label>
      </div>
      <Check
        label="Mention the weather"
        value={loc !== null}
        onChange={(on) => set("station", { location: on ? { label: "London", latitude: 51.51, longitude: -0.13 } : null })}
      />
      {loc && (
        <div className="grid2">
          <Text label="Place name (spoken on air)" value={loc.label} onChange={(label) => set("station", { location: { ...loc, label } })} />
          <div className="row">
            <Num label="Latitude" step={0.01} value={loc.latitude} onChange={(latitude) => set("station", { location: { ...loc, latitude } })} />
            <Num label="Longitude" step={0.01} value={loc.longitude} onChange={(longitude) => set("station", { location: { ...loc, longitude } })} />
          </div>
        </div>
      )}
    </>
  );
}

export function DjSection({ s, set }: SectionProps) {
  return (
    <>
      <div className="grid2">
        <Text label="DJ name" value={s.dj.name} onChange={(name) => set("dj", { name })} />
        <Num label="Talk before every Nth song" min={1} max={20} value={s.dj.talkEvery} onChange={(talkEvery) => set("dj", { talkEvery })} />
      </div>
      <Area label="Style (how the DJ talks on air)" value={s.dj.style} onChange={(style) => set("dj", { style })} />
      <Text label="Bio (shown to listeners)" value={s.dj.bio} placeholder={s.dj.style} hint="One line about them. Empty uses their style. Their voice is picked under Voice." onChange={(bio) => set("dj", { bio })} />
      <div className="grid2">
        <Num label="Most words per break" min={10} max={150} value={s.dj.maxWords} onChange={(maxWords) => set("dj", { maxWords })} />
        <div />
      </div>
      <Check label="Let the AI choose the next song (otherwise rotation)" value={s.dj.aiPicks} onChange={(aiPicks) => set("dj", { aiPicks })} />
    </>
  );
}

export function BrainSection({ s, set, admin, saveFirst }: SectionProps) {
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [usage, setUsage] = useState<{ tokensToday: number; dailyBudget: number } | null>(null);
  useEffect(() => void admin.usage().then(setUsage).catch(() => undefined), [admin]);
  const p = s.brain.provider;
  return (
    <>
      <Select
        label="Provider"
        value={p}
        options={PROVIDERS}
        onChange={(provider) =>
          set("brain", {
            provider,
            baseUrl: DEFAULT_URLS[provider] ?? s.brain.baseUrl,
            // A qwen model name means nothing to Anthropic and vice versa.
            ...(provider !== p && s.brain.model === MODEL_TIPS[p]?.placeholder ? { model: MODEL_TIPS[provider]?.placeholder ?? "" } : {}),
          })
        }
        hint={p === "hosted" ? "The hosted brain is planned as an optional subscription and isn't available yet." : undefined}
      />
      {p !== "none" && p !== "hosted" && (
        <>
          <div className="grid2">
            <Text label="Model" value={s.brain.model} onChange={(model) => set("brain", { model })} placeholder={MODEL_TIPS[p]?.placeholder} />
            {(p === "ollama" || p === "openai") && <Text label="Server URL" value={s.brain.baseUrl} onChange={(baseUrl) => set("brain", { baseUrl })} />}
            {p !== "ollama" && <Text label="API key" type="password" value={s.brain.apiKey} onChange={(apiKey) => set("brain", { apiKey })} />}
          </div>
          <details className="more">
            <summary>More settings</summary>
            <div className="grid2">
            <Num label="Creativity (temperature)" min={0} max={2} step={0.1} value={s.brain.temperature} onChange={(temperature) => set("brain", { temperature })} />
            <Num
              label="Daily token budget (0 = no limit)"
              min={0}
              step={1000}
              value={s.brain.dailyTokenBudget}
              onChange={(dailyTokenBudget) => set("brain", { dailyTokenBudget })}
              hint={usage ? `Used today: about ${usage.tokensToday.toLocaleString()} tokens. When the budget runs out, the music keeps going with simple links.` : undefined}
            />
            </div>
          </details>
          <div className="row">
            <button
              type="button"
              style={{ flex: "0 0 auto" }}
              onClick={async () => {
                setResult({ ok: true, text: "Asking…" });
                try {
                  await saveFirst?.();
                  const r = await admin.testBrain();
                  setResult(r.ok ? { ok: true, text: `Replied “${r.reply}” in ${r.ms} ms` } : { ok: false, text: r.error ?? "The brain didn't answer." });
                } catch (err) {
                  setResult({ ok: false, text: (err as Error).message });
                }
              }}
            >
              Test the brain
            </button>
            <span className={result?.ok ? "ok" : "bad"}>{result?.text}</span>
          </div>
          {MODEL_TIPS[p] && <small className="muted">{MODEL_TIPS[p].tip}</small>}
        </>
      )}
    </>
  );
}

export function VoiceSection({ s, set, admin }: SectionProps) {
  const engine = s.voice.engine;
  const fromLibrary = engine === "chatterbox" || engine === "kokoro";
  return (
    <>
      <div className="grid2">
        <Select
          label="Voice engine"
          value={engine}
          onChange={(next) => set("voice", { engine: next })}
          options={[
            { value: "chatterbox", label: "Chatterbox (most realistic)" },
            { value: "kokoro", label: "Kokoro (natural and light)" },
            { value: "piper", label: "Piper (lightest, most languages)" },
            { value: "none", label: "No talking" },
          ]}
          hint={engine === "chatterbox" ? "23 languages. Runs in its own container; falls back to Kokoro if that is down." : engine === "kokoro" ? "9 languages." : undefined}
        />
        {engine === "chatterbox" ? (
          <Select
            label="Delivery"
            value={s.voice.delivery ?? "natural"}
            onChange={(delivery) => set("voice", { delivery: delivery as Settings["voice"]["delivery"] })}
            options={[
              { value: "calm", label: "Calm (late night, easy listening)" },
              { value: "natural", label: "Natural" },
              { value: "lively", label: "Lively (more feeling, more acting)" },
            ]}
          />
        ) : engine === "piper" ? (
          <Text label="Voice (blank = default for the language)" value={s.voice.voice} onChange={(voice) => set("voice", { voice })} placeholder="en_US-lessac-medium" />
        ) : (
          <div />
        )}
        {engine !== "none" && (
          <label className="field range-field">
            <span>
              Speed <output>{s.voice.speed.toFixed(2)}×</output>
            </span>
            <input type="range" min={0.5} max={1.5} step={0.05} value={s.voice.speed} onChange={(e) => set("voice", { speed: Number(e.target.value) })} aria-label="Speed" />
          </label>
        )}
      </div>
      {fromLibrary && !s.voice.voice && <p className="muted">Using the default voice for the language. Pick one below to choose your own.</p>}
      {engine !== "none" && engine !== "tone" && <VoiceLibrary s={s} set={set} admin={admin} />}
    </>
  );
}

function SourceTest({ admin, name, cfg }: { admin: AdminApi; name: string; cfg: object }) {
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <div className="row" style={{ marginBottom: ".8rem" }}>
      <button
        type="button"
        style={{ flex: "0 0 auto" }}
        onClick={async () => {
          setMsg({ ok: true, text: "Connecting…" });
          try {
            const r = await admin.testSource(name, cfg);
            setMsg(r.ok ? { ok: true, text: "Connected" } : { ok: false, text: r.error ?? "Couldn't connect" });
          } catch (err) {
            setMsg({ ok: false, text: (err as Error).message });
          }
        }}
      >
        Test connection
      </button>
      <span className={msg?.ok ? "ok" : "bad"}>{msg?.text}</span>
    </div>
  );
}

export function MusicSection({ s, set, admin, wizard, saveFirst }: SectionProps) {
  const [lib, setLib] = useState<{ total: number; bySource: Record<string, number> } | null>(null);
  const [scanning, setScanning] = useState(false);
  useEffect(() => void admin.library().then(setLib).catch(() => undefined), [admin]);
  const src = s.sources;
  const setSrc = <K extends keyof Settings["sources"]>(k: K, patch: Partial<Settings["sources"][K]>) =>
    set("sources", { [k]: { ...src[k], ...patch } } as Partial<Settings["sources"]>);
  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>
        {lib ? `${lib.total} tracks: ${Object.entries(lib.bySource).map(([k, v]) => `${v} from ${k === "local" ? "your music folder" : k}`).join(", ") || "none yet"}.` : "…"}
        {" "}The music folder mounted at /music is always included.
      </p>

      <Check label="Navidrome (or another Subsonic server)" value={src.navidrome.enabled} onChange={(enabled) => setSrc("navidrome", { enabled })} />
      {src.navidrome.enabled && (
        <>
          <div className="grid2">
            <Text label="Server URL" value={src.navidrome.url} placeholder="http://navidrome:4533" onChange={(url) => setSrc("navidrome", { url })} />
            <Text label="User" value={src.navidrome.user} onChange={(user) => setSrc("navidrome", { user })} />
            <Text label="Password" type="password" value={src.navidrome.password} onChange={(password) => setSrc("navidrome", { password })} />
          </div>
          <SourceTest admin={admin} name="navidrome" cfg={src.navidrome} />
        </>
      )}

      <Check label="Jellyfin" value={src.jellyfin.enabled} onChange={(enabled) => setSrc("jellyfin", { enabled })} />
      {src.jellyfin.enabled && (
        <>
          <div className="grid2">
            <Text label="Server URL" value={src.jellyfin.url} placeholder="http://jellyfin:8096" onChange={(url) => setSrc("jellyfin", { url })} />
            <Text label="API key" type="password" value={src.jellyfin.apiKey} onChange={(apiKey) => setSrc("jellyfin", { apiKey })} hint="Dashboard → API Keys in Jellyfin." />
          </div>
          <SourceTest admin={admin} name="jellyfin" cfg={src.jellyfin} />
        </>
      )}

      <Check label="Plex" value={src.plex.enabled} onChange={(enabled) => setSrc("plex", { enabled })} />
      {src.plex.enabled && (
        <>
          <div className="grid2">
            <Text label="Server URL" value={src.plex.url} placeholder="http://plex:32400" onChange={(url) => setSrc("plex", { url })} />
            <Text label="Plex token" type="password" value={src.plex.token} onChange={(token) => setSrc("plex", { token })} hint="Your X-Plex-Token." />
          </div>
          <SourceTest admin={admin} name="plex" cfg={src.plex} />
        </>
      )}

      <button
        type="button"
        disabled={scanning}
        onClick={async () => {
          setScanning(true);
          try {
            await saveFirst?.();
            setLib(await admin.rescan());
          } finally {
            setScanning(false);
          }
        }}
      >
        {scanning ? "Scanning…" : "Rescan library now"}
      </button>
      <small className="muted" style={{ display: "block", marginTop: ".4rem" }}>Libraries are rescanned every hour by themselves.</small>
      {!wizard && <HitsSection s={s} set={set} admin={admin} />}
    </>
  );
}

export function AccessSection({ s, set, admin }: SectionProps) {
  const [share, setShare] = useState<Awaited<ReturnType<AdminApi["share"]>> | null>(null);
  const [qr, setQr] = useState("");
  useEffect(() => {
    admin
      .share()
      .then(async (sh) => {
        setShare(sh);
        setQr(await QRCode.toDataURL(sh.playerUrl, { margin: 1, width: 320 }));
      })
      .catch(() => undefined);
  }, [admin, s.access.visibility]);
  return (
    <>
      <Select
        label="Who can listen"
        value={s.access.visibility}
        onChange={(visibility) => set("access", { visibility: visibility as Settings["access"]["visibility"] })}
        options={[
          { value: "unlisted", label: "Anyone with the link" },
          { value: "public", label: "Public (anyone, and listed in station directories later)" },
          { value: "private", label: "Private: listeners need a password" },
          { value: "accounts", label: "Accounts: listeners sign in with their own account" },
        ]}
      />
      {s.access.visibility === "private" && (
        <Text label="Listener password" type="password" value={s.access.listenerPassword} onChange={(listenerPassword) => set("access", { listenerPassword })} hint="Changing it signs everyone out." />
      )}
      {s.access.visibility === "accounts" && <AccountsCard admin={admin} />}
      {(s.access.visibility === "private" || s.access.visibility === "accounts") && (
        <>
          <Check label="Let guests listen to the talk shows and AI music" value={s.access.guests} onChange={(guests) => set("access", { guests })} />
          {s.access.guests && (
            <small className="muted" style={{ display: "block", margin: "-.4rem 0 .8rem" }}>
              Guests never get the main station, the library stations or requests. To keep the talk channel free of your
              library, its music breaks play AI music songs instead (and nothing, if you haven't made any yet).
            </small>
          )}
        </>
      )}
      <div className="grid2">
        <Check label="Take song requests" value={s.requests.enabled} onChange={(enabled) => set("requests", { enabled })} />
        <Num label="Requests per listener per hour" min={1} max={60} value={s.requests.perListenerPerHour} onChange={(perListenerPerHour) => set("requests", { perListenerPerHour })} />
      </div>
      {share && (
        <div className="row" style={{ alignItems: "flex-start" }}>
          {qr && <img className="qr" src={qr} alt="QR code for the station" style={{ flex: "0 0 auto" }} />}
          <div>
            <div className="label">Player link</div>
            <code>{share.playerUrl}</code>
            <div className="label" style={{ marginTop: ".6rem" }}>Stream for VLC, Sonos, car radios</div>
            <code>{share.streamUrl}</code>
            <div className="label" style={{ marginTop: ".6rem" }}>Playlist file</div>
            <code>{share.playlistUrl}</code>
            <div className="label" style={{ marginTop: ".6rem" }}>Add to the djarr app</div>
            <code>{share.appLink}</code>
          </div>
        </div>
      )}
      <small className="muted">Links use the PUBLIC_URL set when the station was installed. Save changes to refresh them.</small>
    </>
  );
}
