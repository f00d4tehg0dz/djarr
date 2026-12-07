import { useCallback, useEffect, useRef, useState } from "react";
import { api, HttpError, type HistoryItem, type OnAir, type Station } from "../api";
import { strings, type Strings } from "../i18n";

type Channel = "radio" | "talk" | "ai";

function readKey(): string {
  const fromUrl = new URLSearchParams(location.search).get("key");
  if (fromUrl) {
    document.cookie = `djarr_key=${encodeURIComponent(fromUrl)}; Path=/; Max-Age=31536000; SameSite=Lax`;
    localStorage.setItem("djarr_key", fromUrl);
    return fromUrl;
  }
  return localStorage.getItem("djarr_key") ?? "";
}

export function Listen() {
  const [station, setStation] = useState<Station | null>(null);
  const [locked, setLocked] = useState(false);
  const [key, setKey] = useState(readKey);
  const [onAir, setOnAir] = useState<OnAir | null>(null);
  const [host, setHost] = useState<{ name: string | null; show: string | null } | null>(null);
  const [lastScript, setLastScript] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [channel, setChannel] = useState<Channel>("radio");
  const [talkOnAir, setTalkOnAir] = useState<OnAir | null>(null);
  const [aiOnAir, setAiOnAir] = useState<OnAir | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const t = strings(station?.language ?? navigator.language);

  const refresh = useCallback(async () => {
    try {
      const [now, hist] = await Promise.all([api.nowPlaying(), api.history()]);
      setLocked(false);
      if (now.onAir) setHost({ name: now.onAir.host, show: now.onAir.show });
      if (now.onAir?.kind === "voice" || now.onAir?.kind === "news") setLastScript(now.onAir.script);
      else if (now.onAir?.kind !== "jingle") setOnAir(now.onAir);
      setHistory(hist.items.filter((i) => i.kind === "track"));
    } catch (err) {
      if (err instanceof HttpError && err.status === 401) setLocked(true);
    }
  }, []);

  useEffect(() => {
    api.station().then((s) => {
      setStation(s);
      document.title = s.name;
      document.documentElement.lang = s.language;
    });
  }, []);

  useEffect(() => {
    if (!station || (station.requiresPassword && !key)) {
      if (station?.requiresPassword) setLocked(true);
      return;
    }
    void refresh();
    const events = new EventSource("/api/events");
    events.addEventListener("talk-on-air", (e) => {
      const item = JSON.parse((e as MessageEvent).data) as OnAir | null;
      if (item) setTalkOnAir(item);
    });
    events.addEventListener("ai-on-air", (e) => {
      const item = JSON.parse((e as MessageEvent).data) as OnAir | null;
      if (item) setAiOnAir(item);
    });
    events.addEventListener("on-air", (e) => {
      const item = JSON.parse((e as MessageEvent).data) as OnAir | null;
      if (!item) return;
      if (item.host) setHost({ name: item.host, show: item.show });
      if (item.kind === "voice" || item.kind === "news") setLastScript(item.script);
      else if (item.kind !== "jingle") {
        setOnAir(item);
        void api.history().then((h) => setHistory(h.items.filter((i) => i.kind === "track")));
      }
    });
    events.onerror = () => void refresh();
    return () => events.close();
  }, [station, key, refresh]);

  // Someone who was listening last time picks up where they left off. Browsers
  // only allow this once they trust the site; otherwise the big button waits.
  const resumed = useRef(false);
  useEffect(() => {
    if (resumed.current || !station || locked || (station.requiresPassword && !key)) return;
    resumed.current = true;
    if (localStorage.getItem("djarr_listening") === "1") play("radio");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [station, locked, key]);

  // Lock-screen and headset controls on phones.
  useEffect(() => {
    if (!("mediaSession" in navigator) || !station) return;
    const item = channel === "talk" ? talkOnAir : channel === "ai" ? aiOnAir : onAir;
    const album = channel === "talk" && station.talk.enabled ? station.talk.name : channel === "ai" && station.ai.enabled ? station.ai.name : station.name;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: item?.title || station.name,
      artist: item?.artist || (channel === "radio" ? host?.name : null) || station.dj,
      album,
      artwork:
        channel === "ai" && aiOnAir?.aiSongId
          ? [{ src: `/api/ai/songs/${aiOnAir.aiSongId}/cover.png`, sizes: "512x512", type: "image/png" }]
          : [{ src: "/icon.svg", sizes: "512x512", type: "image/svg+xml" }],
    });
  }, [onAir, talkOnAir, aiOnAir, channel, station, host]);

  function stop() {
    const el = audio.current;
    if (!el) return;
    el.pause();
    el.removeAttribute("src");
    el.load();
    setPlaying(false);
  }

  function toggle() {
    if (playing) {
      stop();
      localStorage.removeItem("djarr_listening");
    } else play(channel);
  }

  function switchChannel(c: Channel) {
    if (c === channel) return;
    setChannel(c);
    if (playing) {
      stop();
      play(c);
    }
  }

  function play(c: Channel) {
    const el = audio.current;
    if (!el || !station) return;
    const streamUrl =
      c === "talk" && station.talk.enabled ? station.talk.streamUrl : c === "ai" && station.ai.enabled ? station.ai.streamUrl : station.streamUrl;
    // Always join the live broadcast, never resume a stale buffer.
    const u = new URL(streamUrl, location.href);
    if (key) u.searchParams.set("key", key);
    u.searchParams.set("t", String(Date.now()));
    el.src = u.toString();
    setBuffering(true);
    void el.play().then(() => {
      setPlaying(true);
      localStorage.setItem("djarr_listening", "1");
    }).catch(() => setPlaying(false)).finally(() => setBuffering(false));
  }

  if (!station) return <main className="muted">…</main>;
  if (locked) return <Unlock station={station} onKey={(k) => { setKey(k); setLocked(false); }} label={t.password} enter={t.enter} />;

  const djName = host?.name ?? station.dj;
  const showName = host?.show ?? station.show;
  const now = channel === "talk" ? talkOnAir : channel === "ai" ? aiOnAir : onAir;
  const art = channel === "ai" && aiOnAir?.aiSongId ? `/api/ai/songs/${aiOnAir.aiSongId}/cover.png` : null;

  return (
    <div className={`stage${playing ? " is-playing" : ""}`}>
      <div className="glow" aria-hidden />
      <main>
        <header className="top">
          <img src="/icon.svg" alt="" width={40} height={40} />
          <div className="top-text">
            <h1>{station.name}</h1>
            <div className="muted tagline">
              {station.tagline || [fill(t.pickedBy, { dj: djName }), station.djBio].filter(Boolean).join(", ")}
              {showName ? ` · ${showName}` : ""}
            </div>
          </div>
          <span className={`live${playing ? " on" : ""}`}>{t.live}</span>
        </header>

        {(station.talk.enabled || station.ai.enabled) && (
          <nav className="tabs segmented" aria-label="Channel">
            <button className={channel === "radio" ? "active" : ""} onClick={() => switchChannel("radio")}>{t.music}</button>
            {station.talk.enabled && <button className={channel === "talk" ? "active" : ""} onClick={() => switchChannel("talk")}>{t.talk}</button>}
            {station.ai.enabled && <button className={channel === "ai" ? "active" : ""} onClick={() => switchChannel("ai")}>{t.ai}</button>}
          </nav>
        )}

        <section className="hero">
          <div className="deck">
            <div className="disc" style={art ? { backgroundImage: `url(${art})` } : undefined} aria-hidden />
            <button
              className="play-button"
              onClick={toggle}
              disabled={buffering}
              aria-label={buffering ? t.connecting : playing ? t.stop : t.tuneIn}
            >
              {buffering ? <span className="spinner" /> : playing ? <StopIcon /> : <PlayIcon />}
            </button>
          </div>
          <div className="hero-text">
            <div className="label">{t.onAir}{playing && <Bars />}</div>
            {channel === "ai" ? (
              <div className="title">{now?.title ?? "…"}</div>
            ) : channel === "radio" ? (
              <>
                <div className="title">{now?.title ?? "…"}</div>
                {now?.artist && <div className="artist">{now.artist}</div>}
              </>
            ) : (
              <div className="title small">{station.talk.enabled && station.talk.name}</div>
            )}
            {!playing && !buffering && <div className="prompt">{t.tapToListen}</div>}
          </div>
        </section>
        <audio ref={audio} preload="none" onPause={() => setPlaying(false)} />

        {channel === "talk" ? (
          <TalkPanel t={t} playing={playing} live={talkOnAir} onLive={setTalkOnAir} />
        ) : channel === "ai" ? (
          <AiPanel t={t} playing={playing} live={aiOnAir} onLive={setAiOnAir} />
        ) : (
          <>
            <section className="card host">
              <div className="avatar" aria-hidden>{initials(djName)}</div>
              <div>
                <div className="host-name">{djName}</div>
                {station.djBio && <div className="muted">{station.djBio}</div>}
                {lastScript && <div className="bubble">“{lastScript}”</div>}
              </div>
            </section>

            {station.requestsEnabled && <RequestBox t={t} />}

            <section className="card">
              <div className="label">{t.recent}</div>
              <ol className="history">
                {history.slice(0, 10).map((h, i) => (
                  <li key={`${h.started_at}-${i}`}>{h.artist ? `${h.title} · ${h.artist}` : h.title}</li>
                ))}
              </ol>
            </section>
          </>
        )}
      </main>
    </div>
  );
}

