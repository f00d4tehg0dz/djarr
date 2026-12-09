import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { adminApi, api, HttpError, type Settings, type Station } from "../api";
import {
  AccessSection,
  BrainSection,
  DjSection,
  MusicSection,
  StationSection,
  VoiceSection,
  browserTimezone,
  type SectionProps,
} from "../components/sections";
import { ImagingSection, NewsSection, ShowsSection } from "../components/radio";
import { TalkSection } from "../components/talk";
import { AiMusicSection } from "../components/aimusic";
import { BackupSection } from "../components/backup";
import { StationsSection } from "../components/stations";
import { SystemCheckCard } from "../components/checks";

/** The console's pages, in three groups so the list stays short enough to scan. */
interface Tab {
  id: string;
  title: string;
  body: (props: SectionProps) => ReactElement;
}
const GROUPS: { title: string; tabs: Tab[] }[] = [
  {
    title: "On air",
    tabs: [
      { id: "station", title: "Station", body: StationSection },
      { id: "dj", title: "DJs", body: DjsSection },
      { id: "voice", title: "Voice", body: VoiceSection },
      { id: "news", title: "News", body: NewsSection },
      { id: "imaging", title: "Jingles", body: ImagingSection },
      { id: "requests", title: "Requests", body: RequestsSection },
    ],
  },
  {
    title: "Channels",
    tabs: [
      { id: "stations", title: "Stations", body: StationsSection },
      { id: "talk", title: "Talk shows", body: TalkSection },
      { id: "ai", title: "AI music", body: AiMusicSection },
    ],
  },
  {
    title: "Setup",
    tabs: [
      { id: "brain", title: "Brain", body: BrainSection },
      { id: "music", title: "Music", body: MusicSection },
      { id: "access", title: "Sharing", body: AccessSection },
      { id: "backup", title: "Backup", body: BackupSection },
    ],
  },
];
const TABS = GROUPS.flatMap((g) => g.tabs);
type TabId = string;

/** The main DJ, then the other presenters and their schedule. */
function DjsSection(props: SectionProps) {
  return (
    <>
      <h2>Main DJ</h2>
      <DjSection {...props} />
      <ShowsSection {...props} />
    </>
  );
}

function RequestsSection({ admin }: SectionProps) {
  const [items, setItems] = useState<Awaited<ReturnType<SectionProps["admin"]["requests"]>>["items"] | null>(null);
  useEffect(() => {
    const load = () => void admin.requests().then((r) => setItems(r.items)).catch(() => undefined);
    load();
    const timer = setInterval(load, 15_000);
    return () => clearInterval(timer);
  }, [admin]);
  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>What listeners asked for, newest first. Turn requests on or off, and set the limit, under Sharing.</p>
      {items?.length === 0 && <p className="muted">None yet.</p>}
      <ol className="history">
        {items?.slice(0, 50).map((r) => (
          <li key={r.id}>
            “{r.text}” from {r.requester} · <span className="muted">{r.status}{r.note ? `: ${r.note}` : ""}</span>
          </li>
        ))}
      </ol>
    </>
  );
}

export function Admin() {
  const [password, setPassword] = useState(() => sessionStorage.getItem("djarr_admin") ?? "");
  const [settings, setSettings] = useState<Settings | null>(null);
  const [station, setStation] = useState<Station | null>(null);
  const [error, setError] = useState("");
  const admin = useMemo(() => adminApi(password), [password]);

  const load = useCallback(async () => {
    try {
      const [s, st] = await Promise.all([admin.settings(), api.station()]);
      setSettings(s);
      setStation(st);
      sessionStorage.setItem("djarr_admin", password);
      setError("");
    } catch (err) {
      setSettings(null);
      if (err instanceof HttpError && err.status === 401) {
        sessionStorage.removeItem("djarr_admin");
        if (password) setError("That password isn't right.");
      } else setError((err as Error).message);
    }
  }, [admin, password]);

  useEffect(() => {
    if (password) void load();
  }, [password, load]);

  if (!settings || !station) return <Login error={error} onPassword={setPassword} />;
  if (!settings.setupComplete) return <Wizard admin={admin} initial={settings} station={station} onDone={load} />;
  return <Console admin={admin} initial={settings} station={station} />;
}

function Login({ error, onPassword }: { error: string; onPassword: (p: string) => void }) {
  const [value, setValue] = useState("");
  return (
    <main>
      <h1>djarr admin</h1>
      <form className="card" onSubmit={(e) => { e.preventDefault(); onPassword(value); }}>
        <h2>Sign in</h2>
        <input type="password" value={value} onChange={(e) => setValue(e.target.value)} placeholder="ADMIN_PASSWORD" autoFocus />
        <div className="row" style={{ marginTop: ".6rem" }}><button className="primary" style={{ flex: "0 0 auto" }}>Sign in</button></div>
        <div className="status bad">{error}</div>
      </form>
    </main>
  );
}

function useDraft(initial: Settings) {
  const [s, setS] = useState(initial);
  const [dirty, setDirty] = useState(false);
  const set: SectionProps["set"] = (section, patch) => {
    setS((prev) => ({ ...prev, [section]: { ...(prev[section] as object), ...patch } }));
    setDirty(true);
  };
  const put: SectionProps["put"] = (key, value) => {
    setS((prev) => ({ ...prev, [key]: value }));
    setDirty(true);
  };
  return { s, setS, set, put, dirty, setDirty };
}

