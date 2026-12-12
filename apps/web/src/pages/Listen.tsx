import { useCallback, useEffect, useRef, useState } from "react";
import { Tuner } from "../components/tuner";
import { api, HttpError, type HistoryItem, type OnAir, type Station } from "../api";
import { strings, type Strings } from "../i18n";
import { BACKEND, backendUrl } from "../backend";

/** "radio" (the main station), "talk", "ai", or "station-N" for an extra music station. */
type Channel = string;

const slotOf = (c: Channel): number | null => {
  const m = /^station-(\d+)$/.exec(c);
  return m ? Number(m[1]) : null;
};

function readKey(): string {
  const fromUrl = new URLSearchParams(location.search).get("key");
  if (fromUrl) {
    document.cookie = `djarr_key=${encodeURIComponent(fromUrl)}; Path=/; Max-Age=31536000; SameSite=Lax`;
    localStorage.setItem("djarr_key", fromUrl);
    return fromUrl;
  }
  return localStorage.getItem("djarr_key") ?? "";
}

function readVolume(): number {
  const v = Number(localStorage.getItem("djarr_volume"));
  return localStorage.getItem("djarr_volume") !== null && v >= 0 && v <= 1 ? v : 0.8;
}

/** Cover art for whatever's on: the AI song's cover, or the library song's album art. */
function artFor(item: OnAir | null | undefined): string | null {
  if (!item) return null;
  if (item.aiSongId) return backendUrl(`/api/ai/songs/${item.aiSongId}/cover.png`, { key: true });
  if (item.trackId) return backendUrl(`/api/art/${item.trackId}`, { key: true });
  return null;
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
  // A shared link (?station=talk) wins over the station you listened to last.
  const [channel, setChannel] = useState<Channel>(() => linkedChannel() ?? localStorage.getItem("djarr_channel") ?? "radio");
  const [copied, setCopied] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [talkOnAir, setTalkOnAir] = useState<OnAir | null>(null);
  const [aiOnAir, setAiOnAir] = useState<OnAir | null>(null);
  const [stationOnAir, setStationOnAir] = useState<Record<number, OnAir>>({});
  const [volume, setVolume] = useState(readVolume);
  const [muted, setMuted] = useState(() => localStorage.getItem("djarr_muted") === "1");
  const audio = useRef<HTMLAudioElement>(null);
  const t = strings(station?.language ?? navigator.language);

  // Keep the address bar pointing at this station, so copying it shares it.
  useEffect(() => {
    const url = new URL(location.href);
    if (channel === "radio") url.searchParams.delete("station");
    else url.searchParams.set("station", channel);
    if (url.href !== location.href) window.history.replaceState(window.history.state, "", url);
  }, [channel]);

  // Locked stations: "none" until you sign in; guests only get the talk and AI channels.
  const you = station ? (station.you ?? (station.requiresPassword && !key ? "none" : "full")) : null;
  const guest = you === "guest";

  const refresh = useCallback(async () => {
    if (station?.you === "guest") return; // the talk and AI panels keep themselves up to date
    try {
      const [now, hist] = await Promise.all([api.nowPlaying(), api.history()]);
      setLocked(false);
      if (now.onAir) setHost({ name: now.onAir.host, show: now.onAir.show });
      if (now.onAir?.kind === "voice" || now.onAir?.kind === "news") setLastScript(now.onAir.script);
      else if (now.onAir?.kind !== "jingle") setOnAir(now.onAir);
      setHistory(hist.items.filter((i) => i.kind === "track"));
      if (station?.stations?.length) {
        const st = await api.stationsNow();
        setStationOnAir(Object.fromEntries(st.items.map((i) => [i.slot, i.onAir])));
      }
    } catch (err) {
      if (err instanceof HttpError && err.status === 401) setLocked(true);
    }
  }, [station]);

  // Fetched again after signing in or out: what's on the dial depends on who you are.
  useEffect(() => {
    api.station().then((s) => {
      setStation(s);
      setLocked(false);
      document.title = s.name;
      document.documentElement.lang = s.language;
      // A remembered channel that no longer exists (or a guest can't hear) falls back.
      setChannel((c) => (channelExists(s, c) ? c : firstChannel(s)));
    });
  }, [key]);

  useEffect(() => {
    if (!station || you === "none") return;
    void refresh();
    const events = new EventSource(backendUrl("/api/events", { key: true }));
    events.addEventListener("talk-on-air", (e) => {
      const item = JSON.parse((e as MessageEvent).data) as OnAir | null;
      if (item) setTalkOnAir(item);
    });
    events.addEventListener("ai-on-air", (e) => {
      const item = JSON.parse((e as MessageEvent).data) as OnAir | null;
      if (item) setAiOnAir(item);
    });
    events.addEventListener("station-on-air", (e) => {
      const item = JSON.parse((e as MessageEvent).data) as (OnAir & { slot: number }) | null;
      if (item) setStationOnAir((prev) => ({ ...prev, [item.slot]: item }));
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
  }, [station, you, refresh]);

  // Volume and mute stick between visits.
  useEffect(() => {
    const el = audio.current;
    if (el) {
      el.volume = volume;
      el.muted = muted;
    }
    localStorage.setItem("djarr_volume", String(volume));
    localStorage.setItem("djarr_muted", muted ? "1" : "0");
  }, [volume, muted, station]);

  // Someone who was listening last time picks up where they left off. Browsers
  // only allow this once they trust the site; otherwise the big button waits.
  const resumed = useRef(false);
  useEffect(() => {
    if (resumed.current || !station || locked || you === "none") return;
    resumed.current = true;
    if (localStorage.getItem("djarr_listening") === "1") play(channelExists(station, channel) ? channel : firstChannel(station));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [station, locked, you]);

  // Space bar plays and stops, M mutes (unless you're typing).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(target.tagName)) return;
      if (e.code === "Space") {
        e.preventDefault();
        toggle();
      } else if (e.key === "m" || e.key === "M") setMuted((m) => !m);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const now = nowFor(channel);

  // Lock-screen and headset controls on phones.
  useEffect(() => {
    if (!("mediaSession" in navigator) || !station) return;
    const art = artFor(now);
    navigator.mediaSession.metadata = new MediaMetadata({
      title: now?.title || station.name,
      artist: now?.artist || (channel === "radio" ? host?.name : null) || station.dj,
      album: now?.album || channelName(station, channel),
      artwork: art ? [{ src: art, sizes: "512x512" }] : [{ src: "/icon.svg", sizes: "512x512", type: "image/svg+xml" }],
    });
  }, [now, channel, station, host]);

  function nowFor(c: Channel): OnAir | null {
    const slot = slotOf(c);
    if (slot) return stationOnAir[slot] ?? null;
    return c === "talk" ? talkOnAir : c === "ai" ? aiOnAir : onAir;
  }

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

  /** Share a link straight to the station that's on. */
  async function share() {
    const url = shareLink(channel);
    const title = station ? channelName(station, channel) : document.title;
    if (navigator.share) {
      await navigator.share({ title, url }).catch(() => undefined);
      return;
    }
    await navigator.clipboard?.writeText(url).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  /** Tapping a station tunes in to it straight away. */
  function switchChannel(c: Channel) {
    if (c === channel) {
      if (!playing) play(c);
      return;
    }
    setChannel(c);
    localStorage.setItem("djarr_channel", c);
    if (playing) stop();
    play(c);
  }

  function play(c: Channel) {
    const el = audio.current;
    if (!el || !station) return;
    // Always join the live broadcast, never resume a stale buffer.
    const u = new URL(streamFor(station, c), location.href);
    if (key) u.searchParams.set("key", key);
    u.searchParams.set("t", String(Date.now()));
    el.src = u.toString();
    el.volume = volume;
    el.muted = muted;
    setBuffering(true);
    void el.play().then(() => {
      setPlaying(true);
      localStorage.setItem("djarr_listening", "1");
    }).catch(() => setPlaying(false)).finally(() => setBuffering(false));
  }

  /** Sign out: forget the key here and the cookie on the server, back to the guest (or sign-in) view. */
  async function signOut() {
    stop();
    localStorage.removeItem("djarr_key");
    document.cookie = "djarr_key=; Path=/; Max-Age=0; SameSite=Lax";
    await api.logout().catch(() => undefined);
    setKey("");
  }

  if (!station) return <main className="muted">…</main>;
  const canGuest = !!station.guests && (station.talk.enabled || station.ai.enabled);
  if (signingIn || locked || you === "none") {
    return (
      <SignIn
        station={station}
        t={t}
        onKey={(k) => {
          setSigningIn(false);
          setLocked(false);
          setKey(k);
        }}
        onGuest={canGuest && (signingIn || you === "guest") ? () => setSigningIn(false) : undefined}
      />
    );
  }

  const djName = host?.name ?? station.dj;
  const showName = host?.show ?? station.show;
  const slot = slotOf(channel);
  const extra = slot ? station.stations?.find((x) => x.slot === slot) : undefined;
  const art = artFor(now);
  const dial = dialFor(station, t, djName);


  return (
    <div className={`stage${playing ? " is-playing" : ""}`}>
      <div className="glow" aria-hidden />
      {art && <Backdrop src={art} />}
      <main>
        <header className="top">
          <img src="/icon.svg" alt="" width={40} height={40} />
          <div className="top-text">
            <h1>{station.name}</h1>
            <div className="muted tagline">
              {/* Guests can't hear the main DJ, so they only get the tagline. */}
              {guest ? station.tagline : station.tagline || [fill(t.pickedBy, { dj: djName }), station.djBio].filter(Boolean).join(", ")}
              {showName && !guest ? ` · ${showName}` : ""}
            </div>
          </div>
          <button type="button" className="share" onClick={() => void share()} aria-label={fill(t.shareStation, { station: channelName(station, channel) })}>
            <ShareIcon />
            <span>{copied ? t.linkCopied : t.share}</span>
          </button>
          {guest ? (
            <button type="button" className="share text" onClick={() => setSigningIn(true)}>
              <span>{t.signIn}</span>
            </button>
          ) : station.signIn && key ? (
            <button type="button" className="share text" onClick={() => void signOut()}>
              <span>{t.signOut}</span>
            </button>
          ) : null}
          <span className={`live${playing ? " on" : ""}`}>{t.live}</span>
        </header>

        {dial.length > 1 && (
          <Tuner
            stations={dial.map((d) => {
              const item = nowFor(d.id);
              return { id: d.id, name: d.name, sub: item?.title ? (item.artist ? `${item.title} · ${item.artist}` : item.title) : d.sub, thumb: artFor(item) };
            })}
            active={channel}
            playing={playing}
            label={t.stations}
            prevLabel={t.prevStation}
            nextLabel={t.nextStation}
            tuningLabel={t.tuning}
            onTune={switchChannel}
          />
        )}

        <section className="hero">
          <div className="deck">
            <div className={`disc${art ? " has-art" : ""}`} aria-hidden>
              {art && <img key={art} src={art} alt="" onError={(e) => (e.currentTarget.style.display = "none")} />}
            </div>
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
            <div className="label">{extra ? extra.name : t.onAir}{playing && <Bars />}</div>
            {channel === "talk" ? (
              <>
                {/* The show on air and its cast; between segments, the song that's playing. */}
                <div className={now?.show ? "title" : "title small"}>{now?.show ?? (station.talk.enabled && station.talk.name)}</div>
                {now && <div className="artist">{now.kind === "talk" ? now.artist : now.artist ? `♪ ${now.title} · ${now.artist}` : `♪ ${now.title}`}</div>}
              </>
            ) : (
              <>
                <div className="title">{now?.title ?? (slot ? t.nothingYet : "…")}</div>
                {now?.artist && <div className="artist">{now.artist}</div>}
                {now?.album && <div className="album muted">{now.album}</div>}
              </>
            )}
            {!playing && !buffering && <div className="prompt">{t.tapToListen}</div>}
            <Volume t={t} volume={volume} muted={muted} onVolume={(v) => { setVolume(v); if (v > 0) setMuted(false); }} onMute={() => setMuted(!muted)} />
          </div>
        </section>
        <audio ref={audio} preload="none" onPause={() => setPlaying(false)} />

        {channel === "talk" ? (
          <TalkPanel t={t} playing={playing} live={talkOnAir} onLive={setTalkOnAir} />
        ) : channel === "ai" ? (
          <AiPanel t={t} playing={playing} live={aiOnAir} onLive={setAiOnAir} />
        ) : slot ? (
          <StationPanel t={t} slot={slot} description={extra?.description ?? ""} live={now} />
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
              <History items={history} />
            </section>
          </>
        )}

        {guest && (
          <section className="card guest-note">
            <span className="muted">{t.guestNote}</span>
            <button type="button" className="primary" onClick={() => setSigningIn(true)}>{t.signIn}</button>
          </section>
        )}
      </main>
    </div>
  );
}

/** Where to start: the main station, or for a guest the first channel they can hear. */
function firstChannel(s: Station): Channel {
  if (s.you !== "guest") return "radio";
  return s.talk.enabled ? "talk" : "ai";
}

function channelExists(s: Station, c: Channel): boolean {
  if (s.you === "guest") return (c === "talk" && s.talk.enabled) || (c === "ai" && s.ai.enabled);
  const slot = slotOf(c);
  if (slot) return !!s.stations?.some((x) => x.slot === slot);
  if (c === "talk") return s.talk.enabled;
  if (c === "ai") return s.ai.enabled;
  return c === "radio";
}


/** The station a shared link points at, if any. */
function linkedChannel(): Channel | null {
  return new URLSearchParams(location.search).get("station");
}

/** A link to this page that tunes straight to a station. */
export function shareLink(c: Channel, here: string = location.href): string {
  const url = new URL(here);
  url.hash = "";
  url.search = "";
  if (c !== "radio") url.searchParams.set("station", c);
  return url.href;
}

/**
 * Streams served by djarr's own edge (/stream/...) play from whatever address
 * this page was opened on, so a PUBLIC_URL set to a LAN IP (or http instead
 * of https) can't break listening through a domain or tunnel. When the page
 * is hosted on another site (VITE_DJARR_URL), they play from the djarr server
 * that was built in instead. Streams hosted somewhere else are left alone.
 */
export function viaThisSite(url: string, backend: string = BACKEND): string {
  try {
    const u = new URL(url, location.href);
    return u.pathname.startsWith("/stream/") ? `${backend}${u.pathname}${u.search}` : url;
  } catch {
    return url;
  }
}

function streamFor(s: Station, c: Channel): string {
  const slot = slotOf(c);
  if (slot) return viaThisSite(s.stations?.find((x) => x.slot === slot)?.streamUrl ?? s.streamUrl);
  if (c === "talk" && s.talk.enabled) return viaThisSite(s.talk.streamUrl);
  if (c === "ai" && s.ai.enabled) return viaThisSite(s.ai.streamUrl);
  return viaThisSite(s.streamUrl);
}

function channelName(s: Station, c: Channel): string {
  const slot = slotOf(c);
  if (slot) return s.stations?.find((x) => x.slot === slot)?.name ?? s.name;
  if (c === "talk" && s.talk.enabled) return s.talk.name;
  if (c === "ai" && s.ai.enabled) return s.ai.name;
  return s.name;
}

/** Everything a listener can tune to, main station first. */
function dialFor(s: Station, t: Strings, dj: string): { id: Channel; name: string; sub: string }[] {
  // Guests get the channels djarr makes itself, nothing from the music library.
  const out = s.you === "guest" ? [] : [{ id: "radio", name: s.name, sub: fill(t.mainStation, { dj }) }];
  for (const x of s.stations ?? []) out.push({ id: `station-${x.slot}`, name: x.name, sub: x.description || t.music });
  if (s.talk.enabled) out.push({ id: "talk", name: s.talk.name, sub: t.talk });
  if (s.ai.enabled) out.push({ id: "ai", name: s.ai.name, sub: t.ai });
  return out;
}

/** Album art, or a colourful tile with initials when there isn't any. */
function Cover({ src, name, className }: { src: string | null; name: string; className: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  const hue = [...name].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 360, 7);
  if (!src || failed === src) {
    return (
      <span className={`${className} cover-fallback`} style={{ background: `linear-gradient(135deg, hsl(${hue} 70% 55%), hsl(${(hue + 60) % 360} 70% 40%))` }} aria-hidden>
        {initials(name)}
      </span>
    );
  }
  return <img className={className} src={src} alt="" loading="lazy" onError={() => setFailed(src)} />;
}

/** A soft, blurred copy of the cover behind everything. */
function Backdrop({ src }: { src: string }) {
  const [ok, setOk] = useState(false);
  useEffect(() => setOk(false), [src]);
  return <img className={`backdrop${ok ? " on" : ""}`} src={src} alt="" aria-hidden onLoad={() => setOk(true)} onError={() => setOk(false)} />;
}

function Volume({ t, volume, muted, onVolume, onMute }: { t: Strings; volume: number; muted: boolean; onVolume: (v: number) => void; onMute: () => void }) {
  const level = muted ? 0 : volume;
  return (
    <div className="volume">
      <button className="icon" onClick={onMute} aria-label={muted ? t.unmute : t.mute} title={muted ? t.unmute : t.mute}>
        <SpeakerIcon level={level} />
      </button>
      <input
        type="range"
        min={0}
        max={1}
        step={0.01}
        value={level}
        aria-label={t.volume}
        onChange={(e) => onVolume(Number(e.target.value))}
        style={{ "--fill": `${Math.round(level * 100)}%` } as React.CSSProperties}
      />
    </div>
  );
}

function History({ items }: { items: HistoryItem[] }) {
  return (
    <ol className="history with-art">
      {items.slice(0, 10).map((h, i) => (
        <li key={`${h.started_at}-${i}`}>
          <Cover src={h.trackId ? backendUrl(`/api/art/${h.trackId}`, { key: true }) : null} name={h.artist || h.title} className="thumb" />
          <span className="history-text">
            <span className="history-title">{h.title}</span>
            {h.artist && <span className="muted">{h.artist}</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}

function StationPanel({ t, slot, description, live }: { t: Strings; slot: number; description: string; live: OnAir | null }) {
  const [items, setItems] = useState<HistoryItem[]>([]);
  const started = live?.startedAt;
  useEffect(() => {
    void api.stationHistory(slot).then((r) => setItems(r.items)).catch(() => undefined);
  }, [slot, started]);
  return (
    <>
      {description && (
        <section className="card">
          <div className="muted">{description}</div>
        </section>
      )}
      <section className="card">
        <div className="label">{t.recent}</div>
        <History items={items} />
      </section>
    </>
  );
}

function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => values[k] ?? "");
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "DJ";
}

function ShareIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden>
      <path d="M12 3v12M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function PlayIcon() {
  return <svg viewBox="0 0 24 24" width="34" height="34" aria-hidden><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" fill="currentColor" /></svg>;
}

function StopIcon() {
  return <svg viewBox="0 0 24 24" width="30" height="30" aria-hidden><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" /></svg>;
}

function SpeakerIcon({ level }: { level: number }) {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M11 5 6 9H3v6h3l5 4V5z" fill="currentColor" stroke="none" />
      {level === 0 ? (
        <path d="m16 9 5 6m0-6-5 6" />
      ) : (
        <>
          <path d="M15.5 8.5a5 5 0 0 1 0 7" />
          {level > 0.5 && <path d="M18.5 5.5a9 9 0 0 1 0 13" />}
        </>
      )}
    </svg>
  );
}

function Bars() {
  return <span className="bars" aria-hidden><i /><i /><i /><i /></span>;
}

/** The station password, or a username and password, for a locked station. */
function SignIn({ station, t, onKey, onGuest }: { station: Station; t: Strings; onKey: (k: string) => void; onGuest?: () => void }) {
  const account = station.signIn === "account";
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <main className="sign-in">
      <header className="top">
        <img src="/icon.svg" alt="" width={40} height={40} />
        <div className="top-text">
          <h1>{station.name}</h1>
          <div className="muted tagline">{t.password}</div>
        </div>
      </header>
      <form
        className="card"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          try {
            const r = account ? await api.signIn(username, password) : await api.login(password);
            if (r.key) localStorage.setItem("djarr_key", r.key);
            onKey(r.key ?? "");
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {account && (
          <label className="field">
            <span>{t.username}</span>
            <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" autoFocus required />
          </label>
        )}
        <label className="field">
          <span>{t.passwordField}</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" autoFocus={!account} required />
        </label>
        <div className="row" style={{ marginTop: ".8rem" }}>
          <button className="primary" disabled={busy}>{account ? t.signIn : t.enter}</button>
          {onGuest && <button type="button" onClick={onGuest}>{t.listenAsGuest}</button>}
        </div>
        <div className="status bad">{error}</div>
      </form>
      {onGuest && <p className="muted guest-hint">{t.guestNote}</p>}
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
  const [upcoming, setUpcoming] = useState<{ show: string; host: string; guest: string | null; start: string; end: string }[]>([]);
  useEffect(() => {
    const load = () =>
      void api.talkNow().then((r) => {
        onLive(r.onAir);
        setEpisode(r.episode);
      }).catch(() => undefined);
    load();
    void api.talkSchedule().then((r) => setUpcoming(r.upcoming.filter((u) => Date.parse(u.end) > Date.now()).slice(0, 6))).catch(() => undefined);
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
              <li key={i}>{Date.parse(u.start) <= Date.now() ? t.onAir : fmt.format(new Date(u.start))} · {u.show} <span className="muted">({[u.host, u.guest].filter(Boolean).join(" & ")})</span></li>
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
  const [album, setAlbum] = useState<{ label: string; songs: { id: number; title: string; genre: string; cover: string }[] } | null>(null);
  const [showLyrics, setShowLyrics] = useState(false);
  const title = live?.title;
  useEffect(() => {
    void api.aiNow().then((r) => {
      if (r.onAir && r.onAir.title !== title) onLive(r.onAir);
      setSong(r.song);
      setPlaylist(r.playlist);
    }).catch(() => undefined);
    void api.aiSchedule().then((r) => {
      setBlocks(r.blocks.slice(1, 6));
      setAlbum(r.playlist);
    }).catch(() => undefined);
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
      {album && album.songs.length > 0 && (
        <section className="card">
          <div className="album-head">
            <div className="label">{t.album}</div>
            <div className="muted">{album.label} · {fill(t.songs, { n: String(album.songs.length) })}</div>
          </div>
          <ul className="album-grid">
            {album.songs.map((song) => (
              <li key={song.id} className={live?.aiSongId === song.id ? "now" : ""}>
                <img src={backendUrl(song.cover, { key: true })} alt="" loading="lazy" />
                <span className="album-title">{song.title}</span>
                <span className="muted">{song.genre}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
