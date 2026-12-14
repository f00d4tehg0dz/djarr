import { useCallback, useEffect, useState } from "react";
import type { EpisodeSummary, ShowPreset, ShowTemplate, TalkCharacter } from "../api";
import type { SectionProps } from "./sections";
import { Area, Check, DayPicker, ListField, Num, Select, Text } from "./fields";
import { VoicePick, type VoiceLibraryList } from "./voices";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const lengthLabel = (m: number) => (m < 60 || m === 90 ? `${m} minutes` : m === 60 ? "1 hour" : `${m / 60} hours`);

function CharacterFields({ label, c, onChange, voicePick }: { label: string; c: TalkCharacter; onChange: (c: TalkCharacter) => void; voicePick: PickProps }) {
  return (
    <>
      <Text label={`${label}: name`} value={c.name} onChange={(name) => onChange({ ...c, name })} />
      <VoicePick
        label={label}
        engine={c.voiceEngine}
        voice={c.voice}
        {...voicePick}
        onChange={({ voiceEngine, voice }) => onChange({ ...c, voiceEngine: voiceEngine as TalkCharacter["voiceEngine"], voice })}
      />
      <Area label={`${label}: who they are`} value={c.description} onChange={(description) => onChange({ ...c, description })} />
    </>
  );
}

type PickProps = { stationEngine: string; library: VoiceLibraryList | null; admin: SectionProps["admin"] };

/** A template's cast with its recommended voices, when the station's engine can use them. */
export function withVoices(p: ShowPreset, engine: string, language: string): ShowTemplate {
  const english = language.toLowerCase().split("-")[0] === "en";
  const use = engine === "chatterbox" ? "chatterbox" : engine === "kokoro" && english ? "kokoro" : null;
  if (!use || !p.voices) return p.show;
  return {
    ...p.show,
    host: { ...p.show.host, voiceEngine: use, voice: p.voices.host },
    guest: p.show.guest && p.voices.guest ? { ...p.show.guest, voiceEngine: use, voice: p.voices.guest } : p.show.guest,
  };
}

