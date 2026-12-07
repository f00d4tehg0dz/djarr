// Start or stop the end-to-end stack. `up` writes a small music library of
// tone files (artist - title.wav) so the station has something to play.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const tmp = join(here, "..", ".tmp");
const port = process.env.E2E_PORT ?? "8088";

function wav(freq, seconds, rate = 22050) {
  const n = Math.round(seconds * rate);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(6000 * Math.sin((2 * Math.PI * freq * i) / rate)), 44 + i * 2);
  return buf;
}

const compose = (...args) =>
  execFileSync("docker", ["compose", "-f", join(root, "docker-compose.yml"), "-f", join(here, "..", "docker-compose.e2e.yml"), "--env-file", join(tmp, ".env"), ...args], {
    stdio: "inherit",
    cwd: root,
  });

if (process.argv[2] === "up") {
  mkdirSync(join(tmp, "music"), { recursive: true });
  mkdirSync(join(tmp, "station-audio"), { recursive: true });
  const songs = ["Neon Harbor - Midnight Ferry", "The Quiet Hours - Paper Moons", "Lumen - Slow Orbit", "Velvet Static - Blue Room", "Kite Theory - Northern Line", "Orchard - Summer Rain"];
  songs.forEach((name, i) => writeFileSync(join(tmp, "music", `${name}.wav`), wav(262 + i * 44, 45)));
  writeFileSync(
    join(tmp, ".env"),
    [
      "ADMIN_PASSWORD=e2e-admin",
      "ICECAST_SOURCE_PASSWORD=e2e-source",
      "INTERNAL_TOKEN=e2e-token",
      `MUSIC_PATH=${join(tmp, "music")}`,
      `STATION_AUDIO_PATH=${join(tmp, "station-audio")}`,
      `PUBLIC_URL=http://localhost:${port}`,
      `HTTP_PORT=${port}`,
      "HTTPS_PORT=8443",
      "STATION_NAME=E2E FM",
      "AUTOCUE=false",
      "",
    ].join("\n"),
  );
  compose("up", "-d", "--wait", "--wait-timeout", "180", ...(process.env.E2E_BUILD === "1" ? ["--build"] : ["--no-build"]));
} else if (process.argv[2] === "down") {
  compose("logs", "--no-color", "controller", "playout");
  compose("down", "-v");
} else {
  console.error("usage: stack.mjs up|down");
  process.exit(2);
}
