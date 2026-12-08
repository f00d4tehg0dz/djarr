# Getting started

## What you need

- Docker with Compose v2
- A folder of music (mp3, flac, ogg, opus, m4a, aac, wav, aiff), or a Navidrome, Jellyfin or Plex server
- About 4 GB of RAM free for the default LLM. A GPU is nice but not required for the music and talk channels.
- An NVIDIA GPU (6 GB+) only if you want the AI music channel

Runs fine on a regular Linux box, a NAS or a mini PC. amd64 and arm64 both work.

## Install

```sh
git clone https://github.com/f00d4tehg0dz/djarr && cd djarr
cp .env.example .env
```

Open `.env` and set at least these three:

```sh
ADMIN_PASSWORD=something-long
ICECAST_SOURCE_PASSWORD=something-else-long
MUSIC_PATH=/path/to/your/music
```

Then start it with the bundled Ollama and pull the model:

```sh
docker compose --profile ollama up -d --build
docker compose exec ollama ollama pull qwen3:4b
```

Already running Ollama or LM Studio somewhere? Skip `--profile ollama` and point `BRAIN_BASE_URL` at it.

## First run

1. Go to http://localhost/admin and sign in with your `ADMIN_PASSWORD`.
2. The setup wizard asks for five things: station name, brain, voice, music and sharing.
3. Open http://localhost and press **Tune in**.

The first DJ break takes a bit longer because the voice model downloads on first use (about 350 MB for Kokoro). After that it's quick.

![Setup wizard](assets/screenshots/setup-wizard.png)

## Picking a brain

The "brain" is the LLM that picks songs and writes what the DJ says.

| Provider | `BRAIN_PROVIDER` | `BRAIN_BASE_URL` | Notes |
| --- | --- | --- | --- |
| Ollama | `ollama` | `http://ollama:11434` | Default. Local. |
| OpenAI-compatible | `openai` | e.g. `http://lmstudio:1234/v1` | LM Studio, llama.cpp, vLLM, OpenRouter, OpenAI |
| Anthropic | `anthropic` | leave blank | Needs `BRAIN_API_KEY` |
| Google Gemini | `gemini` | leave blank | Needs `BRAIN_API_KEY` |
| None | `none` | | DJ uses short templated links, rotation picks the songs |

Small local models I've had good results with:

| Model | Size | Notes |
| --- | --- | --- |
| `qwen3:4b` | ~2.5 GB | Default. Good across languages. |
| `qwen3:1.7b` | ~1.4 GB | Raspberry Pi 5 or a NAS with no GPU |
| `gemma3:4b` | ~3.3 GB | Good alternative, lots of languages |

On a CPU only machine a 4B model writes a DJ link in about 8 seconds, which is fine because the DJ always works one song ahead. Talk shows take longer (minutes per segment) so those get made hours before they air.

If the brain is down or slow the music keeps going. The DJ falls back to short templated links until it's back.

## Picking a voice

| `VOICE_ENGINE` | What you get |
| --- | --- |
| `chatterbox` | The most realistic by a mile. 23 languages. Runs in its own container (see below). |
| `kokoro` | Natural sounding and light. Falls back to Piper for languages Kokoro doesn't speak. |
| `piper` | Lighter on CPU, more languages. |
| `none` | No talking, just music. |

Voices download on first use into the `models` volume.

### Chatterbox

Kokoro is good, but [Chatterbox](https://github.com/resemble-ai/chatterbox) actually sounds like a person on the radio. It's heavier, so it lives in its own container and you turn it on with a profile:

```sh
docker compose --profile chatterbox up -d          # any machine, CPU
docker compose --profile chatterbox-nvidia up -d   # NVIDIA GPU
docker compose --profile chatterbox-intel up -d    # Intel Arc (A-series, B570, B580)
```

Then pick **Chatterbox** under Admin → Voice (or per DJ, or per talk show character).

How it works:

- English uses Chatterbox Nano (110M). It runs fine on a CPU, a few seconds per DJ link. Every other language uses Chatterbox Multilingual (23 languages), which really wants a GPU.
- Chatterbox copies a voice from a short clip. By default djarr makes that clip with the Kokoro voice you'd otherwise get (so `am_michael` under Chatterbox sounds like a much more alive `am_michael`). Kokoro has no German, so German DJs start from Kokoro's English voice.
- Want a specific voice? Drop a clean 10 second WAV in `models/refs/<name>.wav` and set the voice to `<name>`. Only use a voice you've got the right to use, like your own.
- If the Chatterbox container is down or still downloading its models, Kokoro reads the line instead, so the DJ never goes quiet. The system check at the top of Admin tells you which one is talking.
- Chatterbox puts an inaudible watermark in everything it makes. That's Resemble's thing, not mine, and I'm fine with it.

The first line after starting it is slow because the models download (about 1 GB for Nano, a few more for Multilingual) into the `models` volume.

## Updating

```sh
git pull
docker compose --profile ollama up -d --build
```

Your settings, history and episodes live in the `data` volume, so they survive updates. Grab a backup from **Admin → Backup** before big upgrades anyway.

## Next

- [Configuration](configuration.md) for every setting
- [Channels](channels.md) to turn on talk and AI music
- [Sharing](sharing.md) to put it on the internet
