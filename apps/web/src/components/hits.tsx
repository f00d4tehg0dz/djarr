import { useCallback, useEffect, useState } from "react";
import type { HitsStatus } from "../api";
import type { SectionProps } from "./sections";
import { Check, Text } from "./fields";

/** Music > Hits: how hit-heavy the station is, and how the lookups are going. */
export function HitsSection({ s, set, admin }: Pick<SectionProps, "s" | "set" | "admin">) {
  const h = s.hits;
  const [status, setStatus] = useState<HitsStatus | null>(null);
  const load = useCallback(() => void admin.hits().then(setStatus).catch(() => undefined), [admin]);
  useEffect(() => {
    load();
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, [load]);

  return (
    <>
      <h2 style={{ marginTop: "1.4rem" }}>Hits</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        Play mostly the songs people know, not random album tracks. Songs that show up on a best-of or on several albums count as
        hits, remixes and skits don't, and with lookups on, each artist's most-played songs (from ListenBrainz's open listening
        data) are hits too.
      </p>
      <label className="field">
        <span>
          Hits: about {h.share} in every 100 songs{h.share === 0 ? " (off: the whole library, evenly)" : h.share === 100 ? " (hits only)" : `, ${100 - h.share} deep cuts`}
        </span>
        <input type="range" min={0} max={100} step={5} value={h.share} aria-label="Hits per 100 songs" onChange={(e) => set("hits", { share: Number(e.target.value) })} />
      </label>
      <Check label="Look up each artist online: their genres (MusicBrainz) and most-played songs (ListenBrainz), one artist every few seconds" value={h.online} onChange={(online) => set("hits", { online })} />
      {h.online && (
        <Text
          label="ListenBrainz token (optional)"
          type="password"
          value={h.listenbrainzToken}
          onChange={(listenbrainzToken) => set("hits", { listenbrainzToken })}
          hint="ListenBrainz usually wants one now (it answers 401 without). Free from listenbrainz.org/settings. Genres are looked up either way."
        />
      )}
      {status && (
        <div className="muted" style={{ margin: ".4rem 0 .8rem" }}>
          {status.hits.toLocaleString("en")} songs count as hits. Looked up {status.checked} of {status.artists} artists ({status.found} found)
          {status.running ? ", still going…" : "."}
          {status.lastError && <span className="bad"> Last lookup failed: {status.lastError}</span>}
        </div>
      )}
      {status && status.sample.length > 0 && (
        <details style={{ marginBottom: ".8rem" }}>
          <summary>Some of your hits</summary>
          <ol className="history">
            {status.sample.map((t, i) => (
              <li key={i}>
                {t.title} <span className="muted">· {t.artist}</span>
              </li>
            ))}
          </ol>
        </details>
      )}
      <div className="row">
        <button style={{ flex: "0 0 auto" }} disabled={status?.running} onClick={() => void admin.hitsRefresh(false).then(load)}>
          Look up new artists
        </button>
        <button style={{ flex: "0 0 auto" }} disabled={status?.running} onClick={() => void admin.hitsRefresh(true).then(load)}>
          Redo every artist
        </button>
      </div>
    </>
  );
}
