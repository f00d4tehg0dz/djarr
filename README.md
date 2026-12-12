<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
    <img src="docs/assets/logo-light.svg" alt="djarr" width="360">
  </picture>
</p>

<p align="center">Your own radio station, with an AI DJ, running on your own box.</p>

---

djarr plays your music library as a real radio station. One stream, everyone hears the same thing. Between songs a DJ talks: station idents, time checks, weather, a bit about the next track, shout-outs for requests. Listeners can ask for stuff in plain words ("something mellow from the 90s") and the DJ figures it out.

It can also run a few extra channels if you want them:

- **Talk**: AI-written and voiced shows on a weekly schedule. Pick from twelve show templates (call-in advice, a car-repair call-in, late-night dating advice, science chat, spooky stories and more) or write your own. Every character gets their own voice and episodes fill the whole slot you schedule.
- **AI music**: songs written by the LLM and rendered on your GPU with ACE-Step, in genre blocks, with a fresh playlist every 30 days.
- **Stations**: up to six extra music-only streams cut from your library by genre, artist or decade. A jazz station, an 80s station, whatever.

Everything runs locally. Small LLM (qwen3:4b by default), local voices (Chatterbox, Kokoro or Piper), Icecast for the stream. No cloud account needed.

<p align="center">
  <img src="docs/assets/screenshots/player.png" width="32%" alt="Music channel">
  <img src="docs/assets/screenshots/player-talk.png" width="32%" alt="Talk channel">
  <img src="docs/assets/screenshots/player-ai.png" width="32%" alt="AI music channel">
</p>

<p align="center">
  <img src="docs/assets/screenshots/admin-talk.png" width="49%" alt="Talk shows in the console">
  <img src="docs/assets/screenshots/voice-library.png" width="49%" alt="Voice library">
</p>

## Quick start

You need Docker and a folder of music.

```sh
git clone https://github.com/f00d4tehg0dz/djarr && cd djarr
cp .env.example .env        # set ADMIN_PASSWORD, ICECAST_SOURCE_PASSWORD, MUSIC_PATH
docker compose --profile ollama up -d --build
docker compose exec ollama ollama pull qwen3:4b
```

Go to http://localhost/admin, sign in, and the setup wizard walks you through the rest. Then hit http://localhost and press **Tune in**.

## What's in the box

- AI DJ that talks between songs in 12 languages
- Realistic voices with Chatterbox (or lighter Kokoro and Piper), a voice library you can audition, and your own voice from a 10 second clip
- An old school tuning dial to flip between stations, and a share link for each one
- Plays mostly the hits: each artist's best-known songs, not random album tracks
- Requests in plain language, with a per-listener limit
- Multiple DJs on a weekly show schedule
- Hourly news headlines from RSS (off by default)
- Jingles, music beds, smart crossfades and loudness matching
- Music from a folder, Navidrome, Jellyfin or Plex
- Real album art (from your files, your media server, or the Cover Art Archive)
- Web player (installable PWA) and iOS/Android app
- Public, unlisted or password protected stations, with a QR code to share
- HTTPS via Let's Encrypt or Cloudflare Tunnel
- TrueNAS SCALE app
- Simple admin console: a short menu, a save bar, and a system check that tells you what's broken and takes you to the fix
- Backups and a full REST API

## Docs

- [Getting started](docs/getting-started.md)
- [Configuration](docs/configuration.md)
- [Channels: music, talk and AI music](docs/channels.md)
- [Music sources](docs/music-sources.md)
- [Sharing and HTTPS](docs/sharing.md)
- [TrueNAS SCALE](docs/truenas.md)
- [Web player on Vercel](docs/vercel.md)
- [Mobile app](docs/mobile.md)
- [API reference](docs/api.md)
- [Architecture](docs/architecture.md)
- [Testing](docs/testing.md)
- [Troubleshooting](docs/troubleshooting.md)

## Contributing

Bug reports and PRs are welcome. Have a look at [CONTRIBUTING.md](CONTRIBUTING.md) first. Tests go in with the change.

## License

Server is [AGPL-3.0-or-later](LICENSE). The web app and mobile app are MIT. Voices use Piper (GPL-3.0), Kokoro (Apache-2.0) and, optionally, Chatterbox (MIT). The optional music model, ACE-Step 1.5, is MIT.
