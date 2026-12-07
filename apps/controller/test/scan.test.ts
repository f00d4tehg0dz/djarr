import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { scanLibrary } from "../src/library/scan.js";
import { TrackRepo } from "../src/library/tracks.js";

/** A valid one-second silent WAV, so the scanner has a real file to parse. */
function wav(seconds = 1, rate = 8000): Buffer {
  const data = Buffer.alloc(seconds * rate * 2);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVE", 8);
  h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

describe("library scan", () => {
  it("indexes files, uses filenames when tags are missing, and notices removals", async () => {
    const root = mkdtempSync(join(tmpdir(), "djarr-music-"));
    mkdirSync(join(root, "Album"));
    writeFileSync(join(root, "Album", "01 - Air - Sexy Boy.wav"), wav());
    writeFileSync(join(root, "Bonobo - Kerala.wav"), wav());
    writeFileSync(join(root, "cover.jpg"), "not audio");
    const db = openDb(":memory:");
    const repo = new TrackRepo(db);

    const first = await scanLibrary(db, root);
    expect(first).toMatchObject({ scanned: 2, added: 2, failed: 0 });
    const air = repo.byPath(join(root, "Album", "01 - Air - Sexy Boy.wav"))!;
    expect(air).toMatchObject({ artist: "Air", title: "Sexy Boy" });
    expect(air.duration).toBeCloseTo(1, 1);

    const again = await scanLibrary(db, root);
    expect(again).toMatchObject({ added: 0, updated: 0 });

    rmSync(join(root, "Bonobo - Kerala.wav"));
    expect((await scanLibrary(db, root)).missing).toBe(1);
    expect(repo.count()).toBe(1);
  });
});
