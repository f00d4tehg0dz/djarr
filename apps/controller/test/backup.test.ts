import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { AutoBackup } from "../src/backup.js";
import { loadConfig } from "../src/config.js";

const servers: FastifyInstance[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
});

async function station(dir: string, restarts: string[] = []) {
  const config = loadConfig({ ADMIN_PASSWORD: "pw", DATA_DIR: dir, CLIPS_DIR: join(dir, "clips"), MUSIC_DIR: join(dir, "music"), LOG_LEVEL: "silent", DJ_ENABLED: "false" });
  const built = await buildApp(config, { dbFile: join(dir, "djarr.db"), restart: () => restarts.push("restart") });
  servers.push(built.server);
  return built;
}

const auth = { authorization: "Bearer pw" };

describe("backup and restore", () => {
  it("downloads a backup and restores it after a restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "djarr-backup-"));
    const restarts: string[] = [];
    const a = await station(dir, restarts);
    a.app.settings.update({ station: { name: "Before FM" } });
    const res = await a.server.inject({ url: "/api/admin/backup", headers: auth });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-disposition"]).toMatch(/attachment; filename="djarr-\d{4}-\d{2}-\d{2}\.db"/);
    const backup = res.rawPayload;
    expect(backup.subarray(0, 15).toString()).toBe("SQLite format 3");

    // Change things, then restore the backup.
    a.app.settings.update({ station: { name: "After FM" } });
    const up = await a.server.inject({ method: "POST", url: "/api/admin/restore", headers: { ...auth, "content-type": "application/octet-stream" }, payload: backup });
    expect(up.statusCode).toBe(200);
    expect(up.json()).toMatchObject({ ok: true, stationName: "Before FM", restarting: true });
    await new Promise((r) => setTimeout(r, 600));
    expect(restarts).toEqual(["restart"]);
    await a.server.close();
    servers.pop();

    // Next start: the backup is swapped in, the old database kept aside.
    const b = await station(dir);
    expect(b.app.settings.get().station.name).toBe("Before FM");
    expect(existsSync(join(dir, "djarr.db.before-restore"))).toBe(true);
    expect(existsSync(join(dir, "restore-pending.db"))).toBe(false);
  });

  it("refuses files that aren't djarr backups", async () => {
    const dir = mkdtempSync(join(tmpdir(), "djarr-backup-"));
    const a = await station(dir);
    const send = (payload: Buffer) =>
      a.server.inject({ method: "POST", url: "/api/admin/restore", headers: { ...auth, "content-type": "application/octet-stream" }, payload });
    expect((await send(Buffer.alloc(4096, 7))).json().error).toBe("That file isn't a djarr backup.");
    // A SQLite file, but not ours.
    const { DatabaseSync } = await import("node:sqlite");
    const other = join(dir, "other.db");
    const db = new DatabaseSync(other);
    db.exec("CREATE TABLE notes (x TEXT); INSERT INTO notes VALUES ('hi');");
    db.close();
    const { readFileSync } = await import("node:fs");
    expect((await send(readFileSync(other))).json().error).toBe("That file isn't a djarr backup.");
    expect(existsSync(join(dir, "restore-pending.db"))).toBe(false);
    // Admin only.
    expect((await a.server.inject({ url: "/api/admin/backup" })).statusCode).toBe(401);
  });

  it("keeps a week of automatic daily backups", async () => {
    const dir = mkdtempSync(join(tmpdir(), "djarr-backup-"));
    const a = await station(dir);
    const auto = new AutoBackup(a.app.db, join(dir, "backups"), { info: () => {}, warn: () => {} });
    for (let d = 1; d <= 9; d++) await auto.run(new Date(`2026-12-${String(d).padStart(2, "0")}T03:00:00Z`));
    writeFileSync(join(dir, "backups", "notes.txt"), "ignored");
    const list = await auto.list();
    expect(list.map((b) => b.name)).toEqual(["djarr-2026-12-09.db", "djarr-2026-12-08.db", "djarr-2026-12-07.db", "djarr-2026-12-06.db", "djarr-2026-12-05.db", "djarr-2026-12-04.db", "djarr-2026-12-03.db"]);
    const res = await a.server.inject({ url: "/api/admin/backups", headers: auth });
    expect(res.json().items).toHaveLength(7);
    const one = await a.server.inject({ url: "/api/admin/backups/djarr-2026-12-09.db", headers: auth });
    expect(one.rawPayload.subarray(0, 15).toString()).toBe("SQLite format 3");
    expect((await a.server.inject({ url: "/api/admin/backups/..%2Fdjarr.db", headers: auth })).statusCode).toBe(404);
  });
});
