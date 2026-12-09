import { useCallback, useEffect, useState } from "react";
import type { AiPlaylist, AiSong, EngineTrial } from "../api";
import type { SectionProps } from "./sections";
import { Check, ListField, Num, Select, Text } from "./fields";

type Status = Awaited<ReturnType<SectionProps["admin"]["ai"]>>;

const STATUS_LABEL: Record<AiPlaylist["status"], string> = { building: "Being made", live: "On air", archived: "Archive" };

function totals(p: AiPlaylist) {
  const t = { brief: 0, rendering: 0, ready: 0, failed: 0 };
  for (const c of Object.values(p.counts)) for (const k of Object.keys(t) as (keyof typeof t)[]) t[k] += c[k];
  return t;
}

/** The AI music channel: genres, the engine, the nightly render window, and monthly playlists. */
export function AiMusicSection({ s, set, admin, saveFirst }: SectionProps) {
  const ai = s.aiMusic;
  const [status, setStatus] = useState<Status | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [open, setOpen] = useState<{ playlist: AiPlaylist; songs: AiSong[] } | null>(null);
  const [lyrics, setLyrics] = useState<AiSong | null>(null);
  const [trial, setTrial] = useState<EngineTrial | null>(null);
  const [trialAudio, setTrialAudio] = useState<string | null>(null);

  // While a test song is being made, check on it every few seconds.
  useEffect(() => {
    if (trial?.state !== "running") return;
    const timer = setInterval(async () => {
      const t = await admin.aiTrial().catch(() => null);
      if (!t) return;
      setTrial(t);
      if (t.state === "done") setTrialAudio(await admin.aiTrialAudio().catch(() => null));
    }, 3000);
    return () => clearInterval(timer);
  }, [trial?.state, admin]);
  const startTrial = async () => {
    setTrialAudio(null);
    try {
      await admin.aiTrialStart();
    } catch {
      // Already running: just follow it.
    }
    setTrial(await admin.aiTrial());
  };

  const load = useCallback(() => void admin.ai().then(setStatus).catch(() => undefined), [admin]);
  useEffect(() => {
    load();
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, [load]);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      setMessage({ ok: true, text: ok });
      load();
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
    }
  };
  const openPlaylist = async (p: AiPlaylist) => setOpen({ playlist: p, songs: (await admin.aiSongs(p.id)).items });
  const engine = (patch: Partial<typeof ai.engine>) => set("aiMusic", { engine: { ...ai.engine, ...patch } });

  return (
    <>
      <Check label="Run the AI music channel (a third stream)" value={ai.enabled} onChange={(enabled) => set("aiMusic", { enabled })} />
      <p className="muted" style={{ marginTop: 0 }}>
        Your brain writes original songs (title, sound, tempo and lyrics in the station language) and a music model on your own GPU
        renders them overnight. A new playlist replaces the old one every {ai.rotationDays} days; songs play in genre blocks.
      </p>

      <h2 style={{ marginTop: "1.2rem" }}>Genres</h2>
      <ListField
        label="Genre blocks, in on-air order (comma-separated)"
        value={ai.genres}
        onChange={(genres) => set("aiMusic", { genres })}
        hint="The default is the five most popular genres worldwide: pop, hip-hop, rock, electronic and R&B."
      />
      <details className="more">
        <summary>Songs and the monthly rotation</summary>
      <div className="grid2">
        <Num label="Songs per genre each month" min={1} max={60} value={ai.songsPerGenre} onChange={(songsPerGenre) => set("aiMusic", { songsPerGenre })} />
        <Num label="Song length (seconds)" min={30} max={360} value={ai.songSeconds} onChange={(songSeconds) => set("aiMusic", { songSeconds })} />
        <Num label="Minutes per genre block" min={15} max={1440} value={ai.blockMinutes} onChange={(blockMinutes) => set("aiMusic", { blockMinutes })} />
        <Num
          label="Instrumental songs (%)"
          min={0}
          max={100}
          value={Math.round(ai.instrumentalShare * 100)}
          onChange={(v) => set("aiMusic", { instrumentalShare: Math.min(100, Math.max(0, v)) / 100 })}
        />
      </div>

      <Check label="Announce each genre block in the station voice" value={ai.announceBlocks} onChange={(announceBlocks) => set("aiMusic", { announceBlocks })} />

      <div className="grid2">
        <Num label="Replace the playlist every (days)" min={1} max={365} value={ai.rotationDays} onChange={(rotationDays) => set("aiMusic", { rotationDays })} />
        <Num label="Start the next one this many days early" min={0} max={60} value={ai.leadDays} onChange={(leadDays) => set("aiMusic", { leadDays })} />
        <Text label="Render from (station time)" type="time" value={ai.renderWindow.start} onChange={(start) => set("aiMusic", { renderWindow: { ...ai.renderWindow, start } })} />
        <Text label="Render until" type="time" value={ai.renderWindow.end} onChange={(end) => set("aiMusic", { renderWindow: { ...ai.renderWindow, end } })} />
      </div>
      <Check label="Keep replaced playlists as an archive (otherwise delete them)" value={ai.keepArchive} onChange={(keepArchive) => set("aiMusic", { keepArchive })} />
      {ai.keepArchive && <Num label="Archived playlists to keep" min={1} max={24} value={ai.archiveLimit} onChange={(archiveLimit) => set("aiMusic", { archiveLimit })} />}
      </details>

      <h2>Music engine</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        ACE-Step 1.5 (MIT licence). Start it with <code>docker compose --profile aimusic up -d</code> on an NVIDIA GPU or <code>--profile aimusic-intel</code> on an Intel Arc, or point
        this at one elsewhere on your network.
      </p>
      <div className="grid2">
        <Text label="Engine URL" value={ai.engine.url} onChange={(url) => engine({ url })} />
      </div>
      <details className="more">
        <summary>Engine settings</summary>
      <div className="grid2">
        <Text label="API key (optional)" type="password" value={ai.engine.apiKey} onChange={(apiKey) => engine({ apiKey })} />
        <Text label="Model (empty = engine default)" value={ai.engine.model} placeholder="acestep-v15-turbo" onChange={(model) => engine({ model })} />
        <Num label="Diffusion steps" min={1} max={200} value={ai.engine.steps} onChange={(steps) => engine({ steps })} hint="8 for turbo models; 32 to 64 for base models." />
        <Select
          label="Audio format"
          value={ai.engine.format}
          onChange={(format) => engine({ format: format as typeof ai.engine.format })}
          options={[
            { value: "flac", label: "FLAC (lossless, works everywhere)" },
            { value: "mp3", label: "MP3 (smaller; the engine needs torchcodec)" },
            { value: "wav", label: "WAV (biggest)" },
          ]}
        />
      </div>
      <Check label="Let the engine plan each song (better music; needs its planner model and a GPU with 8 GB or more)" value={ai.engine.thinking} onChange={(thinking) => engine({ thinking })} />
      </details>
      <div className="row" style={{ marginBottom: "1rem" }}>
        <button style={{ flex: "0 0 auto" }} onClick={() => void run(async () => { await saveFirst?.(); if (!(await admin.aiTestEngine()).ok) throw new Error("The engine didn't answer. Is it running, and is the URL right?"); }, "The engine is online.")}>
          Test the engine
        </button>
        <button style={{ flex: "0 0 auto" }} disabled={trial?.state === "running"} onClick={() => void saveFirst?.().then(startTrial)}>
          Make a test song
        </button>
        <span className={status?.engine.online ? "ok" : "muted"}>{status ? (status.engine.online ? "Online" : "Offline") : ""}</span>
      </div>
      {trial && trial.state !== "idle" && (
        <div className={`status ${trial.state === "failed" ? "bad" : trial.state === "done" ? "ok" : ""}`} style={{ marginBottom: "1rem" }}>
          {trial.state === "running" && <>{trial.step}… The first song after a restart also loads the models, so give it a few minutes.</>}
          {trial.state === "failed" && <>The test song failed after {trial.seconds}s: {trial.error}</>}
          {trial.state === "done" && <>It works. 15 seconds of music took {trial.seconds}s.</>}
          {trialAudio && <audio controls src={trialAudio} style={{ display: "block", width: "100%", marginTop: ".5rem" }} />}
        </div>
      )}

      <h2>Playlists</h2>
      {message && <div className={`status ${message.ok ? "ok" : "bad"}`}>{message.text}</div>}
      {status && (
        <p className="muted" style={{ marginTop: 0 }}>
          {status.activity ??
            (!status.playlists.length
              ? status.enabled
                ? "The first playlist gets planned within a few minutes of switching the channel on. Or press Start the next playlist now."
                : "Switch the channel on and save to plan the first playlist."
              : status.playlists.every((p) => p.complete || p.status === "archived")
              ? "Every song is ready."
              : status.rendering
                ? "Starting the next song…"
                : `Waiting for the render window (${ai.renderWindow.start} to ${ai.renderWindow.end}).`)}
          {status.nextRotation ? ` Next rotation: ${new Date(status.nextRotation).toLocaleDateString()}.` : ""}
        </p>
      )}
      <div className="row" style={{ marginBottom: ".8rem" }}>
        <button style={{ flex: "0 0 auto" }} disabled={!status?.enabled} onClick={() => void run(() => admin.aiNewPlaylist(), "Started the next playlist.")}>
          Start the next playlist now
        </button>
        <button style={{ flex: "0 0 auto" }} disabled={!status?.enabled} onClick={() => void run(() => admin.aiRenderNow(!status?.renderNow), status?.renderNow ? "Back to the nightly window." : "Rendering now, until this playlist is done.")}>
          {status?.renderNow ? "Wait for the night" : "Render now"}
        </button>
      </div>
      {status?.playlists.map((p) => {
        const t = totals(p);
        const total = t.brief + t.rendering + t.ready + t.failed;
        return (
          <div className="card" key={p.id}>
            <div className="row">
              <div style={{ flex: "1 1 14rem" }}>
                <strong>{p.label}</strong> <span className="muted">· {STATUS_LABEL[p.status]}</span>
                <div className="muted" style={{ fontSize: ".85rem" }}>
                  {t.ready} of {Math.max(total, p.genres.length * ai.songsPerGenre)} songs ready
                  {t.failed ? ` · ${t.failed} failed` : ""} · {p.genres.join(", ")}
                </div>
              </div>
              <button style={{ flex: "0 0 auto" }} onClick={() => void openPlaylist(p)}>Songs</button>
              {p.status !== "live" && t.ready > 0 && (
                <button style={{ flex: "0 0 auto" }} onClick={() => void run(() => admin.aiGoLive(p.id), "On air now.")}>Put on air</button>
              )}
              {t.failed > 0 && <button style={{ flex: "0 0 auto" }} onClick={() => void run(() => admin.aiRetry(p.id), "Failed songs will be tried again.")}>Retry failed</button>}
              {p.status !== "live" && <button style={{ flex: "0 0 auto" }} onClick={() => void run(() => admin.aiDeletePlaylist(p.id), "Deleted.")}>Delete</button>}
            </div>
          </div>
        );
      })}

      {open && (
        <div className="card">
          <div className="row">
            <h2 style={{ flex: "1 1 auto", margin: 0 }}>{open.playlist.label}</h2>
            <button style={{ flex: "0 0 auto" }} onClick={() => setOpen(null)}>Close</button>
          </div>
          <ol className="history">
            {open.songs.map((x) => (
              <li key={x.id}>
                <strong>{x.title}</strong> <span className="muted">· {x.genre} · {x.status === "failed" ? `failed: ${x.error}` : x.status}{x.plays ? ` · played ${x.plays}×` : ""}</span>{" "}
                <button onClick={() => setLyrics(x)}>{x.instrumental ? "Sound" : "Lyrics"}</button>{" "}
                {x.status !== "rendering" && (
                  <button
                    onClick={() =>
                      void run(async () => {
                        await admin.aiDeleteSong(x.id);
                        await openPlaylist(open.playlist);
                      }, "Removed. A new song will be written in its place.")
                    }
                  >
                    Replace
                  </button>
                )}
              </li>
            ))}
          </ol>
        </div>
      )}
      {lyrics && (
        <div className="card">
          <div className="row">
            <h2 style={{ flex: "1 1 auto", margin: 0 }}>{lyrics.title}</h2>
            <button style={{ flex: "0 0 auto" }} onClick={() => setLyrics(null)}>Close</button>
          </div>
          <p className="muted">{lyrics.caption}{lyrics.bpm ? ` · ${lyrics.bpm} BPM` : ""}{lyrics.keyScale ? ` · ${lyrics.keyScale}` : ""}</p>
          {!lyrics.instrumental && <pre style={{ whiteSpace: "pre-wrap", fontFamily: "inherit" }}>{lyrics.lyrics}</pre>}
        </div>
      )}
    </>
  );
}
