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
2. The setup wizard asks for five things: station name, brain, voice, music and sharing. It guesses your time zone from your browser, and every step can be changed later.
3. Open http://localhost and press **Tune in**.

After the wizard you land in the console. The menu on the left has everything, grouped into what's on air (station, DJs, voice, news, jingles, requests), the extra channels (stations, talk shows, AI music) and setup (brain, music, sharing, backup). The bar across the top is the system check: if something's broken it says what, and **Details** tells you how to fix it.

![The console](assets/screenshots/admin-dj.png)

The first DJ break takes a bit longer because the voice model downloads on first use (about 350 MB for Kokoro). After that it's quick.

![Setup wizard](assets/screenshots/setup-wizard.png)

## Picking a brain

The "brain" is the LLM that picks songs and writes what the DJ says.

| Provider | `BRAIN_PROVIDER` | `BRAIN_BASE_URL` | Notes |
| --- | --- | --- | --- |
| Ollama | `ollama` | `http://ollama:11434` | Default. Local. |
| OpenAI-compatible | `openai` | e.g. `http://lmstudio:1234/v1` | LM Studio, llama.cpp, vLLM, OpenRouter, OpenAI |
| Anthropic | `anthropic` | leave blank | Needs `BRAIN_API_KEY`. `claude-haiku-5-5` is plenty and cheapest. Newer Claude models ignore the temperature setting. |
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

- English uses Chatterbox Turbo on a GPU, or Nano (110M) on a CPU, which still only takes a few seconds per DJ link. Every other language uses Chatterbox Multilingual (23 languages), which really wants a GPU.
- Chatterbox copies a voice from a short clip. By default djarr makes that clip with the Kokoro voice you'd otherwise get (so `am_michael` under Chatterbox sounds like a much more alive `am_michael`). Kokoro has no German, so German DJs start from Kokoro's English voice.
- **Voice library.** Under Admin → Voice there's a library of 54 voices (American, British, Spanish, French, Italian, Brazilian, Japanese, Hindi, Mandarin). Filter them, hit Play to hear one in Chatterbox, hit Use to put it on air.
- **Your own voices.** The most human sound comes from a real voice. In the library, upload a clip or hit Record and read something for 10 to 20 seconds, like you're on air. Any format the browser can play works; it gets turned into the right kind of WAV. Only use a voice you've got the right to use, like your own or a friend who said yes. (Clips live in `models/refs/` if you'd rather drop WAVs in by hand.)
- **Custom voices.** Under the library there's **Custom voices**. One button pulls 29 voices from [voicecreator.pro's voice library](https://voicecreator.pro/voices) (Oliver the science explainer, Walter the documentary narrator, Linda the math teacher and so on) into your clips, trimmed to 20 seconds, with their name, language, gender, age and style tags. Tick the box if you also want 22 community voices from the same page (Spanish, Russian, Japanese, Mandarin and more). I left out everything on that page that's a clone of a real person or a famous character. The audio isn't in this repo, it downloads from their servers into your own `models/refs/`, so it's for your station, not for redistributing.
- **Voices by style for talk shows.** Each talk show has **Voice styles**, like `educational, science, explainer` for Kitchen Table Science. With Chatterbox, callers get library voices with those tags first (matched to the caller's gender), and so does a second voice you've left on the default. The show templates come with styles already, and once the custom voices are in, the gallery casts them too, so Kitchen Table Science gets Oliver as the host and Eleanor as the physicist.
- **Delivery.** Calm, natural or lively. Lively puts more acting into it, calm is nice for late nights.
- **Still sounds a bit robotic?** Chatterbox copies the rhythm of the clip it's given as well as the voice, and the Kokoro-made clips are a bit flat. Two fixes: pick **Chatterbox's own voice** in the library (a real recording that ships with the model), or record/upload a real voice. Leave the speed at 1, too: stretching the audio is what makes it sound like a robot, so djarr skips small speed changes for Chatterbox.
- **Scripts written for it.** When Chatterbox is on air, the brain writes like people talk (contractions, short and long sentences), and in English it can drop in a `[laugh]`, `[chuckle]` or `[sigh]` where it fits. Turbo and Nano actually perform those. Chatterbox has no pause control of its own (it reads "..." and "—" as a comma), so the brain writes pauses in brackets and djarr cuts the line there and drops in real silence: `[short pause]` is about 0.4 s, `[pause]` 0.8 s, `[long pause]` 1.5 s. Works in every language. Other engines never see any of it.
- **Ums and uhs.** People hesitate, so the scripts do too. The brain gets fillers for the station's language ("um", "you know", "let me think" in English, "este", "a ver" in Spanish, "euh", "comment dire" in French, "hum", "deixa eu pensar" in Portuguese, "ähm", "naja" in German, "えっと", "そうですね" in Japanese) and puts a pause after them. Callers hesitate the most because they're nervous, the host barely does, and most lines don't get one at all so it doesn't turn into a tic. Small models forget the pause a lot, so the Chatterbox container also adds a short beat after a filler that doesn't have one (two per line at most).

![Voice library](assets/screenshots/voice-library.png)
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
