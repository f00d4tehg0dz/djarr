import { join } from "node:path";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { seedFromEnv } from "./settings.js";

const config = loadConfig();
const { app, server } = await buildApp(config, {
  dbFile: join(config.DATA_DIR, "djarr.db"),
  seed: seedFromEnv(process.env),
});

try {
  await server.listen({ port: config.PORT, host: config.HOST });
} catch (err) {
  // No IPv6 in this container: fall back to IPv4 only.
  if (config.HOST !== "::" || !/EAFNOSUPPORT|EADDRNOTAVAIL/.test(String((err as NodeJS.ErrnoException).code))) throw err;
  await server.listen({ port: config.PORT, host: "0.0.0.0" });
}

// Index the library in the background; the DJ starts as soon as there is music.
void (async () => {
  const result = await app.library.rescan();
  const remote = result.sources.map((s) => `${s.source} ${s.seen}`).join(", ");
  server.log.info(
    `Library: ${app.tracks.count()} tracks (${result.local.added} new local, ${result.local.missing} missing${remote ? `; ${remote}` : ""})`,
  );
  // Score hits from the library right away; online lookups trickle in behind.
  void app.hits.refresh().catch((err) => server.log.warn(`Hits: ${(err as Error).message}`));
  if (config.DJ_ENABLED) {
    app.dj.start();
    app.talk.start();
    app.aiMusic.start();
    app.stations.start();
  }
})();

app.backups.start();

// Rescan hourly and clean up aired voice clips.
setInterval(() => {
  void app.library
    .rescan()
    .then(() => app.hits.refresh())
    .catch(() => undefined);
  void app.voice.sweep().catch(() => undefined);
}, 3600_000).unref();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void server.close().then(() => process.exit(0));
  });
}
