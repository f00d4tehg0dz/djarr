# Architecture

```
listeners ──> edge (nginx) ──┬──> controller   DJ brain, queue, requests, API, web player
                             └──> icecast      the streams
controller ──> playout (Liquidsoap) ──> icecast
controller ──> LLM (Ollama, OpenAI-compatible, Anthropic, Gemini)
controller ──> voice sidecar (Kokoro, Piper) ──> chatterbox (optional)
controller ──> music model (ACE-Step 1.5, optional, GPU)
```

## Services

| Service | Tech | Job |
| --- | --- | --- |
| `controller` | Node 22, TypeScript, Fastify, SQLite (`node:sqlite`) | The brains of the station. Indexes music, picks songs, writes DJ links, takes requests, makes talk episodes and AI playlists, serves the API and the web player. |
| `playout` | Liquidsoap 2.4 | Plays whatever the controller queues. Crossfades, loudness, three outputs to Icecast. Falls back to random library songs if the queue ever runs dry. Reports every track change back to the controller. |
| `icecast` | Icecast 2.4 | Serves the `radio`, `talk` and `ai` mounts |
| `voice` | Python, FastAPI | Text to speech with Kokoro or Piper, and mixes music beds under speech. Hands Chatterbox lines to the `chatterbox` service. |
| `chatterbox` | Python, PyTorch | Optional, the most realistic voice (`--profile chatterbox`, `chatterbox-nvidia` or `chatterbox-intel`) |
| `edge` | nginx | The only thing exposed. Web player, API and streams on one port, HTTPS when a cert exists, listener auth for private streams. |
| `ollama` | Ollama | Optional local LLM (`--profile ollama`) |
| `acestep` | ACE-Step 1.5 | Optional music model (`--profile aimusic`) |

## How a song gets on air

1. The DJ loop asks playout how deep its queue is. If it's running low, it plans the next block.
2. The picker chooses the next song: a pending request first, otherwise the brain picks from a shortlist (recent plays and the current show's genres are taken into account), or weighted random rotation if AI picks are off.
3. If it's time for the DJ to talk, the brain writes a short link with context (time, weather, what just played, what's next, any shout-out). If the brain fails or is over budget, a template in the station language is used instead.
4. The voice sidecar turns the script into a WAV, mixed over a bed if there is one.
5. The controller pushes the voice and the song to playout's queue with annotations (kind, title, artist, ids).
6. When something actually starts playing, playout calls `/internal/on-air`. The controller logs it, updates now playing, and pushes an event to every listener.

The DJ is always a block ahead of what's on air, so a slow model never means dead air.

## Talk channel

The producer works hours ahead. It plans an episode with the brain, writes each segment as lines per character, records every line through the voice sidecar, stitches them into WAVs per segment, and stores a manifest. At airtime the talk channel feeds the manifest (talk segments and library songs) to playout's talk queue. With guests switched on it swaps the library songs for AI music songs and tells playout (`POST /talk/library off`) not to fill gaps from the library either.

## AI music channel

The writer asks the brain for song briefs per genre (title, caption, bpm, key, lyrics). The renderer sends them to ACE-Step one at a time inside the render window and polls until each one is done. The channel then plays the ready songs in genre blocks on the station clock, with a short spoken intro at each block change.

## Code layout

```
apps/
  controller/     the server (AGPL)
    src/
      brain/      LLM providers and token budget
      dj/         DJ loop, picker, scripts, requests, news, schedule
      library/    folder scanner, Navidrome, Jellyfin, Plex
      talk/       talk shows: prompts, producer, channel
      aimusic/    AI songs: writer, ACE-Step client, channel, cover art
      locales/    one JSON language pack per language
      routes/     public, admin and internal HTTP routes
    test/
    scripts/      prompt-check and build helpers
  web/            React player and admin console (MIT)
  mobile/         Expo app for iOS and Android (MIT)
services/
  playout/        Liquidsoap script
  voice/          TTS sidecar
deploy/
  edge/           nginx config
  truenas/        TrueNAS compose file
e2e/              browser tests against the full Docker stack
```

## Data

Everything persistent lives in the `data` volume:

- `djarr.db`: settings, tracks, plays, requests, episodes, playlists, songs
- `clips/`: recorded DJ links (cleaned up as they age)
- `talk/<episode>/`: talk episode audio
- `aimusic/<playlist>/`: AI songs and their cover art
- `backups/`: daily database backups

Voice models live in the `models` volume.

## Design choices

- **Music never stops for the AI.** Every AI step has a fallback: templates for DJ links, rotation for picks, skipping voice if TTS fails, playout's own safety playlist if the queue empties.
- **One process, one database.** SQLite is plenty for a radio station and makes backup a single file.
- **Settings live in the database.** `.env` only seeds the first start, so the console is always the source of truth.
- **Everything slow happens ahead of time.** Talk episodes hours early, AI songs overnight, DJ links one block ahead.
