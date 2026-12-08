# Configuration

There are two places settings live:

1. **`.env`** for things Docker needs at startup: passwords, paths, ports, domains.
2. **The admin console** (`/admin`) for everything about the station itself. These are stored in the database and can be changed live. A few of them get seeded from `.env` the very first time the station starts, after that the console wins.

## .env

### Required

| Variable | What it is |
| --- | --- |
| `ADMIN_PASSWORD` | Password for the admin console and admin API |
| `ICECAST_SOURCE_PASSWORD` | Password playout uses to push audio into Icecast. Any long random string. |
| `MUSIC_PATH` | Your music folder on the host. Mounted read-only at `/music`. |

### Recommended

| Variable | Default | What it is |
| --- | --- | --- |
| `PUBLIC_URL` | `http://localhost` | The address listeners use. Used for share links, QR codes and the m3u file. No trailing slash. |
| `HTTP_PORT` | `80` | Port for the web player, API and streams |
| `TZ` | | Station timezone, e.g. `America/New_York`. Used for time checks and schedules. |
| `INTERNAL_TOKEN` | | Shared secret between playout and controller |

### HTTPS and sharing

| Variable | What it is |
| --- | --- |
| `DJARR_DOMAIN` | Your domain, for `--profile tls` |
| `ACME_EMAIL` | Email for Let's Encrypt |
| `HTTPS_PORT` | Defaults to `443` |
| `CLOUDFLARE_TUNNEL_TOKEN` | Token for `--profile tunnel` |

See [sharing.md](sharing.md).

### Seeded on first start

These only matter the first time. After that change them in the console.

| Variable | Default |
| --- | --- |
| `STATION_NAME` | `djarr radio` |
| `STATION_LANGUAGE` | `en` |
| `DJ_NAME` | `Nova` |
| `BRAIN_PROVIDER` | `ollama` |
| `BRAIN_MODEL` | `qwen3:4b` |
| `BRAIN_BASE_URL` | `http://ollama:11434` |
| `BRAIN_API_KEY` | |
| `VOICE_ENGINE` | `kokoro` |
| `NAVIDROME_URL`, `NAVIDROME_USER`, `NAVIDROME_PASSWORD` | |
| `JELLYFIN_URL`, `JELLYFIN_API_KEY` | |
| `PLEX_URL`, `PLEX_TOKEN` | |
| `AI_MUSIC_URL`, `AI_MUSIC_API_KEY` | |

### Audio and streams

| Variable | Default | What it is |
| --- | --- | --- |
| `STREAM_BITRATE` | `192` | MP3 bitrate in kbps |
| `CROSSFADE_SECONDS` | `3` | Crossfade length |
| `AUTOCUE` | `true` | Analyse songs for smart crossfades and loudness matching. Turn off on very slow machines. |
| `LOUDNESS_TARGET` | `-14` | Target loudness in LUFS |
| `STATION_AUDIO_PATH` | `./station-audio` | Folder with `jingles/` and `beds/` |
| `ICECAST_ADMIN_PASSWORD` | `ADMIN_PASSWORD` | Icecast's own admin |
| `ICECAST_MAX_CLIENTS` | `200` | Max listeners |
| `ICECAST_MAX_SOURCES` | `10` | One per stream: main, talk, AI and up to six extra stations. 10 covers everything |
| `TALK_ENABLED` | `true` | Whether playout serves the talk stream |
| `AI_ENABLED` | `true` | Whether playout serves the AI music stream |
| `DJARR_VERSION` | `latest` | Image tag to run |
| `PUID`, `PGID` | `1000` | User the controller and voice run as, and who owns `data` and `models` |

### AI music engine

| Variable | Default | What it is |
| --- | --- | --- |
| `ACESTEP_REF` | `v0.1.8` | ACE-Step release to build |
| `ACESTEP_MODEL` | `acestep-v15-turbo` | The music model |
| `ACESTEP_LM_MODEL` | `acestep-5Hz-lm-0.6B` | The planner model. Empty on GPUs with 6 GB or less. |

## The admin console

Everything below can be changed live in `/admin` or with `PUT /api/admin/settings` (see the [API reference](api.md)).

| Tab | What's in it |
| --- | --- |
| Station | Name, tagline, language, timezone, location for weather |
| DJ | Name, style, how often they talk, max words per link, AI song picks on or off |
| Brain | Provider, model, URL, API key, temperature, daily token budget, a test button |
| Voice | Engine, voice, speed |
| Shows | Extra DJs and a weekly schedule |
| News | Headlines on or off, how often, how many, which feeds |
| Jingles | Jingles between songs, music beds under the DJ and their level |
| Talk channel | Shows, schedule, episodes |
| AI music | Genres, songs per month, rotation, render window, engine |
| Music | Folder, Navidrome, Jellyfin, Plex |
| Sharing | Who can listen, requests, share links and QR code |
| Backup | Download, daily backups, restore |

![DJ settings](assets/screenshots/admin-dj.png)

## Languages and voices

The DJ talks in the station language. Each language has a pack in `apps/controller/src/locales` with the on-air phrasing and default voices. Adding a language is one JSON file.

| Language | Code | Kokoro | Piper |
| --- | --- | --- | --- |
| English | `en` | `af_heart` | `en_US-lessac-medium` |
| Spanish | `es` | `ef_dora` | `es_ES-davefx-medium` |
| French | `fr` | `ff_siwis` | `fr_FR-siwis-medium` |
| German | `de` | | `de_DE-thorsten-medium` |
| Italian | `it` | `if_sara` | `it_IT-riccardo-x_low` |
| Brazilian Portuguese | `pt-br` | `pf_dora` | `pt_BR-faber-medium` |
| Japanese | `ja` | `jf_alpha` | |
| Mandarin | `zh` | `zf_xiaobei` | `zh_CN-huayan-medium` |
| Dutch | `nl` | | `nl_NL-mls-medium` |
| Polish | `pl` | | `pl_PL-gosia-medium` |
| Swedish | `sv` | | `sv_SE-nst-medium` |
| Hindi | `hi` | `hf_alpha` | `hi_IN-pratham-medium` |

With `kokoro`, languages Kokoro doesn't have fall back to Piper. With `chatterbox`, every language in the table works; the voice name is the Kokoro voice it copies (or a clip of your own in `models/refs/`).

| Variable | Default | What it is |
| --- | --- | --- |
| `CHATTERBOX_URL` | `http://chatterbox:8030` | Set on the voice container. Where the Chatterbox service is. |
| `CHATTERBOX_EN_MODEL` | `auto` | Set on the chatterbox container. `auto` (Turbo on a GPU, Nano on a CPU), `nano`, `turbo` or `multilingual`. |
| `CHATTERBOX_DEVICE` | `auto` | Set on the chatterbox container. `auto`, `cpu`, `cuda`, `xpu` or `mps`. |

## Daily token budget

Using a paid API? Set **Brain → Daily token budget**. When it runs out the DJ switches to templated links until midnight UTC. `0` means no limit.

## Backups

The station makes a backup of its database every day and keeps the last 7, in the `data` volume under `backups/`. In **Admin → Backup** you can download one, or download a fresh one right now, or upload one to restore. Restoring restarts the controller and keeps the old database next to it as `djarr.db.before-restore`.

Backups cover settings, history, requests, episodes and playlists. They don't include the audio files (talk episodes and AI songs live in the `data` volume), so back that volume up too if you care about them.

![Backups](assets/screenshots/admin-backup.png)