function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => values[k] ?? "");
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "DJ";
}

function PlayIcon() {
  return <svg viewBox="0 0 24 24" width="34" height="34" aria-hidden><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" fill="currentColor" /></svg>;
}

function StopIcon() {
  return <svg viewBox="0 0 24 24" width="30" height="30" aria-hidden><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" /></svg>;
}

function Bars() {
  return <span className="bars" aria-hidden><i /><i /><i /><i /></span>;
}

function Unlock({ station, onKey, label, enter }: { station: Station; onKey: (k: string) => void; label: string; enter: string }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  return (
    <main>
      <h1>{station.name}</h1>
      <form
        className="card"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            const r = await api.login(password);
            if (r.key) localStorage.setItem("djarr_key", r.key);
            onKey(r.key ?? "");
          } catch (err) {
            setError((err as Error).message);
          }
        }}
      >
        <h2>{label}</h2>
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
        <div className="row" style={{ marginTop: ".6rem" }}>
          <button className="primary">{enter}</button>
        </div>
        <div className="status bad">{error}</div>
      </form>
    </main>
  );
}

function RequestBox({ t }: { t: ReturnType<typeof strings> }) {
  const [text, setText] = useState("");
  const [name, setName] = useState(() => localStorage.getItem("djarr_name") ?? "");
  const [status, setStatus] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setStatus(t.sending);
    try {
      localStorage.setItem("djarr_name", name);
      const r = await api.request(text, name);
      setText("");
      setStatus(t.looking);
      // Follow the request until the DJ has an answer.
      for (let i = 0; i < 20; i++) {
        await new Promise((res) => setTimeout(res, 1500));
        const s = await api.requestStatus(r.id);
        if (s.status !== "pending") {
          setStatus(s.note ?? s.status);
          return;
        }
      }
    } catch (err) {
      setStatus((err as Error).message);
    }
  }

  return (
    <section className="card">
      <div className="label">{t.ask}</div>
      <form className="row" style={{ marginTop: ".5rem" }} onSubmit={submit}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={t.askPlaceholder} maxLength={300} required style={{ flex: "3 1 14rem" }} />
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t.name} maxLength={40} />
        <button className="primary" style={{ flex: "0 0 auto" }}>{t.send}</button>
      </form>
      <div className="status">{status}</div>
    </section>
  );
}

