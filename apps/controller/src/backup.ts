import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Db } from "./db.js";

/**
 * Backups of the station database: settings, schedule, shows, play history,
 * episodes and AI playlists (music files are not included; they stay in
 * your library and the data volume).
 *
 * A restore is staged next to the database and swapped in when the
 * controller next starts, so nothing reads a half-replaced file.
 */

export const PENDING = "restore-pending.db";
const KEEP_AUTOMATIC = 7;

/** A consistent copy of the live database, safe to take while the station runs. */
export async function backupTo(db: Db, file: string): Promise<void> {
  await rm(file, { force: true });
  db.prepare("VACUUM INTO ?").run(file);
}

/** Is this file a djarr database? Returns its schema version, or throws with a reason. */
export function inspectBackup(file: string): { version: number; stationName: string | null } {
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(file, { readOnly: true });
  } catch {
    throw new Error("That file isn't a database.");
  }
  try {
    const v = db.prepare("SELECT version FROM schema_version").get() as { version: number } | undefined;
    const row = db.prepare("SELECT value FROM settings WHERE key = 'station'").get() as { value: string } | undefined;
    if (!v || !row) throw new Error("missing");
    const name = (JSON.parse(row.value) as { station?: { name?: string } }).station?.name ?? null;
    return { version: v.version, stationName: name };
  } catch {
    throw new Error("That file isn't a djarr backup.");
  } finally {
    db.close();
  }
}

/** Check an uploaded backup and stage it for the next start. */
export async function stageRestore(dataDir: string, bytes: Uint8Array, currentVersion: number): Promise<{ stationName: string | null }> {
  const head = Buffer.from(bytes.subarray(0, 16)).toString("latin1");
  if (head !== "SQLite format 3\u0000") throw new Error("That file isn't a djarr backup.");
  await mkdir(dataDir, { recursive: true });
  const staged = join(dataDir, `${PENDING}.part`);
  await writeFile(staged, bytes);
  try {
    const info = inspectBackup(staged);
    if (info.version > currentVersion) throw new Error("That backup is from a newer version of djarr. Update first, then restore.");
    await rename(staged, join(dataDir, PENDING));
    return { stationName: info.stationName };
  } catch (err) {
    await rm(staged, { force: true });
    throw err;
  }
}

/**
 * Before opening the database: swap in a staged restore. The database it
 * replaces is kept as djarr.db.before-restore. Older migrations in the backup
 * are brought up to date by openDb as usual.
 */
export async function applyPendingRestore(dbFile: string): Promise<boolean> {
  const dir = join(dbFile, "..");
  const pending = join(dir, PENDING);
  if (!existsSync(pending)) return false;
  for (const suffix of ["-wal", "-shm"]) await rm(`${dbFile}${suffix}`, { force: true });
  if (existsSync(dbFile)) await rename(dbFile, `${dbFile}.before-restore`);
  await rename(pending, dbFile);
  return true;
}

/** Daily automatic backups in <data>/backups, keeping the newest seven. */
export class AutoBackup {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private db: Db,
    readonly dir: string,
    private log: { info(m: string): void; warn(m: string): void },
  ) {}

  start(everyMs = 24 * 3600_000): void {
    if (this.timer) return;
    // First one shortly after start, then daily.
    const first = setTimeout(() => void this.run(), 5 * 60_000);
    first.unref();
    this.timer = setInterval(() => void this.run(), everyMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async run(now = new Date()): Promise<string | null> {
    try {
      await mkdir(this.dir, { recursive: true });
      const file = join(this.dir, `djarr-${now.toISOString().slice(0, 10)}.db`);
      await backupTo(this.db, file);
      for (const old of (await this.list()).slice(KEEP_AUTOMATIC)) await rm(join(this.dir, old.name), { force: true });
      return file;
    } catch (err) {
      this.log.warn(`Backup failed: ${(err as Error).message}`);
      return null;
    }
  }

  /** Newest first. */
  async list(): Promise<{ name: string; bytes: number; createdAt: string }[]> {
    const names = await readdir(this.dir).catch(() => [] as string[]);
    const out = [];
    for (const name of names.filter((n) => /^djarr-\d{4}-\d{2}-\d{2}\.db$/.test(n))) {
      const st = await stat(join(this.dir, name));
      out.push({ name, bytes: st.size, createdAt: st.mtime.toISOString() });
    }
    return out.sort((a, b) => b.name.localeCompare(a.name));
  }
}
