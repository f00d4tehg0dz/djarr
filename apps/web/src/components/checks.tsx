import { useCallback, useEffect, useState } from "react";
import type { SystemCheck } from "../api";
import type { SectionProps } from "./sections";

const MARK: Record<SystemCheck["level"], string> = { ok: "✓", warn: "!", bad: "✕", off: "–" };

/**
 * A quick look at every part of the station. Problems open up with a hint;
 * when all is well it stays one line.
 */
export function SystemCheckCard({ admin }: { admin: SectionProps["admin"] }) {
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
  const shown = open ? items : problems;
  return (
    <section className={`card checks ${problems.some((p) => p.level === "bad") ? "has-bad" : problems.length ? "has-warn" : ""}`}>
      <div className="row">
        <strong style={{ flex: "1 1 auto" }}>
          {problems.length === 0 ? "System check: everything's working." : `System check: ${problems.length} thing${problems.length === 1 ? "" : "s"} to look at.`}
        </strong>
        <button style={{ flex: "0 0 auto" }} onClick={() => setOpen(!open)}>{open ? "Hide details" : "Details"}</button>
        <button style={{ flex: "0 0 auto" }} disabled={busy} onClick={() => void load()}>{busy ? "Checking…" : "Check again"}</button>
      </div>
      {shown.length > 0 && (
        <ul className="check-list">
          {shown.map((c) => (
            <li key={c.id} className={`check-${c.level}`}>
              <span className="check-mark" aria-hidden>{MARK[c.level]}</span>
              <div>
                <strong>{c.name}</strong> <span>{c.detail}</span>
                {c.fix && <div className="muted">{c.fix}</div>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
