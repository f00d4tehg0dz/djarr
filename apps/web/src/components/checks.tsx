import { useCallback, useEffect, useState } from "react";
import type { SystemCheck } from "../api";
import type { SectionProps } from "./sections";

const MARK: Record<SystemCheck["level"], string> = { ok: "✓", warn: "!", bad: "✕", off: "–" };

/** Which console page fixes each check. */
const PAGE: Record<string, { tab: string; title: string }> = {
  brain: { tab: "brain", title: "Brain" },
  voice: { tab: "voice", title: "Voice" },
  chatterbox: { tab: "voice", title: "Voice" },
  library: { tab: "music", title: "Music" },
  talk: { tab: "talk", title: "Talk shows" },
  aimusic: { tab: "ai", title: "AI music" },
};

/**
 * A quick look at every part of the station. It stays one line, naming what
 * needs a look; open it for the details and a hint on each.
 */
export function SystemCheckCard({ admin, onOpen }: { admin: SectionProps["admin"]; onOpen?: (tab: string) => void }) {
  const [items, setItems] = useState<SystemCheck[] | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      setItems((await admin.checks()).items);
    } catch {
      setItems(null);
    } finally {
      setBusy(false);
    }
  }, [admin]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 60_000);
    return () => clearInterval(timer);
  }, [load]);

  if (!items) return null;
  const problems = items.filter((i) => i.level === "bad" || i.level === "warn");
  const worst = problems.some((p) => p.level === "bad") ? "has-bad" : problems.length ? "has-warn" : "all-ok";
  return (
    <section className={`card checks ${worst}`}>
      <div className="checks-head">
        <span className={`check-mark check-${worst === "all-ok" ? "ok" : worst === "has-bad" ? "bad" : "warn"}`} aria-hidden>
          {worst === "all-ok" ? MARK.ok : worst === "has-bad" ? MARK.bad : MARK.warn}
        </span>
        <div className="checks-summary">
          <strong>{problems.length === 0 ? "Everything's working." : `${problems.length} thing${problems.length === 1 ? "" : "s"} to look at`}</strong>
          {problems.length > 0 && !open && <span className="muted"> · {problems.map((p) => p.name).join(", ")}</span>}
        </div>
        <button className="small" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? "Hide" : "Details"}</button>
        <button className="small" disabled={busy} onClick={() => void load()}>{busy ? "Checking…" : "Check again"}</button>
      </div>
      {open && (
        <ul className="check-list">
          {items.map((c) => (
            <li key={c.id + c.name} className={`check-${c.level}`}>
              <span className="check-mark" aria-hidden>{MARK[c.level]}</span>
              <div style={{ flex: "1 1 auto" }}>
                <strong>{c.name}</strong> <span>{c.detail}</span>
                {c.fix && <div className="muted">{c.fix}</div>}
              </div>
              {onOpen && PAGE[c.id] && (c.level === "bad" || c.level === "warn") && (
                <button className="small" onClick={() => onOpen(PAGE[c.id]!.tab)}>Open {PAGE[c.id]!.title}</button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
