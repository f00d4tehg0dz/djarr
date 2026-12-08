import { useCallback, useEffect, useMemo, useState } from "react";
import { adminApi, api, HttpError, type Settings, type Station } from "../api";
import {
  AccessSection,
  BrainSection,
  DjSection,
  MusicSection,
  StationSection,
  VoiceSection,
  type SectionProps,
} from "../components/sections";
import { ImagingSection, NewsSection, ShowsSection } from "../components/radio";
import { TalkSection } from "../components/talk";
import { AiMusicSection } from "../components/aimusic";
import { BackupSection } from "../components/backup";
import { StationsSection } from "../components/stations";
import { SystemCheckCard } from "../components/checks";

const TABS = [
  { id: "station", title: "Station", body: StationSection },
  { id: "dj", title: "DJ", body: DjSection },
  { id: "brain", title: "Brain", body: BrainSection },
  { id: "voice", title: "Voice", body: VoiceSection },
  { id: "shows", title: "Shows", body: ShowsSection },
  { id: "news", title: "News", body: NewsSection },
  { id: "imaging", title: "Jingles", body: ImagingSection },
  { id: "stations", title: "Stations", body: StationsSection },
  { id: "talk", title: "Talk channel", body: TalkSection },
  { id: "ai", title: "AI music", body: AiMusicSection },
  { id: "music", title: "Music", body: MusicSection },
  { id: "access", title: "Sharing", body: AccessSection },
  { id: "backup", title: "Backup", body: BackupSection },
] as const;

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
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("station");
  const { s, setS, set, put, dirty, setDirty } = useDraft(initial);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [requests, setRequests] = useState<Awaited<ReturnType<typeof admin.requests>>["items"]>([]);
  useEffect(() => void admin.requests().then((r) => setRequests(r.items)).catch(() => undefined), [admin]);
  const Body = TABS.find((t) => t.id === tab)!.body;

  async function save() {
    try {
      setS(await admin.save(s));
      setDirty(false);
      setStatus({ ok: true, text: "Saved. The DJ picks up changes on the next break." });
    } catch (err) {
      setStatus({ ok: false, text: (err as Error).message });
    }
  }

  return (
    <main>
      <div className="row">
        <h1 style={{ flex: "1 1 auto" }}>{s.station.name}</h1>
        <a href="/" style={{ flex: "0 0 auto" }}>Open player</a>
      </div>
      <div className="muted">Plan: {station.plan} · every feature is included when you self-host.</div>
      <SystemCheckCard admin={admin} />
      <nav className="tabs">
        {TABS.map((t) => (
          <button key={t.id} className={t.id === tab ? "active" : ""} onClick={() => setTab(t.id)}>{t.title}</button>
        ))}
      </nav>
      <section className="card">
        <Body s={s} set={set} put={put} admin={admin} languages={station.languages} />
      </section>
      <div className="row" style={{ marginTop: "1rem" }}>
        <button className="primary" style={{ flex: "0 0 auto" }} disabled={!dirty} onClick={save}>Save changes</button>
        <span className={status?.ok ? "ok" : "bad"}>{status?.text}</span>
      </div>
      <section className="card">
        <h2>Recent requests</h2>
        {requests.length === 0 && <div className="muted">None yet.</div>}
        <ol className="history">
          {requests.slice(0, 15).map((r) => (
            <li key={r.id}>
              “{r.text}” from {r.requester} · <span className="muted">{r.status}{r.note ? `: ${r.note}` : ""}</span>
            </li>
          ))}
        </ol>
      </section>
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
  const { s, setS, set, put } = useDraft(initial);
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
        <Body s={s} set={set} put={put} admin={admin} languages={station.languages} />
      </section>
      <div className="row" style={{ marginTop: "1rem" }}>
        {step > 0 && <button style={{ flex: "0 0 auto" }} onClick={() => setStep(step - 1)}>Back</button>}
        <button className="primary" style={{ flex: "0 0 auto" }} onClick={next}>{step === STEPS.length - 1 ? "Finish" : "Save and continue"}</button>
        <span className="bad">{error}</span>
      </div>
    </main>
  );
}
