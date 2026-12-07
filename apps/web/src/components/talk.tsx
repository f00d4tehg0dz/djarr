import { useCallback, useEffect, useState } from "react";
import type { EpisodeSummary, ShowTemplate, TalkCharacter } from "../api";
import type { SectionProps } from "./sections";
import { Area, Check, ListField, Num, Select, Text } from "./fields";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function CharacterFields({ label, c, onChange }: { label: string; c: TalkCharacter; onChange: (c: TalkCharacter) => void }) {
  return (
    <>
      <div className="grid2">
        <Text label={`${label}: name`} value={c.name} onChange={(name) => onChange({ ...c, name })} />
        <Text label={`${label}: voice (optional)`} value={c.voice} placeholder="e.g. am_michael" onChange={(voice) => onChange({ ...c, voice })} />
      </div>
      <Area label={`${label}: who they are`} value={c.description} onChange={(description) => onChange({ ...c, description })} />
    </>
  );
}

/** The talk channel: shows, the weekly schedule, and episodes. */
export function TalkSection({ s, set, put, admin }: SectionProps) {
  const talk = s.talk;
  const [episodes, setEpisodes] = useState<{ producing: boolean; airing: { episodeId: string } | null; items: EpisodeSummary[] } | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [transcript, setTranscript] = useState<{ title: string; transcript: { label: string; lines: { name: string; text: string }[] }[] } | null>(null);

  const load = useCallback(() => void admin.talkEpisodes().then(setEpisodes).catch(() => undefined), [admin]);
  useEffect(() => {
    load();
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, [load]);

  const setTalk = (patch: Partial<typeof talk>) => put("talk", { ...talk, ...patch });
  const updateShow = (i: number, patch: Partial<ShowTemplate>) => setTalk({ shows: talk.shows.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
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
      <div className="grid2">
        <Num label="Start making an episode this many hours ahead" min={1} max={72} value={talk.produceAheadHours} onChange={(produceAheadHours) => set("talk", { produceAheadHours })} />
        <Num label="Episodes to keep" min={1} max={200} value={talk.keepEpisodes} onChange={(keepEpisodes) => set("talk", { keepEpisodes })} />
      </div>
      <Check label="Replay recent episodes between shows (otherwise music)" value={talk.reruns} onChange={(reruns) => set("talk", { reruns })} />

      <h2 style={{ marginTop: "1.2rem" }}>Shows</h2>
      {talk.shows.map((show, i) => (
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
            <Num label="Length (minutes)" min={10} max={180} value={show.durationMinutes} onChange={(durationMinutes) => updateShow(i, { durationMinutes })} />
            <Num label={show.format === "call-in" ? "Calls per episode" : "Topics per episode"} min={1} max={10} value={show.segments} onChange={(segments) => updateShow(i, { segments })} />
          </div>
          <Area label="Premise" value={show.premise} onChange={(premise) => updateShow(i, { premise })} />
          <ListField label="Topics (comma-separated)" value={show.topics} onChange={(topics) => updateShow(i, { topics })} />
          <CharacterFields label="Host" c={show.host} onChange={(host) => updateShow(i, { host })} />
          <Check label="Second voice (resident expert or co-host)" value={show.guest !== null} onChange={(on) => updateShow(i, { guest: on ? { name: "Guest", description: "", voiceEngine: "", voice: "" } : null })} />
          {show.guest && <CharacterFields label="Second voice" c={show.guest} onChange={(guest) => updateShow(i, { guest })} />}
          <Check label="Music between segments" value={show.musicBreaks} onChange={(musicBreaks) => updateShow(i, { musicBreaks })} />
          <Check label="Say on air that it's entertainment and the cast is fictional (recommended)" value={show.disclaimer} onChange={(disclaimer) => updateShow(i, { disclaimer })} />
          <div className="row">
            <button style={{ flex: "0 0 auto" }} className="primary" onClick={() => void run(() => admin.produce(show.id), "Making an episode. Save first if you changed the show.")}>
              Make an episode now
            </button>
            <button style={{ flex: "0 0 auto" }} onClick={() => setTalk({ shows: talk.shows.filter((_, j) => j !== i), schedule: talk.schedule.filter((x) => x.showId !== show.id) })}>
              Remove show
            </button>
          </div>
        </div>
      ))}
      <div className="row" style={{ margin: ".8rem 0 1.4rem" }}>
        <button
          style={{ flex: "0 0 auto" }}
          onClick={() => {
            let id = "new-show";
            for (let n = 2; talk.shows.some((x) => x.id === id); n++) id = `new-show-${n}`;
            setTalk({
              shows: [
                ...talk.shows,
                { id, title: "New show", format: "conversation", premise: "", durationMinutes: 60, segments: 4, topics: [], host: { name: "Host", description: "", voiceEngine: "", voice: "" }, guest: null, musicBreaks: true, disclaimer: true },
              ],
            });
          }}
        >
          Add a show
        </button>
      </div>

      <h2>Weekly schedule</h2>
      <p className="muted" style={{ marginTop: 0 }}>Times are in {s.station.timezone}. Each show runs for its length from the start time.</p>
      {talk.schedule.map((slot, i) => (
        <div className="card" key={i}>
          <div className="grid2">
            <Select label="Show" value={slot.showId} onChange={(showId) => setTalk({ schedule: talk.schedule.map((x, j) => (j === i ? { ...x, showId } : x)) })} options={talk.shows.map((x) => ({ value: x.id, label: x.title }))} />
            <Text label="Starts" type="time" value={slot.start} onChange={(start) => setTalk({ schedule: talk.schedule.map((x, j) => (j === i ? { ...x, start } : x)) })} />
          </div>
          <div className="row" style={{ marginBottom: ".8rem" }}>
            {DAYS.map((d, n) => (
              <label key={d} className="check" style={{ flex: "0 0 auto", marginBottom: 0 }}>
                <input
                  type="checkbox"
                  checked={slot.days.includes(n)}
                  onChange={(e) =>
                    setTalk({ schedule: talk.schedule.map((x, j) => (j === i ? { ...x, days: e.target.checked ? [...x.days, n].sort() : x.days.filter((y) => y !== n) } : x)) })
                  }
                />
                {d}
              </label>
            ))}
          </div>
          <button onClick={() => setTalk({ schedule: talk.schedule.filter((_, j) => j !== i) })}>Remove</button>
        </div>
      ))}
      <div className="row" style={{ margin: ".8rem 0 1.4rem" }}>
        <button style={{ flex: "0 0 auto" }} disabled={!talk.shows.length} onClick={() => setTalk({ schedule: [...talk.schedule, { days: [5, 6], start: "22:00", showId: talk.shows[0]!.id }] })}>
          Add a time slot
        </button>
      </div>

      <h2>Episodes</h2>
      {message && <div className={`status ${message.ok ? "ok" : "bad"}`}>{message.text}</div>}
      {!episodes?.items.length && <p className="muted">No episodes yet.</p>}
      {episodes?.items.map((e) => (
        <div className="card" key={e.id}>
          <div className="row">
            <div style={{ flex: "1 1 14rem" }}>
              <strong>{talk.shows.find((x) => x.id === e.showId)?.title ?? e.showId}: {e.title}</strong>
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
                <button style={{ flex: "0 0 auto" }} onClick={() => void run(() => admin.airEpisode(e.id), "It goes on air after the current segment.")}>Air now</button>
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
    </>
  );
}
