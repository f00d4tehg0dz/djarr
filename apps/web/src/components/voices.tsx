import { useEffect, useMemo, useRef, useState } from "react";
import type { AdminApi, CatalogImport, LibraryVoice, Settings } from "../api";
import { clipFromAudio } from "./clipAudio";

interface Props {
  s: Settings;
  set: <K extends keyof Settings>(section: K, patch: Partial<Settings[K]>) => void;
  admin: AdminApi;
}

const LANG_NAMES: Record<string, string> = { en: "English", es: "Spanish", fr: "French", it: "Italian", pt: "Portuguese", ja: "Japanese", hi: "Hindi", zh: "Mandarin" };

/**
 * Browse and audition voices. Kokoro's voices work for Kokoro and as the
 * starting point for Chatterbox; your own clips are Chatterbox only.
 */
export function VoiceLibrary({ s, set, admin }: Props) {
  const engine = s.voice.engine;
  const [lib, setLib] = useState<VoiceLibraryList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stationLang = s.station.language.toLowerCase().split("-")[0]!;
  const [lang, setLang] = useState<string>(stationLang);
  const [gender, setGender] = useState<string>("");
  const [tag, setTag] = useState<string>("");
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const player = useRef<HTMLAudioElement | null>(null);

  const load = () =>
    admin
      .voices()
      .then((v) => {
        setLib(v);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    void load();
    return () => player.current?.pause();
  }, []);

  const langs = useMemo(() => [...new Set((lib?.kokoro ?? []).map((v) => v.lang!))], [lib]);
  const shown = (lib?.kokoro ?? []).filter((v) => (!lang || v.lang === lang) && (!gender || v.gender === gender) && !tag);
  // Clips speak any language with Chatterbox, so only gender and style filter them.
  const clips = [...(lib?.clips ?? []), ...(lib?.builtin ?? [])].filter(
    (v) => (!gender || !v.gender || v.gender === gender) && (!tag || (v.tags ?? []).includes(tag)),
  );
  const tags = useMemo(() => {
    const count = new Map<string, number>();
    for (const c of lib?.clips ?? []) for (const t of c.tags ?? []) count.set(t, (count.get(t) ?? 0) + 1);
    return [...count].filter(([, n]) => n > 1).map(([t]) => t).sort();
  }, [lib]);
  // Chatterbox speaks the station language in any voice; Kokoro needs a voice of that language.
  const previewEngine = engine === "chatterbox" ? "chatterbox" : "kokoro";

  async function preview(v: LibraryVoice) {
    player.current?.pause();
    setBusy(v.id);
    setNote(previewEngine === "chatterbox" ? "Rendering with Chatterbox… the very first one downloads its models and can take a few minutes." : null);
    try {
      const url = await admin.previewVoice(previewEngine, v.id);
      const audio = new Audio(url);
      player.current = audio;
      await audio.play().catch(() => undefined);
      setNote(null);
    } catch (e) {
      setNote(`Couldn't preview ${v.name}: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  }

  function use(v: LibraryVoice) {
    if (v.kind !== "kokoro" || engine === "chatterbox") set("voice", { engine: "chatterbox", voice: v.id });
    else set("voice", { engine: "kokoro", voice: v.id });
  }

  const card = (v: LibraryVoice) => {
    const active = s.voice.voice === v.id && (engine === "chatterbox" || (engine === "kokoro" && v.kind === "kokoro"));
    return (
      <li key={`${v.kind}:${v.id}`} className={`voice-card${active ? " active" : ""}`}>
        <div className="voice-who">
          <strong>{v.name}</strong>
          {v.role && <span>{v.role}</span>}
          <span className="muted">
            {v.kind === "clip" && v.origin
              ? [LANG_NAMES[v.lang ?? ""] ?? v.lang, v.gender, v.age, ...(v.tags ?? []).slice(0, 3)].filter(Boolean).join(" · ")
              : v.kind === "clip" ? `Your clip · ${v.seconds}s · Chatterbox only` : v.kind === "builtin" ? "A real recording that ships with Chatterbox" : `${v.accent} · ${v.gender}`}
          </span>
        </div>
        <div className="voice-actions">
          <button type="button" onClick={() => void preview(v)} disabled={busy !== null} aria-label={`Play ${v.name}`}>
            {busy === v.id ? "…" : "Play"}
          </button>
          <button type="button" className={active ? "primary" : ""} onClick={() => use(v)} aria-pressed={active} aria-label={`Use ${v.name}`}>
            {active ? "On air" : "Use"}
          </button>
          {v.kind === "clip" && (
            <button
              type="button"
              aria-label={`Delete ${v.name}`}
              onClick={async () => {
                await admin.deleteClip(v.id).catch((e: Error) => setNote(e.message));
                void load();
              }}
            >
              Delete
            </button>
          )}
        </div>
      </li>
    );
  };

  return (
    <div className="voice-library">
      <h3>Voice library</h3>
      <p className="muted">
        {engine === "chatterbox"
          ? "Chatterbox copies whichever voice you pick, in any language the station speaks. For the most human sound, add a clip of a real voice below."
          : "Play any voice, then use it. Switch the engine to Chatterbox to make these sound far more natural."}
      </p>
      {error && <p className="bad">Can't load voices: {error}</p>}
      {lib && (
        <>
          <div className="row voice-filters">
            <select aria-label="Language" value={lang} onChange={(e) => setLang(e.target.value)}>
              <option value="">All languages</option>
              {langs.map((l) => (
                <option key={l} value={l}>
                  {LANG_NAMES[l] ?? l}
                </option>
              ))}
            </select>
            <select aria-label="Voice type" value={gender} onChange={(e) => setGender(e.target.value)}>
              <option value="">Any voice</option>
              <option value="female">Female</option>
              <option value="male">Male</option>
            </select>
            {engine === "chatterbox" && tags.length > 0 && (
              <select aria-label="Style" value={tag} onChange={(e) => setTag(e.target.value)}>
                <option value="">Any style</option>
                {tags.map((t) => (
                  <option key={t} value={t}>
                    {t.replace(/-/g, " ")}
                  </option>
                ))}
              </select>
            )}
          </div>
          {engine === "chatterbox" && clips.length > 0 && <ul className="voice-grid">{clips.map(card)}</ul>}
          <ul className="voice-grid">{shown.map(card)}</ul>
          {shown.length === 0 && <p className="muted">No Kokoro voices for that language. With Chatterbox, any of the others will speak it.</p>}
        </>
      )}
      {note && <p className="muted">{note}</p>}
      {engine === "chatterbox" && <CatalogImporter admin={admin} onDone={() => void load()} />}
      <ClipUpload admin={admin} onSaved={(id) => { void load(); set("voice", { engine: "chatterbox", voice: id }); }} />
    </div>
  );
}

/**
 * One button that downloads Voice Creator's voice library into your own
 * clips, with each voice's name, language and style tags.
 */
function CatalogImporter({ admin, onDone }: { admin: AdminApi; onDone: () => void }) {
  const [counts, setCounts] = useState<{ own: number; community: number; installed: number } | null>(null);
  const [community, setCommunity] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const refresh = () =>
    admin
      .voiceCatalog()
      .then((c) =>
        setCounts({
          own: c.voices.filter((v) => v.origin === "voicecreator").length,
          community: c.voices.filter((v) => v.origin === "community").length,
          installed: c.voices.filter((v) => v.installed).length,
        }),
      )
      .catch(() => setCounts(null));
  useEffect(() => void refresh(), []);
  if (!counts) return null;

  const total = counts.own + (community ? counts.community : 0);
  const done = (r: CatalogImport) => {
    const parts = [`Added ${r.imported} voice${r.imported === 1 ? "" : "s"}`];
    if (r.already) parts.push(`${r.already} already there`);
    if (r.failed.length) parts.push(`${r.failed.length} couldn't download`);
    return parts.join(", ") + ".";
  };

  return (
    <details className="clip-upload">
      <summary>Voice Creator voices ({counts.installed ? `${counts.installed} in your library` : `${counts.own} ready to add`})</summary>
      <p className="muted">
        Narrators, explainers, teachers and characters from voicecreator.pro, each tagged by style (educational, documentary, storytelling…). They
        download straight into your library. Talk shows pick from them by their voice styles.
      </p>
      <label className="check">
        <input type="checkbox" checked={community} onChange={(e) => setCommunity(e.target.checked)} />
        <span>
          Also add {counts.community} community voices (other languages too). They're uploads by other people, so use them for your own station only.
        </span>
      </label>
      <button
        type="button"
        className="primary"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setMsg({ ok: true, text: `Downloading ${total} voices…` });
          try {
            const r = await admin.importVoices({ community });
            setMsg({ ok: r.failed.length === 0, text: done(r) });
            onDone();
            void refresh();
          } catch (e) {
            setMsg({ ok: false, text: (e as Error).message });
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Adding…" : `Add ${total} voices`}
      </button>
      {msg && <p className={msg.ok ? "muted" : "bad"}>{msg.text}</p>}
    </details>
  );
}

function ClipUpload({ admin, onSaved }: { admin: AdminApi; onSaved: (id: string) => void }) {
  const [name, setName] = useState("");
  const [file, setFile] = useState<Blob | null>(null);
  const [consent, setConsent] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [recording, setRecording] = useState<MediaRecorder | null>(null);
  const id = name.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);

  async function record() {
    if (recording) {
      recording.stop();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => chunks.push(e.data);
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        setFile(new Blob(chunks, { type: rec.mimeType }));
        setRecording(null);
        setMsg({ ok: true, text: "Got it. Name it, tick the box and save." });
      };
      rec.start();
      setRecording(rec);
      setMsg({ ok: true, text: "Recording… read anything for 10 to 20 seconds, like you're on air, then press Stop." });
      setTimeout(() => rec.state === "recording" && rec.stop(), 20_000);
    } catch (e) {
      setMsg({ ok: false, text: `No microphone: ${(e as Error).message}` });
    }
  }

  return (
    <details className="clip-upload">
      <summary>Add your own voice clip (Chatterbox)</summary>
      <p className="muted">
        10 to 20 seconds of one person talking clearly, no music behind it. Chatterbox then sounds like them. Only use a voice you have the right to
        use: your own, or someone who said yes.
      </p>
      <label className="field">
        <span>Name</span>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. adrian" />
      </label>
      <div className="row">
        <input type="file" accept="audio/*" aria-label="Audio file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        {"MediaRecorder" in window && (
          <button type="button" onClick={() => void record()}>
            {recording ? "Stop" : "Record"}
          </button>
        )}
      </div>
      <label className="check">
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
        <span>This is my voice, or I have permission from the person speaking.</span>
      </label>
      <button
        type="button"
        className="primary"
        disabled={!file || !id || !consent}
        onClick={async () => {
          setMsg({ ok: true, text: "Saving…" });
          try {
            const { wav, seconds } = await clipFromAudio(file!);
            if (seconds < 5) throw new Error("That's under 5 seconds; Chatterbox needs a bit more to go on.");
            await admin.saveClip(id, wav);
            setMsg({ ok: true, text: `Saved "${id}" (${seconds}s) and put it on air.` });
            setName("");
            setFile(null);
            setConsent(false);
            onSaved(id);
          } catch (e) {
            setMsg({ ok: false, text: (e as Error).message });
          }
        }}
      >
        Save clip
      </button>
      {msg && <p className={msg.ok ? "muted" : "bad"}>{msg.text}</p>}
    </details>
  );
}

