import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type Db = DatabaseSync;

const MIGRATIONS: string[] = [
  `CREATE TABLE tracks (
     id INTEGER PRIMARY KEY,
     path TEXT NOT NULL UNIQUE,
     title TEXT NOT NULL,
     artist TEXT NOT NULL DEFAULT '',
     album TEXT NOT NULL DEFAULT '',
     genre TEXT NOT NULL DEFAULT '',
     year INTEGER,
     duration REAL,
     bpm REAL,
     mtime REAL NOT NULL,
     added_at TEXT NOT NULL DEFAULT (datetime('now')),
     missing INTEGER NOT NULL DEFAULT 0
   );
   CREATE INDEX tracks_artist ON tracks(artist);
   CREATE TABLE plays (
     id INTEGER PRIMARY KEY,
     kind TEXT NOT NULL,
     track_id INTEGER REFERENCES tracks(id),
     title TEXT NOT NULL,
     artist TEXT NOT NULL DEFAULT '',
     script TEXT,
     request_id INTEGER,
     started_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE INDEX plays_started ON plays(started_at);
   CREATE TABLE requests (
     id INTEGER PRIMARY KEY,
     text TEXT NOT NULL,
     requester TEXT NOT NULL DEFAULT '',
     client TEXT NOT NULL DEFAULT '',
     status TEXT NOT NULL DEFAULT 'pending',
     track_id INTEGER REFERENCES tracks(id),
     note TEXT,
     created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE TABLE settings (
     key TEXT PRIMARY KEY,
     value TEXT NOT NULL
   );`,
  // 2: tracks can come from media servers; path is "<source>:<id>" for those.
  `ALTER TABLE tracks ADD COLUMN source TEXT NOT NULL DEFAULT 'local';
   CREATE INDEX tracks_source ON tracks(source);
   CREATE TABLE usage (
     day TEXT PRIMARY KEY,
     tokens INTEGER NOT NULL DEFAULT 0
   );`,
  // 3: the talk channel. Plays are logged per channel; episodes are produced ahead of air.
  `ALTER TABLE plays ADD COLUMN channel TEXT NOT NULL DEFAULT 'radio';
   CREATE INDEX plays_channel ON plays(channel, id);
   CREATE TABLE talk_episodes (
     id TEXT PRIMARY KEY,
     show_id TEXT NOT NULL,
     title TEXT NOT NULL DEFAULT '',
     status TEXT NOT NULL DEFAULT 'queued',
     slot_key TEXT,
     progress TEXT,
     error TEXT,
     manifest TEXT,
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     ready_at TEXT,
     last_aired_at TEXT,
     airings INTEGER NOT NULL DEFAULT 0
   );
   CREATE UNIQUE INDEX talk_episodes_slot ON talk_episodes(slot_key) WHERE slot_key IS NOT NULL;`,
  // 4: the AI music channel. A playlist is one rotation (about a month) of generated songs.
  `CREATE TABLE ai_playlists (
     id INTEGER PRIMARY KEY,
     label TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'building',
     language TEXT NOT NULL DEFAULT 'en',
     genres TEXT NOT NULL DEFAULT '[]',
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     live_at TEXT,
     archived_at TEXT
   );
   CREATE TABLE ai_songs (
     id INTEGER PRIMARY KEY,
     playlist_id INTEGER NOT NULL REFERENCES ai_playlists(id) ON DELETE CASCADE,
     genre TEXT NOT NULL,
     title TEXT NOT NULL,
     caption TEXT NOT NULL,
     lyrics TEXT NOT NULL DEFAULT '',
     bpm INTEGER,
     key_scale TEXT,
     instrumental INTEGER NOT NULL DEFAULT 0,
     status TEXT NOT NULL DEFAULT 'brief',
     task_id TEXT,
     file TEXT,
     duration REAL,
     error TEXT,
     attempts INTEGER NOT NULL DEFAULT 0,
     plays INTEGER NOT NULL DEFAULT 0,
     last_played_at TEXT,
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     ready_at TEXT
   );
   CREATE INDEX ai_songs_playlist ON ai_songs(playlist_id, status);`,
  // Hits: a 0..1 score per track and a cache of each artist's top songs.
  `ALTER TABLE tracks ADD COLUMN hit REAL;
   CREATE TABLE artist_hits (
     artist_key TEXT PRIMARY KEY,
     mbid TEXT,
     top TEXT,
     checked_at TEXT NOT NULL
   );`,
  // Each artist's genres from MusicBrainz, most voted first (JSON array), for station filters.
  `ALTER TABLE artist_hits ADD COLUMN genres TEXT;`,
  // Listener accounts, for stations where people sign in.
  `CREATE TABLE users (
     id INTEGER PRIMARY KEY,
     username TEXT NOT NULL UNIQUE,
     password_hash TEXT NOT NULL,
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     last_seen_at TEXT
   );`,
];

/** The schema version this build writes. */
export const SCHEMA_VERSION = MIGRATIONS.length;

export function openDb(file: string): Db {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  migrate(db);
  return db;
}

function migrate(db: Db): void {
  db.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)");
  const row = db.prepare("SELECT version FROM schema_version").get() as { version: number } | undefined;
  let version = row?.version ?? 0;
  if (!row) db.prepare("INSERT INTO schema_version (version) VALUES (0)").run();
  for (; version < MIGRATIONS.length; version++) {
    db.exec("BEGIN");
    try {
      db.exec(MIGRATIONS[version]!);
      db.prepare("UPDATE schema_version SET version = ?").run(version + 1);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
}