function Console({ admin, initial, station }: { admin: ReturnType<typeof adminApi>; initial: Settings; station: Station }) {
  const [tab, setTab] = useState<TabId>(() => {
    const fromUrl = new URLSearchParams(window.location.search).get("tab");
    return TABS.some((t) => t.id === fromUrl) ? (fromUrl as TabId) : "station";
  });
  const { s, setS, set, put, dirty, setDirty } = useDraft(initial);
  const [saved, setSaved] = useState(initial);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const Body = TABS.find((t) => t.id === tab)!.body;

  // Don't lose unsaved changes to a closed tab or a reload.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  // On a phone the menu scrolls sideways: keep the open page's button in view.
  useEffect(() => {
    document.querySelector(".side-nav .active")?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [tab]);

  function open(id: TabId) {
    setTab(id);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", id);
    window.history.replaceState(null, "", url);
  }

  async function save() {
    try {
      const next = await admin.save(s);
      setS(next);
      setSaved(next);
      setDirty(false);
      setStatus({ ok: true, text: "Saved. The DJ picks up changes on the next break." });
    } catch (err) {
      setStatus({ ok: false, text: (err as Error).message });
      throw err;
    }
  }
  /** Buttons that act on the saved settings (make an episode, test the brain) save first. */
  const saveFirst = async () => {
    if (dirty) await save();
  };

  return (
    <main className="console">
      <header className="console-head">
        <div>
          <h1>{s.station.name}</h1>
          <div className="muted">Station console</div>
        </div>
        <a className="button-link" href="/">Open player</a>
      </header>
      <SystemCheckCard admin={admin} onOpen={open} />
      <div className="console-body">
        <nav className="side-nav" aria-label="Settings">
          {GROUPS.map((g) => (
            <div key={g.title} className="side-group">
              <div className="label">{g.title}</div>
              {g.tabs.map((t) => (
                <button key={t.id} className={t.id === tab ? "active" : ""} aria-current={t.id === tab ? "page" : undefined} onClick={() => open(t.id)}>
                  {t.title}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <section className="card console-page">
          <h2 className="page-title">{TABS.find((t) => t.id === tab)!.title}</h2>
          <Body s={s} set={set} put={put} admin={admin} languages={station.languages} saveFirst={saveFirst} />
        </section>
      </div>
      <div className={`save-bar ${dirty ? "show" : ""}`} role="region" aria-label="Unsaved changes">
        <span className={status && !status.ok ? "bad" : ""}>{dirty ? (status && !status.ok ? status.text : "You have unsaved changes.") : ""}</span>
        {dirty && (
          <button style={{ flex: "0 0 auto" }} onClick={() => { setS(saved); setDirty(false); setStatus(null); }}>
            Discard
          </button>
        )}
        <button className="primary" style={{ flex: "0 0 auto" }} disabled={!dirty} onClick={() => void save().catch(() => undefined)}>
          Save changes
        </button>
      </div>
      {status && !dirty && <div className={`status ${status.ok ? "ok" : "bad"}`} role="status">{status.text}</div>}
    </main>
  );
}

const STEPS = [
  { title: "Name your station", body: StationSection, intro: "This is what listeners see, and what the DJ says on air." },
  { title: "Pick a brain", body: BrainSection, intro: "The language model that picks songs and writes what the DJ says. Run one locally with Ollama, or use a cloud provider." },
  { title: "Choose a voice", body: VoiceSection, intro: "Voices run on your machine and download on first use." },
  { title: "Add your music", body: MusicSection, intro: "Your music folder is already connected. Add Navidrome, Jellyfin or Plex if you use them." },
  { title: "Share it", body: AccessSection, intro: "Decide who can listen, then hand out the link or QR code." },
] as const;

function Wizard({ admin, initial, station, onDone }: { admin: ReturnType<typeof adminApi>; initial: Settings; station: Station; onDone: () => void }) {
  const [step, setStep] = useState(0);
  // A fresh install says UTC; the browser's own time zone is a better guess.
  const { s, setS, set, put } = useDraft(
    initial.station.timezone === "UTC" ? { ...initial, station: { ...initial.station, timezone: browserTimezone() } } : initial,
  );
  const [error, setError] = useState("");
  const current = STEPS[step]!;
  const Body = current.body;

  async function next() {
    try {
      const saved = await admin.save({ ...s, setupComplete: step === STEPS.length - 1 });
      setS(saved);
      setError("");
      if (step === STEPS.length - 1) onDone();
      else setStep(step + 1);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <main>
      <h1>Set up your station</h1>
      <div className="steps">{STEPS.map((_, i) => <span key={i} className={i <= step ? "done" : ""} />)}</div>
      <section className="card">
        <h2>{step + 1}. {current.title}</h2>
        <p className="muted" style={{ marginTop: 0 }}>{current.intro}</p>
        <Body s={s} set={set} put={put} admin={admin} languages={station.languages} wizard saveFirst={async () => setS(await admin.save({ ...s, setupComplete: false }))} />
      </section>
      <div className="row" style={{ marginTop: "1rem" }}>
        {step > 0 && <button style={{ flex: "0 0 auto" }} onClick={() => setStep(step - 1)}>Back</button>}
        <button className="primary" style={{ flex: "0 0 auto" }} onClick={next}>{step === STEPS.length - 1 ? "Finish" : "Save and continue"}</button>
        <span className="bad">{error}</span>
      </div>
    </main>
  );
}