function TalkPanel({ t, playing, live, onLive }: { t: Strings; playing: boolean; live: OnAir | null; onLive: (o: OnAir | null) => void }) {
  const [episode, setEpisode] = useState<{ title: string; show: string } | null>(null);
  const [upcoming, setUpcoming] = useState<{ show: string; host: string; guest: string | null; start: string }[]>([]);
  useEffect(() => {
    const load = () =>
      void api.talkNow().then((r) => {
        onLive(r.onAir);
        setEpisode(r.episode);
      }).catch(() => undefined);
    load();
    void api.talkSchedule().then((r) => setUpcoming(r.upcoming.slice(0, 6))).catch(() => undefined);
    const timer = setInterval(load, 15_000);
    return () => clearInterval(timer);
  }, [onLive]);
  const fmt = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
  return (
    <>
      <section className="card">
        <div className="label">{playing && <span className="dot" />}{t.onAir}</div>
        <div className="big">{episode ? `${episode.show}: ${episode.title}` : live?.show ?? "…"}</div>
        {live && <div className="script">{live.kind === "talk" ? live.script : live.artist ? `♪ ${live.title} · ${live.artist}` : `♪ ${live.title}`}</div>}
        {(episode || live?.kind === "talk") && <p className="muted" style={{ marginBottom: 0, fontSize: ".85rem" }}>{t.talkNote}</p>}
      </section>
      {upcoming.length > 0 && (
        <section className="card">
          <div className="label">{t.upNext}</div>
          <ol className="history">
            {upcoming.map((u, i) => (
              <li key={i}>{fmt.format(new Date(u.start))} · {u.show} <span className="muted">({[u.host, u.guest].filter(Boolean).join(" & ")})</span></li>
            ))}
          </ol>
        </section>
      )}
    </>
  );
}

