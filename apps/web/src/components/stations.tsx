import { useEffect, useState } from "react";
import type { MusicStation } from "../api";
import { Area, Check, ListField, Select, Text } from "./fields";
import type { SectionProps } from "./sections";

const DECADES = [1950, 1960, 1970, 1980, 1990, 2000, 2010, 2020];
const MAX = 6;

/** Extra music-only stations built from the library, each with its own stream. */
export function StationsSection({ s, set, put, admin }: SectionProps) {
  const stations = s.stations ?? [];
  const [genres, setGenres] = useState<{ genre: string; count: number }[]>([]);
  useEffect(() => void admin.libraryGenres().then((r) => setGenres(r.items)).catch(() => undefined), [admin]);
  const update = (slot: number, patch: Partial<MusicStation>) => put("stations", stations.map((x) => (x.slot === slot ? { ...x, ...patch } : x)));

  function add(preset?: Partial<MusicStation>) {
    const used = new Set(stations.map((x) => x.slot));
    const slot = [1, 2, 3, 4, 5, 6].find((n) => !used.has(n));
    if (!slot) return;
    put("stations", [...stations, { slot, name: `Station ${slot}`, description: "", genres: [], artists: [], decades: [], hitsShare: null, enabled: true, ...preset }].sort((a, b) => a.slot - b.slot));
  }

  const suggestions = genres.filter((g) => !stations.some((x) => x.genres.map((y) => y.toLowerCase()).includes(g.genre))).slice(0, 8);

  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>
        Extra music stations next to the main one. Each plays songs from your library that match its genres, artists or decades, on its own
        stream, and shows up in the player's station list. No DJ talk on these, just music. Up to {MAX}.
      </p>

      {stations.map((st) => (
        <div className="card" key={st.slot}>
          <div className="grid2">
            <Text label="Name" value={st.name} placeholder="Jazz Lounge" onChange={(name) => update(st.slot, { name })} />
            <ListField label="Genres" value={st.genres} placeholder="jazz, soul" onChange={(g) => update(st.slot, { genres: g })} hint="Goes by each artist's genres on MusicBrainz once they're looked up (so a Pop/Rock tag doesn't put rock on a pop station), otherwise by the song's tag. Leave empty for any genre." />
            <ListField label="Artists" value={st.artists} placeholder="Miles Davis, Nina Simone" onChange={(a) => update(st.slot, { artists: a })} hint="Optional." />
          </div>
          <Area label="Description (shown to listeners)" value={st.description} onChange={(description) => update(st.slot, { description })} />
          <div className="field">
            <span>Decades</span>
            <div className="chips">
              {DECADES.map((d) => {
                const on = st.decades.includes(d);
                return (
                  <button
                    type="button"
                    key={d}
                    className={on ? "chip on" : "chip"}
                    aria-pressed={on}
                    onClick={() => update(st.slot, { decades: on ? st.decades.filter((x) => x !== d) : [...st.decades, d].sort() })}
                  >
                    {String(d).slice(2)}s
                  </button>
                );
              })}
            </div>
            <small className="muted">None picked means any year.</small>
          </div>
          <Preview admin={admin} st={st} />
          <div className="grid2">
            <Select
              label="Hits"
              value={st.hitsShare === null ? "" : String(st.hitsShare)}
              onChange={(v) => update(st.slot, { hitsShare: v === "" ? null : Number(v) })}
              options={[
                { value: "", label: `Same as the main station (${s.hits?.share ?? 75} in 100)` },
                { value: "100", label: "Hits only" },
                { value: "75", label: "Mostly hits" },
                { value: "50", label: "Half and half" },
                { value: "0", label: "Whole library, evenly" },
              ]}
            />
            <div className="field">
              <span>&nbsp;</span>
              <Check label="On air" value={st.enabled} onChange={(enabled) => update(st.slot, { enabled })} />
            </div>
          </div>
          <div className="row">
            <small className="muted" style={{ flex: "1 1 auto" }}>Stream: /stream/station-{st.slot}</small>
            <button type="button" className="small" onClick={() => put("stations", stations.filter((x) => x.slot !== st.slot))}>
              Remove {st.name || "station"}
            </button>
          </div>
        </div>
      ))}

      {stations.length < MAX && (
        <>
          <button type="button" onClick={() => add()}>Add a station</button>
          {suggestions.length > 0 && (
            <div className="field" style={{ marginTop: ".8rem" }}>
              <span>Or start from a genre in your library</span>
              <div className="chips">
                {suggestions.map((g) => (
                  <button type="button" className="chip" key={g.genre} onClick={() => add({ name: titleCase(g.genre), genres: [g.genre] })}>
                    {g.genre} <span className="muted">{g.count}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      <h2>Album art</h2>
      <Check label="Look up missing covers online (MusicBrainz / Cover Art Archive)" value={s.art?.online ?? true} onChange={(online) => set("art", { online })} />
      <small className="muted">Covers come from the song file first, then a cover.jpg or folder.jpg next to it, then Navidrome, Jellyfin or Plex. Found covers are kept in the data folder.</small>
    </>
  );
}

function Preview({ admin, st }: { admin: SectionProps["admin"]; st: MusicStation }) {
  const [result, setResult] = useState<{ count: number; sample: { title: string; artist: string }[] } | null>(null);
  const filters = JSON.stringify([st.genres, st.artists, st.decades]);
  useEffect(() => {
    const timer = setTimeout(() => {
      void admin.stationPreview({ genres: st.genres, artists: st.artists, decades: st.decades }).then(setResult).catch(() => setResult(null));
    }, 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [admin, filters]);
  if (!result) return null;
  return (
    <p className={result.count ? "muted" : "status bad"} style={{ margin: ".4rem 0 .8rem" }}>
      {result.count
        ? `${result.count} song${result.count === 1 ? "" : "s"} match, like ${result.sample.slice(0, 3).map((x) => (x.artist ? `${x.title} (${x.artist})` : x.title)).join(", ")}.`
        : "No songs in the library match yet. Loosen the filters or rescan."}
      {result.count > 0 && result.count < 20 && " That's a small rotation, so songs will come round often."}
    </p>
  );
}

function titleCase(s: string): string {
  return s.replace(/\b\p{L}/gu, (c) => c.toUpperCase());
}
