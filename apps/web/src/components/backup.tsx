import { useCallback, useEffect, useState } from "react";
import type { SectionProps } from "./sections";

const size = (b: number) => (b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.ceil(b / 1e3)} KB`);

/** Backups of the station database: settings, shows, history, episodes, AI playlists. */
export function BackupSection({ admin }: SectionProps) {
  const [items, setItems] = useState<{ name: string; bytes: number; createdAt: string }[]>([]);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const load = useCallback(() => void admin.backups().then((r) => setItems(r.items)).catch(() => undefined), [admin]);
  useEffect(load, [load]);

  const run = async (fn: () => Promise<string>) => {
    try {
      setMessage({ ok: true, text: await fn() });
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
    }
  };

  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>
        A backup holds your settings, DJs and schedule, talk shows, play history and AI playlists. Music, voice clips and
        generated songs stay in their folders. djarr also keeps a daily backup for the last seven days.
      </p>
      <div className="row" style={{ marginBottom: "1rem" }}>
        <button className="primary" style={{ flex: "0 0 auto" }} onClick={() => void run(async () => `Saved ${await admin.downloadBackup()}.`)}>
          Download a backup now
        </button>
      </div>

      <h2>Daily backups</h2>
      {!items.length && <p className="muted">The first one is made a few minutes after the station starts.</p>}
      <ol className="history">
        {items.map((b) => (
          <li key={b.name}>
            {b.name} <span className="muted">· {size(b.bytes)}</span>{" "}
            <button onClick={() => void run(async () => `Saved ${await admin.downloadBackup(b.name)}.`)}>Download</button>
          </li>
        ))}
      </ol>

      <h2>Restore</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        Replaces everything above with the backup. The station restarts to finish (a few seconds of silence); the current
        database is kept as <code>djarr.db.before-restore</code>.
      </p>
      <div className="row">
        <input type="file" accept=".db,application/octet-stream" aria-label="Backup file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} style={{ flex: "1 1 14rem" }} />
        <button
          style={{ flex: "0 0 auto" }}
          disabled={!file}
          onClick={() =>
            void run(async () => {
              const r = await admin.restore(file!);
              return `Restoring${r.stationName ? ` “${r.stationName}”` : ""}. The station is restarting; reload this page in a few seconds.`;
            })
          }
        >
          Restore this backup
        </button>
      </div>
      {message && <div className={`status ${message.ok ? "ok" : "bad"}`}>{message.text}</div>}
    </>
  );
}