/** The talk channel: shows, the weekly schedule, and episodes. */
export function TalkSection({ s, set, put, admin, saveFirst }: SectionProps) {
  const talk = s.talk;
  const [episodes, setEpisodes] = useState<{ producing: boolean; airing: { episodeId: string } | null; items: EpisodeSummary[] } | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [presets, setPresets] = useState<ShowPreset[]>([]);
  const [library, setLibrary] = useState<VoiceLibraryList | null>(null);
  useEffect(() => void admin.voices().then(setLibrary).catch(() => undefined), [admin]);
  const voicePick: PickProps = { stationEngine: s.voice.engine, library, admin };
  const [gallery, setGallery] = useState(false);
  const [pasting, setPasting] = useState<string | null>(null);
  const [showMsg, setShowMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<{ title: string; transcript: { label: string; lines: { name: string; text: string }[] }[] } | null>(null);

  const load = useCallback(() => void admin.talkEpisodes().then(setEpisodes).catch(() => undefined), [admin]);
  useEffect(() => void admin.talkTemplates().then((r) => setPresets(r.items)).catch(() => undefined), [admin]);
  useEffect(() => {
    load();
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, [load]);

  const setTalk = (patch: Partial<typeof talk>) => put("talk", { ...talk, ...patch });
  const updateShow = (i: number, patch: Partial<ShowTemplate>) => setTalk({ shows: talk.shows.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  /** Add a show (from the gallery or pasted JSON) with an id that doesn't clash. */
  const addShow = (show: ShowTemplate) => {
    const base = (show.id || show.title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 34) || "show";
    let id = base;
    for (let n = 2; talk.shows.some((x) => x.id === id); n++) id = `${base}-${n}`;
    setTalk({ shows: [...talk.shows, { ...show, id }] });
    setEditing(id);
    setGallery(false);
    setShowMsg({ ok: true, text: `Added “${show.title}”. Give it a time slot below, or make an episode now.` });
  };
  const importShow = (text: string) => {
    try {
      const raw = JSON.parse(text) as Partial<ShowTemplate>;
      if (!raw.title || !raw.host?.name) throw new Error("It needs at least a title and a host name.");
      addShow({
        id: raw.id ?? "",
        title: raw.title,
        format: raw.format === "call-in" ? "call-in" : "conversation",
        premise: raw.premise ?? "",
        durationMinutes: raw.durationMinutes ?? 60,
        segments: raw.segments ?? 4,
        topics: raw.topics ?? [],
        host: { name: raw.host.name, description: raw.host.description ?? "", voiceEngine: raw.host.voiceEngine ?? "", voice: raw.host.voice ?? "" },
        guest: raw.guest ? { name: raw.guest.name, description: raw.guest.description ?? "", voiceEngine: raw.guest.voiceEngine ?? "", voice: raw.guest.voice ?? "" } : null,
        musicBreaks: raw.musicBreaks ?? true,
        songsPerBreak: raw.songsPerBreak ?? null,
        voiceTags: raw.voiceTags ?? [],
        disclaimer: raw.disclaimer ?? true,
      });
      setPasting(null);
    } catch (err) {
      setShowMsg({ ok: false, text: `That isn't a show: ${(err as Error).message}` });
    }
  };
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      setMessage({ ok: true, text: ok });
      load();
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
    }
  };

  return (
    <>
      <Check label="Run the talk channel (a second stream)" value={talk.enabled} onChange={(enabled) => set("talk", { enabled })} />
      <p className="muted" style={{ marginTop: 0 }}>
        Episodes are written by your brain and voiced on this machine ahead of time, then aired on schedule with music between
        segments. Every character and caller is invented, and shows say on air that they are entertainment.
      </p>
      <Check label="Make new episodes for the schedule" value={talk.makeEpisodes} onChange={(makeEpisodes) => set("talk", { makeEpisodes })} />
      {!talk.makeEpisodes && (
        <p className="muted" style={{ marginTop: 0 }}>
          Paused. Nothing new gets written or recorded, so the voice engine stays idle. Each show's slot airs one of its episodes you
          already have, and Make one below still works.
        </p>
      )}
      <Check label="Replay recent episodes between shows (otherwise music)" value={talk.reruns} onChange={(reruns) => set("talk", { reruns })} />
      <details className="more">
        <summary>More settings</summary>
        <div className="grid2">
          <Num label="Start making an episode this many hours ahead" min={1} max={72} value={talk.produceAheadHours} onChange={(produceAheadHours) => set("talk", { produceAheadHours })} />
          <Num label="Episodes to keep" min={1} max={200} value={talk.keepEpisodes} onChange={(keepEpisodes) => set("talk", { keepEpisodes })} />
        </div>
      </details>

      <h2>Episodes</h2>
      {message && <div className={`status ${message.ok ? "ok" : "bad"}`}>{message.text}</div>}
      {!episodes?.items.length && <p className="muted">No episodes yet. Press Make one and air it on any show below.</p>}
      {episodes?.items.map((e) => (
        <div className="card" key={e.id}>
          <div className="row">
            <div style={{ flex: "1 1 14rem" }}>
              <strong>{talk.shows.find((x) => x.id === e.showId)?.title ?? e.showId}{e.title ? `: ${e.title}` : ""}</strong>
              <div className="muted" style={{ fontSize: ".85rem" }}>
                {e.status === "ready"
                  ? `${e.talkMinutes} min talk, ${e.songs} songs · aired ${e.airings}×${episodes.airing?.episodeId === e.id ? " · on air now" : ""}`
                  : e.status === "failed"
                    ? `Failed: ${e.error}`
                    : e.progress ?? e.status}
              </div>
            </div>
            {e.status === "ready" && (
              <>
                <button style={{ flex: "0 0 auto" }} onClick={() => void run(() => admin.airEpisode(e.id), "It cuts in on the talk channel now.")}>Air now</button>
                <button style={{ flex: "0 0 auto" }} onClick={() => void admin.talkEpisode(e.id).then(setTranscript)}>Script</button>
              </>
            )}
            {(e.status === "ready" || e.status === "failed") && (
              <button style={{ flex: "0 0 auto" }} onClick={() => void run(() => admin.deleteEpisode(e.id), "Deleted.")}>Delete</button>
            )}
          </div>
        </div>
      ))}
      {transcript && (
        <div className="card">
          <div className="row">
            <h2 style={{ flex: "1 1 auto", margin: 0 }}>{transcript.title}</h2>
            <button style={{ flex: "0 0 auto" }} onClick={() => setTranscript(null)}>Close</button>
          </div>
          {transcript.transcript.map((part, i) => (
            <div key={i} style={{ marginTop: ".8rem" }}>
              <div className="label">{part.label}</div>
              {part.lines.map((l, j) => (
                <p key={j} style={{ margin: ".3rem 0" }}><strong>{l.name}:</strong> {l.text}</p>
              ))}
            </div>
          ))}
        </div>
      )}

      <h2>Shows</h2>
      {talk.shows.length === 0 && <p className="muted">No shows yet. Start with a template: they come with a cast and voices.</p>}
      {talk.shows.map((show, i) => {
        const voiceName = (c: TalkCharacter | null) => (c?.voice ? library?.kokoro.find((x) => x.id === c.voice)?.name ?? [...(library?.clips ?? []), ...(library?.builtin ?? [])].find((x) => x.id === c.voice)?.name ?? c.voice : null);
        const slots = talk.schedule.filter((x) => x.showId === show.id);
        const make = (air: boolean) =>
          void run(async () => {
            await saveFirst?.();
            await admin.produce(show.id, air);
          }, air ? `Making “${show.title}”. It goes on air by itself when it's ready.` : `Making “${show.title}”. It shows up under Episodes.`);
        if (editing !== show.id)
          return (
            <div className="card summary-card" key={show.id}>
              <div className="summary-text">
                <strong>{show.title || "Untitled show"}</strong>
                <span className="muted">
                  {show.format === "call-in" ? "Call-in" : "Conversation"} · {lengthLabel(show.durationMinutes)} · {show.host.name}
                  {voiceName(show.host) ? ` (${voiceName(show.host)})` : ""}
                  {show.guest ? ` & ${show.guest.name}${voiceName(show.guest) ? ` (${voiceName(show.guest)})` : ""}` : ""}
                </span>
                <span className="muted" style={{ display: "block" }}>
                  {slots.length ? slots.map((x) => `${x.days.map((d) => DAYS[d]).join(", ") || "No days"} at ${x.start}`).join(" · ") : "Not on the schedule yet"}
                </span>
              </div>
              <button className="small" onClick={() => setEditing(show.id)}>Edit</button>
              <button className="small primary" onClick={() => make(true)}>Make one and air it</button>
            </div>
          );
        return (
        <div className="card" key={show.id}>
          <div className="grid2">
            <Text label="Title" value={show.title} onChange={(title) => updateShow(i, { title })} />
            <Select
              label="Format"
              value={show.format}
              onChange={(format) => updateShow(i, { format: format as ShowTemplate["format"] })}
              options={[
                { value: "call-in", label: "Call-in (invented callers)" },
                { value: "conversation", label: "Conversation (cast discusses topics)" },
              ]}
            />
            <Select
              label="Episode length"
              value={String(show.durationMinutes)}
              onChange={(v) => updateShow(i, { durationMinutes: Number(v) })}
              options={[...new Set([15, 30, 45, 60, 90, 120, 180, show.durationMinutes])]
                .sort((a, b) => a - b)
                .map((m) => ({ value: String(m), label: lengthLabel(m) }))}
              hint="Every episode fills this whole slot on the schedule."
            />
            <Num
              label={`${show.format === "call-in" ? "Calls" : "Topics"} per episode${show.songsPerBreak !== null || !show.musicBreaks ? " (at least)" : ""}`}
              min={1}
              max={20}
              value={show.segments}
              onChange={(segments) => updateShow(i, { segments })}
            />
          </div>
          <Area label="Premise" value={show.premise} onChange={(premise) => updateShow(i, { premise })} />
          <ListField label="Topics (comma-separated)" value={show.topics} onChange={(topics) => updateShow(i, { topics })} />
          <CharacterFields label="Host" c={show.host} voicePick={voicePick} onChange={(host) => updateShow(i, { host })} />
          <Check label="Second voice (resident expert or co-host)" value={show.guest !== null} onChange={(on) => updateShow(i, { guest: on ? { name: "Guest", description: "", voiceEngine: "", voice: "" } : null })} />
          {show.guest && <CharacterFields label="Second voice" c={show.guest} voicePick={voicePick} onChange={(guest) => updateShow(i, { guest })} />}
          <ListField
            label="Voice styles (comma-separated)"
            value={show.voiceTags ?? []}
            onChange={(voiceTags) => updateShow(i, { voiceTags })}
            placeholder="e.g. educational, science, explainer"
            hint={
              (library?.clips ?? []).some((c) => c.tags?.length)
                ? "With Chatterbox, callers (and a second voice left on the default) get library voices with these tags first."
                : "With Chatterbox, callers get library voices with these tags first. Add the custom voices under Voice to get tagged ones."
            }
          />
          <Select
            label="Music between segments"
            value={!show.musicBreaks ? "none" : show.songsPerBreak === null ? "fill" : String(show.songsPerBreak)}
            onChange={(v) =>
              updateShow(i, v === "none" ? { musicBreaks: false } : { musicBreaks: true, songsPerBreak: v === "fill" ? null : Number(v) })
            }
            options={[
              { value: "fill", label: `Enough to fill ${show.durationMinutes} minutes (mostly music)` },
              { value: "1", label: "1 song per break (talk-heavy: more calls to fill the time)" },
              { value: "2", label: "2 songs per break" },
              { value: "3", label: "3 songs per break" },
              { value: "4", label: "4 songs per break" },
              { value: "none", label: "None: straight talk the whole way through" },
            ]}
          />
          <Check label="Say on air that it's entertainment and the cast is fictional (recommended)" value={show.disclaimer} onChange={(disclaimer) => updateShow(i, { disclaimer })} />
          <div className="row">
            <button style={{ flex: "0 0 auto" }} className="primary" onClick={() => setEditing(null)}>
              Done
            </button>
            <button style={{ flex: "0 0 auto" }} onClick={() => make(true)}>
              Make one and air it
            </button>
            <button style={{ flex: "0 0 auto" }} onClick={() => make(false)}>
              Make an episode
            </button>
            <button
              style={{ flex: "0 0 auto" }}
              onClick={() => void run(() => navigator.clipboard.writeText(JSON.stringify(show, null, 2)), "Copied the show as JSON. Paste it into another djarr, or share it.")}
            >
              Copy as JSON
            </button>
            <button style={{ flex: "0 0 auto" }} onClick={() => setTalk({ shows: talk.shows.filter((_, j) => j !== i), schedule: talk.schedule.filter((x) => x.showId !== show.id) })}>
              Remove show
            </button>
          </div>
        </div>
        );
      })}
      <div className="row" style={{ margin: ".8rem 0 1.4rem" }}>
        <button style={{ flex: "0 0 auto" }} className={gallery ? "" : "primary"} onClick={() => setGallery(!gallery)}>
          {gallery ? "Hide templates" : "Add a show from a template"}
        </button>
        <button
          style={{ flex: "0 0 auto" }}
          onClick={() =>
            addShow({ id: "new-show", title: "New show", format: "conversation", premise: "", durationMinutes: 60, segments: 4, topics: [], host: { name: "Host", description: "", voiceEngine: "", voice: "" }, guest: null, musicBreaks: true, songsPerBreak: null, voiceTags: [], disclaimer: true })
          }
        >
          Start from scratch
        </button>
        <button style={{ flex: "0 0 auto" }} onClick={() => setPasting(pasting === null ? "" : null)}>Paste a show (JSON)</button>
      </div>
      {showMsg && <div className={`status ${showMsg.ok ? "ok" : "bad"}`} style={{ marginBottom: ".8rem" }}>{showMsg.text}</div>}
      {pasting !== null && (
        <div className="card">
          <Area label="Show JSON (from Copy as JSON)" value={pasting} onChange={setPasting} />
          <button className="primary" disabled={!pasting.trim()} onClick={() => importShow(pasting)}>Add this show</button>
        </div>
      )}
      {gallery && (
        <div className="template-grid">
          {presets.map((p) => (
            <div className="card template" key={p.show.id}>
              <div className="row" style={{ alignItems: "baseline" }}>
                <strong style={{ flex: "1 1 auto" }}>{p.show.title}</strong>
                <span className="chip" style={{ flex: "0 0 auto" }}>{p.mix}</span>
              </div>
              <p className="muted" style={{ margin: ".3rem 0 .6rem" }}>{p.blurb}</p>
              <div className="muted" style={{ fontSize: ".85em", marginBottom: ".6rem" }}>
                {p.show.format === "call-in" ? "Call-in" : "Conversation"} · {p.show.durationMinutes} min · {p.show.host.name}
                {p.show.guest ? ` & ${p.show.guest.name}` : ""}
              </div>
              {(() => {
                const ready = withVoices(p, s.voice.engine, s.station.language);
                const v = (id: string) => [...(library?.kokoro ?? []), ...(library?.clips ?? [])].find((x) => x.id === id)?.name ?? id;
                return (
                  <>
                    {ready.host.voice && (
                      <div className="muted" style={{ fontSize: ".85em", marginBottom: ".6rem" }}>
                        Voices: {v(ready.host.voice)}
                        {ready.guest?.voice ? ` & ${v(ready.guest.voice)}` : ""}
                      </div>
                    )}
                    <button onClick={() => addShow(ready)}>{talk.shows.some((x) => x.id === p.show.id) ? "Add another" : "Add"}</button>
                  </>
                );
              })()}
            </div>
          ))}
        </div>
      )}

      <h2>Weekly schedule</h2>
      <p className="muted" style={{ marginTop: 0 }}>Times are in {s.station.timezone}. Each show runs for its length from the start time.</p>
      {talk.schedule.map((slot, i) => (
        <div className="card" key={i}>
          <div className="grid2">
            <Select label="Show" value={slot.showId} onChange={(showId) => setTalk({ schedule: talk.schedule.map((x, j) => (j === i ? { ...x, showId } : x)) })} options={talk.shows.map((x) => ({ value: x.id, label: x.title }))} />
            <Text label="Starts" type="time" value={slot.start} onChange={(start) => setTalk({ schedule: talk.schedule.map((x, j) => (j === i ? { ...x, start } : x)) })} />
          </div>
          <div className="slot-foot">
            <DayPicker value={slot.days} onChange={(days) => setTalk({ schedule: talk.schedule.map((x, j) => (j === i ? { ...x, days } : x)) })} />
            <button className="small" onClick={() => setTalk({ schedule: talk.schedule.filter((_, j) => j !== i) })}>Remove</button>
          </div>
        </div>
      ))}
      <div className="row" style={{ margin: ".8rem 0 1.4rem" }}>
        <button style={{ flex: "0 0 auto" }} disabled={!talk.shows.length} onClick={() => setTalk({ schedule: [...talk.schedule, { days: [5, 6], start: "22:00", showId: talk.shows[0]!.id }] })}>
          Add a time slot
        </button>
      </div>

    </>
  );
}