export type VoiceLibraryList = { kokoro: LibraryVoice[]; clips: LibraryVoice[]; builtin?: LibraryVoice[] };

const ENGINE_NAMES: Record<string, string> = { chatterbox: "Chatterbox", kokoro: "Kokoro", piper: "Piper", tone: "Test tone", none: "No voice" };

/**
 * Pick an engine and a voice from dropdowns, and hear it. Used for talk show
 * characters and DJ personas. Empty engine/voice means "same as the station".
 */
export function VoicePick(props: {
  label: string;
  engine: string;
  voice: string;
  stationEngine: string;
  library: VoiceLibraryList | null;
  admin: AdminApi;
  onChange: (v: { voiceEngine: string; voice: string }) => void;
}) {
  const { label, engine, voice, stationEngine, library, admin, onChange } = props;
  const effective = engine || stationEngine;
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const [error, setError] = useState("");
  const player = useRef<HTMLAudioElement | null>(null);
  useEffect(() => () => player.current?.pause(), []);

  const usesLibrary = effective === "chatterbox" || effective === "kokoro";
  const kokoro = library?.kokoro ?? [];
  const groups = [...new Set(kokoro.map((v) => v.accent!))];
  // A voice typed in by hand (or from an older version) still shows up.
  const extras = [...(library?.clips ?? []), ...(library?.builtin ?? [])];
  const known = voice === "" || kokoro.some((v) => v.id === voice) || extras.some((v) => v.id === voice);

  async function play() {
    player.current?.pause();
    setState("loading");
    try {
      const url = await admin.previewVoice(effective, voice);
      const audio = new Audio(url);
      player.current = audio;
      await audio.play().catch(() => undefined);
      setState("idle");
    } catch (e) {
      setError((e as Error).message);
      setState("error");
    }
  }

  return (
    <div className="voice-pick">
      <label className="field">
        <span>{label}: voice engine</span>
        <select value={engine} onChange={(e) => onChange({ voiceEngine: e.target.value, voice: "" })}>
          <option value="">Same as the station ({ENGINE_NAMES[stationEngine] ?? stationEngine})</option>
          <option value="chatterbox">Chatterbox</option>
          <option value="kokoro">Kokoro</option>
          <option value="piper">Piper</option>
        </select>
      </label>
      <div className="voice-pick-row">
        {usesLibrary && library ? (
          <label className="field">
            <span>{label}: voice</span>
            <select value={voice} onChange={(e) => onChange({ voiceEngine: engine, voice: e.target.value })}>
              <option value="">Default for the language</option>
              {!known && <option value={voice}>{voice}</option>}
              {effective === "chatterbox" && extras.length > 0 && (
                <optgroup label="Library clips and Chatterbox's own">
                  {extras.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.role ? `${v.name}, ${v.role.toLowerCase()}` : v.name}
                      {v.gender ? ` (${v.gender})` : ""}
                    </option>
                  ))}
                </optgroup>
              )}
              {groups.map((g) => (
                <optgroup key={g} label={g}>
                  {kokoro
                    .filter((v) => v.accent === g)
                    .map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name} ({v.gender})
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
          </label>
        ) : (
          <label className="field">
            <span>{label}: voice</span>
            <input value={voice} placeholder={effective === "piper" ? "e.g. en_GB-alan-medium" : "e.g. am_michael"} onChange={(e) => onChange({ voiceEngine: engine, voice: e.target.value })} />
          </label>
        )}
        <button type="button" className="voice-play" onClick={() => void play()} disabled={state === "loading" || effective === "none"} aria-label={`Play ${label.toLowerCase()} voice`}>
          {state === "loading" ? "…" : "▶ Play"}
        </button>
      </div>
      {state === "loading" && effective === "chatterbox" && <small className="muted">Rendering with Chatterbox… the first one can take a while.</small>}
      {state === "error" && <small className="bad">{error}</small>}
    </div>
  );
}
