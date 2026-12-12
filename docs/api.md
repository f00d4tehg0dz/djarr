# API reference

Everything the web player, the admin console and the mobile app do goes through this API, so anything you can click you can also script.

Base URL is your station, e.g. `http://localhost`. All bodies are JSON unless noted. Errors look like `{ "error": "what went wrong" }`.

- [Listener API](#listener-api)
- [Streams](#streams)
- [Live events](#live-events)
- [Admin API](#admin-api)

## Auth

**Listeners.** Public and unlisted stations need nothing. On a private or accounts station every listener route (except `/api/health`, `/api/station`, `/api/auth`, `/api/login` and `/api/logout`) needs a key: the listener key from `POST /api/auth` (private) or the sign-in token from `POST /api/login` (accounts). Send it any one of these ways:

- the `djarr_key` cookie (set by either of those)
- a `?key=` query parameter
- an `x-djarr-key` header

Without it you get `401`. If guests are switched on, people without a key can still use `/api/talk/*`, `/api/ai/*`, `/api/events` (talk and AI events only) and the `talk` and `ai` streams.

**Admin.** Every `/api/admin/*` route needs the admin password, either as `Authorization: Bearer <ADMIN_PASSWORD>` or HTTP basic auth (any username).

```sh
export DJARR=http://localhost
export AUTH="Authorization: Bearer $ADMIN_PASSWORD"
```

---

## Listener API

### `GET /api/health`

`{ "ok": true }`. Handy for uptime checks.

### `GET /api/station`

Everything a player needs to set itself up.

```json
{
  "name": "Night Owl Radio",
  "tagline": "Music for the small hours",
  "language": "en",
  "dj": "Nova",
  "show": null,
  "streamUrl": "http://localhost/stream/radio",
  "shareUrl": "http://localhost",
  "requestsEnabled": true,
  "visibility": "unlisted",
  "requiresPassword": false,
  "signIn": null,
  "guests": false,
  "you": "full",
  "setupComplete": true,
  "plan": "Self-hosted",
  "languages": [{ "code": "en", "name": "English" }, { "code": "es", "name": "Spanish" }],
  "talk": { "enabled": true, "name": "Night Owl Radio Talk", "streamUrl": "http://localhost/stream/talk" },
  "ai": { "enabled": true, "name": "Night Owl Radio AI", "streamUrl": "http://localhost/stream/ai" }
}
```

### `POST /api/auth`

Unlock a private station.

```json
{ "password": "listener-password" }
```

Returns `{ "ok": true, "key": "..." }` and sets the `djarr_key` cookie. `401` if the password is wrong. On a station that isn't private it just returns `{ "ok": true, "key": null }`.

`signIn` is `"password"`, `"account"` or `null`. `you` says what the caller's key gets them: `full`, `guest` (talk and AI only) or `none`. Guests get an empty `stations` list.

### `POST /api/login`

Sign in to an accounts station.

```json
{ "username": "sam", "password": "their-password" }
```

Returns `{ "ok": true, "key": "u1.…", "username": "sam" }` and sets the `djarr_key` cookie. The key is short on purpose so it fits next to a stream URL. `401` if the details are wrong, `429` after ten wrong tries in ten minutes. `admin` with the `ADMIN_PASSWORD` works on any locked station.

### `POST /api/logout`

Clears the `djarr_key` cookie. Apps just forget their key.

### `GET /api/now-playing`

```json
{
  "onAir": {
    "kind": "track",
    "title": "Blue Room",
    "artist": "Velvet Static",
    "trackId": 42,
    "script": null,
    "requestId": null,
    "startedAt": "2026-12-07T15:02:11.000Z",
    "host": "Nova",
    "show": null
  }
}
```

`kind` is one of `track`, `voice` (the DJ talking, `script` has what they said), `news`, `jingle`, `talk` or `safety` (fallback music if the DJ fell behind).

### `GET /api/history?limit=20`

Recently aired items, newest first, same shape as `onAir`. `limit` goes up to 100.

### `GET /api/schedule`

The week's DJ shows.

```json
{
  "timezone": "America/New_York",
  "slots": [{ "days": [5], "start": "22:00", "end": "02:00", "show": "The Late Lounge", "host": "Max" }],
  "defaultHost": "Nova"
}
```

`days` is 0 for Sunday through 6 for Saturday. A slot that ends before it starts runs past midnight.

### `POST /api/requests`

Ask the DJ for something.

```json
{ "text": "something mellow from the 90s", "name": "Sam" }
```

`text` is 2 to 300 characters, `name` is optional (up to 40). Returns `202` with `{ "id": 7, "status": "pending" }`.

| Status | When |
| --- | --- |
| `400` | Text missing or too long |
| `403` | Requests are turned off |
| `429` | This listener hit their hourly limit |

### `GET /api/requests/:id`

`{ "id": 7, "status": "queued", "note": null }`

Status goes `pending` → `matched` → `queued` → `played`, or ends at `unmatched` or `rejected` with a `note` saying why. You also get these live on the event stream.

### Talk channel

| Route | Returns |
| --- | --- |
| `GET /api/talk/now-playing` | `{ onAir, episode }`. `episode` is `{ episodeId, title, show }` while one is airing, otherwise `null`. |
| `GET /api/talk/history?limit=20` | Recently aired on the talk stream |
| `GET /api/talk/schedule` | `{ timezone, upcoming: [{ show, host, guest, premise, start, end }] }` for the next 7 days |

### AI music channel

| Route | Returns |
| --- | --- |
| `GET /api/ai/now-playing` | `{ onAir, song, playlist }` |
| `GET /api/ai/songs/:id/cover.png` | Cover art for a song (PNG, cached for a day) |
| `GET /api/ai/history?limit=20` | Recently aired on the AI stream |
| `GET /api/ai/schedule` | `{ timezone, playlist: { label, songs }, blocks: [{ genre, start, end }] }` |

`song` looks like this (lyrics are empty for instrumentals):

```json
{
  "title": "Paper Planes at Dawn",
  "genre": "pop",
  "caption": "bright synth-pop, female vocal, 118 bpm",
  "lyrics": "[Verse 1]\nStreetlights hum a song we used to know\n...",
  "instrumental": false,
  "cover": "/api/ai/songs/12/cover.png"
}
```

### Stations and album art

| Route | Returns |
| --- | --- |
| `GET /api/stations/now-playing` | `{ items: [{ slot, onAir }] }` for the extra music stations |
| `GET /api/stations/:slot/history?limit=20` | Recently played on that station |
| `GET /api/art/:trackId` | Album art for a library song (JPEG/PNG/WebP), or 404 when there isn't any |

`GET /api/station` lists the stations that are on as `stations: [{ slot, name, description, streamUrl }]`. History items and `onAir` carry `trackId` and `album` for library songs.

## Streams

| Route | What |
| --- | --- |
| `GET /stream/radio` | The music channel, MP3 |
| `GET /stream/talk` | The talk channel, MP3 |
| `GET /stream/ai` | The AI music channel, MP3 |
| `GET /stream/station-N` | Extra music station N (1 to 6), MP3 |
| `GET /listen.m3u` | Playlist file for VLC, foobar2000, car stereos. Includes the key on private stations. |

On a private station add `?key=...` to stream URLs.

## Live events

### `GET /api/events`

Server-sent events. You get the current `on-air` right away, then:

| Event | Data |
| --- | --- |
| `on-air` | Music channel changed (same shape as `onAir`) |
| `talk-on-air` | Talk channel changed |
| `ai-on-air` | AI channel changed |
| `request` | `{ id, status, note }` when any request moves |

There's a comment ping every 25 seconds to keep proxies from closing it.

```js
const events = new EventSource("/api/events");
events.addEventListener("on-air", (e) => console.log(JSON.parse(e.data)));
```

---

## Admin API

### Settings

| Route | What it does |
| --- | --- |
| `GET /api/admin/settings` | All settings. Secrets (API keys, passwords) come back masked. |
| `PUT /api/admin/settings` | Change settings. Send only what you want to change, it's a deep merge. Returns the new settings. |

```sh
curl -X PUT -H "$AUTH" -H 'content-type: application/json' $DJARR/api/admin/settings -d '{
  "station": { "language": "es", "location": { "label": "Madrid", "latitude": 40.42, "longitude": -3.70 } },
  "dj": { "talkEvery": 3 }
}'
```

Bad values get a `400` with the reason. Setting `brain.provider` to `hosted` is refused for now (that's coming later).

The full shape is the `Settings` schema in [`apps/controller/src/settings.ts`](../apps/controller/src/settings.ts). Top level keys: `station`, `brain`, `voice`, `dj`, `personas`, `schedule`, `news`, `imaging`, `talk`, `aiMusic`, `sources`, `access`, `requests`, `setupComplete`. `voice` is `{ engine, voice, speed, delivery }`, where `delivery` (`calm`, `natural` or `lively`) only matters for Chatterbox.

### Library

| Route | What it does |
| --- | --- |
| `GET /api/admin/library` | `{ total, bySource }` |
| `POST /api/admin/library/scan` | Rescan every source. Returns the counts. |
| `POST /api/admin/sources/:name/test` | Test `navidrome`, `jellyfin` or `plex`. Body is that source's settings. `502` with the error if it can't connect. |
| `GET /api/admin/library/genres` | The 40 most common genres in the library: `{ items: [{ genre, count }] }` |
| `POST /api/admin/stations/preview` | Which songs an extra station would play. Body `{ genres, artists, decades }`, returns `{ count, sample }` |

### Voices

| Route | What it does |
| --- | --- |
| `GET /api/admin/voices` | The voice library: `{ kokoro: [...], clips: [...], builtin: [...] }`. Each voice has `id`, `name`, `kind`, and for Kokoro voices `lang`, `accent` and `gender`. |
| `POST /api/admin/voices/preview` | Hear a voice. Body `{ "engine": "chatterbox", "voice": "am_michael", "text": "optional line" }`. Returns a WAV. Leave both out for the station's own voice. |
| `PUT /api/admin/voices/clips/:name` | Save your own reference clip for Chatterbox. Body `{ "audio": "<base64 WAV>" }`, 6 to 20 seconds of clear speech. Only use a voice you have the right to use. |
| `DELETE /api/admin/voices/clips/:name` | Delete a clip (and its tags, if it was imported) |
| `GET /api/admin/voices/catalog` | The custom voices djarr knows about: `{ voices: [{ id, name, role, lang, gender, age, tags, origin, author, installed }], skipped }`. `origin` is `voicecreator` (Voice Creator's own voices) or `community`. |
| `POST /api/admin/voices/catalog/import` | Download them into the library. Body `{ "ids": [...], "community": false }`; leave `ids` out for all of them. Returns `{ imported, already, failed }`. Imported clips show up in `GET /api/admin/voices` with `role`, `lang`, `gender`, `age` and `tags`. |

### Brain and usage

| Route | What it does |
| --- | --- |
| `POST /api/admin/brain/test` | Asks the brain to say "on air". Returns `{ ok, reply, ms }`, or `502` with the error. |
| `GET /api/admin/usage` | `{ tokensToday, dailyBudget }` |
| `GET /api/admin/billing` | Current plan. Always the free self-hosted plan for now. |

### On air

| Route | What it does |
| --- | --- |
| `GET /api/admin/on-air-host` | Which DJ and show are on right now by the schedule |
| `GET /api/admin/requests` | The last 50 requests |
| `GET /api/admin/users` | Listener accounts: `{ items: [{ id, username, createdAt, lastSeenAt }] }` |
| `POST /api/admin/users` | `{ "username", "password" }` makes an account (password 6+ characters) |
| `PUT /api/admin/users/:id/password` | `{ "password" }` sets a new one and signs them out everywhere |
| `DELETE /api/admin/users/:id` | Deletes the account and signs them out |
| `GET /api/admin/share` | `{ visibility, playerUrl, streamUrl, playlistUrl, appLink }`, with the key baked in for private stations |
| `POST /api/admin/news/preview` | Fetch headlines without airing them. Optional body `{ "feeds": ["https://..."] }`. |
| `GET /api/admin/news/defaults` | Default feeds for the station language |
| `GET /api/admin/imaging` | Jingles and beds found in the station-audio folder |

### Talk channel

| Route | What it does |
| --- | --- |
| `GET /api/admin/talk/episodes` | The last 50 episodes with status and progress, plus what's being made and what's airing |
| `GET /api/admin/talk/episodes/:id` | One episode with its full transcript |
| `POST /api/admin/talk/produce` | Make an episode now. Body `{ "showId": "talk-it-out", "air": false }`. With `air: true` it goes on air by itself once ready. `202` with the new id. Needs a brain. |
| `GET /api/admin/talk/templates` | The show template gallery: `{ items: [{ blurb, mix, show, voices }] }`. `voices` is `{ host, guest }`, the recommended Kokoro voice ids for the cast (Chatterbox copies them). With Chatterbox and imported library clips that fit the show's `voiceTags`, those clip ids come back instead. |
| `POST /api/admin/talk/episodes/:id/air` | Put a ready episode on air now |
| `DELETE /api/admin/talk/episodes/:id` | Delete an episode and its audio. `409` if it's being made or on air. |

Episode status goes `queued` → `writing` → `rendering` → `ready`, or `failed` with an `error`.

### AI music

| Route | What it does |
| --- | --- |
| `GET /api/admin/ai` | Engine status, what it's doing, render window, next rotation, all playlists with song counts |
| `GET /api/admin/ai/playlists/:id/songs` | Every song in a playlist with its brief and status |
| `POST /api/admin/ai/playlists` | Start the next playlist now. `201`. |
| `POST /api/admin/ai/playlists/:id/live` | Put a playlist on air. `409` if it has no finished songs. |
| `POST /api/admin/ai/playlists/:id/retry` | Retry failed songs. Returns `{ retried }`. |
| `DELETE /api/admin/ai/playlists/:id` | Delete a playlist and its audio. `409` if it's live. |
| `DELETE /api/admin/ai/songs/:id` | Delete one song. `409` while it's rendering. |
| `POST /api/admin/ai/render-now` | Render outside the nightly window until the playlist is done. Body `{ "on": false }` turns it back off. |
| `POST /api/admin/ai/engine/test` | `{ ok }`, whether ACE-Step answers |
| `POST /api/admin/ai/engine/trial` | Start a 15 second test song right now. `409` if one is already going |
| `GET /api/admin/ai/engine/trial` | `{ state: idle\|running\|failed\|done, step?, error?, seconds? }` |
| `GET /api/admin/ai/engine/trial.mp3` | The finished test song |
| `GET /api/admin/hits` | Hits lookups: `{ artists, checked, found, hits, running, lastError, sample }` |
| `POST /api/admin/hits/refresh` | Look up artists not checked in a month. Body `{ "force": true }` redoes all of them |
| `GET /api/admin/checks` | The system check: `{ items: [{ id, name, level: ok\|warn\|bad\|off, detail, fix? }] }` |

### Backups

| Route | What it does |
| --- | --- |
| `GET /api/admin/backup` | Download a fresh backup of the database |
| `GET /api/admin/backups` | The automatic daily backups: `[{ name, bytes, createdAt }]` |
| `GET /api/admin/backups/:name` | Download one of them |
| `POST /api/admin/restore` | Upload a backup as the raw request body (`application/octet-stream`). The controller checks it, then restarts to swap it in. |

```sh
curl -H "$AUTH" -o djarr.db $DJARR/api/admin/backup
curl -X POST -H "$AUTH" -H 'content-type: application/octet-stream' --data-binary @djarr.db $DJARR/api/admin/restore
```

A backup from a newer version of djarr than the one running is refused.
