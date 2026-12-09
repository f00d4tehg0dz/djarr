import { useEffect, useState } from "react";
import type { Headline, Persona, Slot } from "../api";
import type { SectionProps } from "./sections";
import { Area, Check, DayPicker, ListField, Num, Select, Text } from "./fields";
import { VoicePick, type VoiceLibraryList } from "./voices";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function slug(name: string, taken: string[]): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || "dj";
  let id = base;
  for (let i = 2; taken.includes(id); i++) id = `${base}-${i}`;
  return id;
}

/** DJ personas and the weekly schedule of shows. */
export function ShowsSection({ s, put, admin }: SectionProps) {
  const [onAir, setOnAir] = useState<{ name: string; show: string | null } | null>(null);
  useEffect(() => void admin.onAirHost().then(setOnAir).catch(() => undefined), [admin]);
  const [library, setLibrary] = useState<VoiceLibraryList | null>(null);
  useEffect(() => void admin.voices().then(setLibrary).catch(() => undefined), [admin]);
  const personas = s.personas;
  const schedule = s.schedule;
  const [editing, setEditing] = useState<number | null>(null);
  const updatePersona = (i: number, patch: Partial<Persona>) => put("personas", personas.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  const updateSlot = (i: number, patch: Partial<Slot>) => put("schedule", schedule.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  return (
    <>
      <h2>More DJs</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        Give your station more than one presenter. Each DJ has their own name, style, voice and favourite genres, and hosts the
        shows you schedule. Outside scheduled shows, the default DJ ({s.dj.name}) is on air.
        {onAir && <> Right now: <strong>{onAir.name}</strong>{onAir.show ? `, ${onAir.show}` : ""}.</>}
      </p>
      {personas.map((p, i) => {
        if (editing !== i) {
          const v = p.voice ? library?.kokoro.find((x) => x.id === p.voice)?.name ?? p.voice : "station voice";
          const hosts = schedule.filter((x) => x.personaId === p.id).map((x) => x.show || "a show");
          return (
            <div className="card summary-card" key={i}>
              <div className="summary-text">
                <strong>{p.name || "Unnamed DJ"}</strong>
                <span className="muted">{p.bio || p.style} · {v}{hosts.length ? ` · hosts ${hosts.join(", ")}` : ""}</span>
              </div>
              <button className="small" onClick={() => setEditing(i)}>Edit</button>
            </div>
          );
        }
        return (
        <div className="card" key={i}>
          <div className="grid2">
            <Text label="Name" value={p.name} onChange={(name) => updatePersona(i, { name })} />
            <ListField label="Genres they lean towards" value={p.genres} placeholder="jazz, soul" onChange={(genres) => updatePersona(i, { genres })} />
          </div>
          <Area label="Style (how they talk on air)" value={p.style} onChange={(style) => updatePersona(i, { style })} />
          <Text label="Bio (shown to listeners)" value={p.bio ?? ""} placeholder={p.style} onChange={(bio) => updatePersona(i, { bio })} />
          <div className="grid2">
            <VoicePick
              label="Voice"
              engine={p.voiceEngine}
              voice={p.voice}
              stationEngine={s.voice.engine}
              library={library}
              admin={admin}
              onChange={({ voiceEngine, voice }) => updatePersona(i, { voiceEngine: voiceEngine as Persona["voiceEngine"], voice })}
            />
            <Num label="Talk before every Nth song (0 = station default)" min={0} max={20} value={p.talkEvery} onChange={(talkEvery) => updatePersona(i, { talkEvery })} />
          </div>
          <div className="row">
            <button className="primary" style={{ flex: "0 0 auto" }} onClick={() => setEditing(null)}>Done</button>
            <button style={{ flex: "0 0 auto" }} onClick={() => {
              setEditing(null);
              put("personas", personas.filter((_, j) => j !== i));
              put("schedule", schedule.filter((x) => x.personaId !== p.id));
            }}>Remove {p.name || "DJ"}</button>
          </div>
        </div>
        );
      })}
      <div className="row" style={{ margin: ".8rem 0 1.4rem" }}>
        <button
          style={{ flex: "0 0 auto" }}
          onClick={() => {
            const name = `DJ ${personas.length + 2}`;
            put("personas", [...personas, { id: slug(name, personas.map((p) => p.id)), name, style: "warm, upbeat, concise", bio: "", voiceEngine: "", voice: "", talkEvery: 0, genres: [] }]);
            setEditing(personas.length);
          }}
        >
          Add a DJ
        </button>
      </div>

      <h2>DJ schedule</h2>
      <p className="muted" style={{ marginTop: 0 }}>Times are in {s.station.timezone}. The first matching slot wins. A slot that ends before it starts runs past midnight.</p>
      {schedule.map((slot, i) => (
        <div className="card" key={i}>
          <div className="grid2">
            <Text label="Show name" value={slot.show} placeholder="The Late Lounge" onChange={(show) => updateSlot(i, { show })} />
            <Select
              label="Host"
              value={slot.personaId}
              onChange={(personaId) => updateSlot(i, { personaId })}
              options={personas.map((p) => ({ value: p.id, label: p.name }))}
            />
            <Text label="Starts" type="time" value={slot.start} onChange={(start) => updateSlot(i, { start })} />
            <Text label="Ends" type="time" value={slot.end} onChange={(end) => updateSlot(i, { end })} />
          </div>
          <div className="slot-foot">
            <DayPicker value={slot.days} onChange={(days) => updateSlot(i, { days })} />
            <button className="small" onClick={() => put("schedule", schedule.filter((_, j) => j !== i))}>Remove</button>
          </div>
        </div>
      ))}
      <div className="row" style={{ marginTop: ".8rem" }}>
        <button
          style={{ flex: "0 0 auto" }}
          disabled={!personas.length}
          onClick={() => put("schedule", [...schedule, { days: [1, 2, 3, 4, 5], start: "07:00", end: "10:00", personaId: personas[0]!.id, show: "" }])}
        >
          Add a show
        </button>
        {!personas.length && <small className="muted">Add a DJ first.</small>}
      </div>
    </>
  );
}

/** Short news bulletins from RSS feeds, read in the station language. */
export function NewsSection({ s, set, admin }: SectionProps) {
  const [defaults, setDefaults] = useState<{ name: string; url: string }[]>([]);
  const [preview, setPreview] = useState<{ ok: boolean; items: Headline[]; error?: string } | null>(null);
  useEffect(() => void admin.newsDefaults().then((d) => setDefaults(d.feeds)).catch(() => undefined), [admin, s.station.language]);
  const n = s.news;
  return (
    <>
      <Check label="Read news headlines on air" value={n.enabled} onChange={(enabled) => set("news", { enabled })} />
      <p className="muted" style={{ marginTop: 0 }}>
        The DJ reads a few headlines (titles only) and names the source. With a brain, headlines are rewritten for the ear and
        translated if needed, without adding facts. Check that your feeds allow this use.
      </p>
      <div className="grid2">
        <Num label="Every how many minutes" min={15} max={1440} value={n.everyMinutes} onChange={(everyMinutes) => set("news", { everyMinutes })} />
        <Num label="Headlines per bulletin" min={1} max={6} value={n.maxHeadlines} onChange={(maxHeadlines) => set("news", { maxHeadlines })} />
      </div>
      <ListField
        lines
        label="Feeds (one RSS or Atom URL per line; leave empty for the language default)"
        value={n.feeds}
        onChange={(feeds) => set("news", { feeds })}
      />
      {defaults.length > 0 && (
        <small className="muted">Default for this language: {defaults.map((d) => d.name).join(", ")}</small>
      )}
      <div className="row" style={{ marginTop: ".8rem" }}>
        <button
          style={{ flex: "0 0 auto" }}
          onClick={async () => {
            try {
              const r = await admin.newsPreview(n.feeds);
              setPreview({ ok: r.headlines.length > 0, items: r.headlines, error: r.headlines.length ? undefined : "No recent headlines found." });
            } catch (err) {
              setPreview({ ok: false, items: [], error: (err as Error).message });
            }
          }}
        >
          Preview headlines
        </button>
      </div>
      {preview && (
        <div className={`status ${preview.ok ? "ok" : "bad"}`}>
          {preview.error}
          {preview.items.length > 0 && (
            <ol className="history">
              {preview.items.map((h, i) => <li key={i}>{h.title} <span className="muted">({h.source})</span></li>)}
            </ol>
          )}
        </div>
      )}
    </>
  );
}

/** Jingles between songs and beds under the DJ. */
export function ImagingSection({ s, set, admin }: SectionProps) {
  const [inv, setInv] = useState<{ dir: string; jingles: string[]; beds: string[] } | null>(null);
  useEffect(() => void admin.imaging().then(setInv).catch(() => undefined), [admin]);
  const m = s.imaging;
  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>
        Put audio in the station-audio folder{inv ? <> (<code>{inv.dir}</code>)</> : null}: idents and sweepers in <code>jingles/</code>,
        WAV music beds in <code>beds/</code>. Only use audio you have the rights to broadcast.
      </p>
      {inv && (
        <p className="muted">
          Found {inv.jingles.length} jingle{inv.jingles.length === 1 ? "" : "s"} and {inv.beds.length} bed{inv.beds.length === 1 ? "" : "s"}.
        </p>
      )}
      <Check label="Play jingles (always when a show changes)" value={m.jingles} onChange={(jingles) => set("imaging", { jingles })} />
      <Num
        label="Also play one every N songs when the DJ isn't talking (0 = only at show changes)"
        min={0}
        max={20}
        value={m.jingleEvery}
        onChange={(jingleEvery) => set("imaging", { jingleEvery })}
      />
      <Check label="Put a music bed under DJ talk and the news" value={m.beds} onChange={(beds) => set("imaging", { beds })} />
      <Num label="Bed level (dB, lower is quieter)" min={-40} max={0} value={m.bedLevelDb} onChange={(bedLevelDb) => set("imaging", { bedLevelDb })} />
    </>
  );
}
