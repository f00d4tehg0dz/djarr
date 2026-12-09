import { useEffect, useRef, useState } from "react";

export interface TunerStation {
  id: string;
  name: string;
  /** What's on right now, or a short line about the station. */
  sub: string;
  thumb: string | null;
}

interface Props {
  stations: TunerStation[];
  active: string;
  playing: boolean;
  label: string;
  prevLabel: string;
  nextLabel: string;
  tuningLabel: string;
  onTune: (id: string) => void;
}

/** Where a station sits on the scale, in percent, spread evenly with some room at each end. */
export function positionOf(i: number, n: number): number {
  return n <= 1 ? 50 : 8 + (i * 84) / (n - 1);
}

/** The FM frequency printed for a scale position: 88 to 108, odd tenths like a real dial. */
export function frequencyAt(pos: number): string {
  const f = 88 + (pos / 100) * 20;
  return Math.min(107.9, Math.max(88.1, Math.round((f - 0.1) / 0.2) * 0.2 + 0.1)).toFixed(1);
}

/** The station closest to a scale position, and whether the needle is close enough to lock on. */
export function nearest(pos: number, n: number): { index: number; locked: boolean } {
  let index = 0;
  for (let i = 1; i < n; i++) if (Math.abs(positionOf(i, n) - pos) < Math.abs(positionOf(index, n) - pos)) index = i;
  return { index, locked: Math.abs(positionOf(index, n) - pos) <= 3 };
}

const SCALE = [88, 92, 96, 100, 104, 108];
const DRAG_START_PX = 4;

/**
 * An old radio's tuning dial: a backlit scale with a needle. Next/previous
 * jump station to station, clicking a station tunes straight to it, and you
 * can grab the scale and drag the needle across; letting go snaps to the
 * closest station and plays it.
 */
export function Tuner({ stations, active, playing, label, prevLabel, nextLabel, tuningLabel, onTune }: Props) {
  const n = stations.length;
  const activeIndex = Math.max(0, stations.findIndex((s) => s.id === active));
  const [dragPos, setDragPos] = useState<number | null>(null);
  const windowRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; id: number; moved: boolean } | null>(null);

  const pos = dragPos ?? positionOf(activeIndex, n);
  const near = nearest(pos, n);
  const shown = stations[dragPos === null ? activeIndex : near.index]!;
  const locked = dragPos === null || near.locked;

  const step = (by: number) => onTune(stations[(activeIndex + by + n) % n]!.id);

  const posFromX = (clientX: number) => {
    const r = windowRef.current!.getBoundingClientRect();
    return Math.min(100, Math.max(0, ((clientX - r.left) / Math.max(r.width, 1)) * 100));
  };

  // Don't leave the needle hanging if the station list changes mid-drag.
  useEffect(() => setDragPos(null), [n]);

  return (
    <nav className={`tuner${playing ? " is-playing" : ""}`} aria-label={label}>
      <div className="tuner-face">
        <button type="button" className="tuner-step" aria-label={prevLabel} onClick={() => step(-1)}>
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden><path d="M15 5 8 12l7 7" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
        <div
          className={`tuner-window${dragPos !== null ? " is-dragging" : ""}`}
          role="slider"
          tabIndex={0}
          aria-label={label}
          aria-valuemin={1}
          aria-valuemax={n}
          aria-valuenow={activeIndex + 1}
          aria-valuetext={`${frequencyAt(positionOf(activeIndex, n))} FM, ${stations[activeIndex]!.name}`}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight" || e.key === "ArrowUp") step(1);
            else if (e.key === "ArrowLeft" || e.key === "ArrowDown") step(-1);
            else if (e.key === "Home") onTune(stations[0]!.id);
            else if (e.key === "End") onTune(stations[n - 1]!.id);
            else return;
            e.preventDefault();
          }}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            drag.current = { x: e.clientX, id: e.pointerId, moved: false };
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d || d.id !== e.pointerId) return;
            if (!d.moved) {
              if (Math.abs(e.clientX - d.x) < DRAG_START_PX) return;
              d.moved = true;
              // Only now take the pointer, so a plain click still reaches a station button.
              e.currentTarget.setPointerCapture?.(e.pointerId);
            }
            setDragPos(posFromX(e.clientX));
          }}
          onPointerUp={(e) => {
            const d = drag.current;
            drag.current = null;
            if (!d?.moved) return;
            const landed = nearest(posFromX(e.clientX), n);
            setDragPos(null);
            onTune(stations[landed.index]!.id);
          }}
          onPointerCancel={() => {
            drag.current = null;
            setDragPos(null);
          }}
        >
          <div className="tuner-track" ref={windowRef}>
          <div className="tuner-scale" aria-hidden>
            {SCALE.map((f) => (
              <span key={f} className="tuner-mhz" style={{ left: `${((f - 88) / 20) * 100}%` }}>
                {f}
              </span>
            ))}
          </div>
          {stations.map((s, i) => {
            const isActive = i === activeIndex;
            const lit = dragPos === null ? isActive : near.locked && near.index === i;
            return (
              <button
                key={s.id}
                type="button"
                className={`tuner-mark ${i % 2 ? "low" : "high"}${i === 0 && n > 1 ? " first" : ""}${i === n - 1 && n > 1 ? " last" : ""}${isActive ? " active" : ""}${lit ? " lit" : ""}`}
                // Labels alternate above and below the scale, so each can be as wide as the gap to its row neighbour.
                // Labels on the same row sit two stations apart. The end ones hang off one side of
                // their mark instead of centring on it, so they get half the room.
                style={{ left: `${positionOf(i, n)}%`, maxWidth: n > 2 ? `min(7.5rem, calc(${(i === 0 || i === n - 1 ? 84 : 168) / (n - 1)}% - .5rem))` : undefined }}
                aria-pressed={isActive}
                aria-label={`${s.name}, ${frequencyAt(positionOf(i, n))} FM, ${s.sub}`}
                onClick={() => onTune(s.id)}
              >
                <span className="tuner-mark-name">{s.name}</span>
              </button>
            );
          })}
          <div className="tuner-needle" style={{ left: `${pos}%` }} aria-hidden />
          </div>
        </div>
        <button type="button" className="tuner-step" aria-label={nextLabel} onClick={() => step(1)}>
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden><path d="m9 5 7 7-7 7" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
      </div>
      <div className={`tuner-readout${locked ? "" : " is-searching"}`} aria-live="polite">
        <span className={`tuner-lamp${locked && playing ? " on" : ""}`} aria-hidden />
        <span className="tuner-freq">{frequencyAt(pos)}</span>
        <span className="tuner-fm">FM</span>
        {locked && shown.thumb && <img key={shown.thumb} className="tuner-thumb" src={shown.thumb} alt="" onError={(e) => (e.currentTarget.style.display = "none")} />}
        {locked ? (
          <span className="tuner-now">
            <span className="tuner-now-name">{shown.name}</span>
            <span className="tuner-now-sub">{shown.sub}</span>
          </span>
        ) : (
          <span className="tuner-now tuner-static">{tuningLabel}</span>
        )}
        <span className="tuner-knob" style={{ transform: `rotate(${(pos - 50) * 2.7}deg)` }} aria-hidden />
      </div>
    </nav>
  );
}