function AiPanel({ t, playing, live, onLive }: { t: Strings; playing: boolean; live: OnAir | null; onLive: (o: OnAir | null) => void }) {
  const [song, setSong] = useState<{ title: string; genre: string; lyrics: string; instrumental: boolean; cover?: string } | null>(null);
  const [playlist, setPlaylist] = useState<string | null>(null);
  const [blocks, setBlocks] = useState<{ genre: string; start: string }[]>([]);
  const [showLyrics, setShowLyrics] = useState(false);
  const title = live?.title;
  useEffect(() => {
    void api.aiNow().then((r) => {
      if (r.onAir && r.onAir.title !== title) onLive(r.onAir);
      setSong(r.song);
      setPlaylist(r.playlist);
    }).catch(() => undefined);
    void api.aiSchedule().then((r) => setBlocks(r.blocks.slice(1, 6))).catch(() => undefined);
  }, [title, onLive]);
  const fmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  return (
    <>
      <section className="card">
        <div className="label">{[live?.show ?? song?.genre, playlist].filter(Boolean).join(" · ")}</div>
        {song && (song.instrumental ? (
          <div className="script">♪ {t.instrumental}</div>
        ) : (
          <>
            <button style={{ marginTop: ".6rem" }} onClick={() => setShowLyrics(!showLyrics)}>{t.lyrics}</button>
            {showLyrics && <pre className="script" style={{ whiteSpace: "pre-wrap", fontFamily: "inherit" }}>{song.lyrics}</pre>}
          </>
        ))}
        <p className="muted" style={{ marginBottom: 0, fontSize: ".85rem" }}>{t.aiNote}</p>
      </section>
      {blocks.length > 0 && (
        <section className="card">
          <div className="label">{t.upNext}</div>
          <ol className="history">
            {blocks.map((b, i) => (
              <li key={i}>{fmt.format(new Date(b.start))} · {b.genre}</li>
            ))}
          </ol>
        </section>
      )}
    </>
  );
}
