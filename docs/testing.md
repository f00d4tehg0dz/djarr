# Testing

I try to keep this test first. New behaviour gets a failing test, then the code, then a refactor once it's green. Bugs get a test that reproduces them before the fix.

There are four layers.

| Layer | Where | Runs with | What it covers |
| --- | --- | --- | --- |
| Unit and integration | `apps/controller/test` | Vitest | The controller, with fake playout, voice, brain and music engine |
| Component | `apps/web/test`, `apps/mobile/src/*.test.ts` | Vitest, jsdom, Testing Library | Player and admin UI, mobile link parsing and storage |
| Voice | `services/voice/tests` | pytest | The TTS sidecar API |
| End to end | `e2e/` | Playwright | The real Docker stack in a real browser |

Plus a manual check of the prompts against a real model.

## Running them

```sh
pnpm install
pnpm test          # controller, web and mobile
pnpm typecheck

cd services/voice && pip install -r requirements-dev.txt && python -m pytest

# check the Liquidsoap script
docker run --rm -v "$PWD/services/playout:/s" savonet/liquidsoap:v2.4.0 liquidsoap --check /s/radio.liq
```

Run one file or one test while you work:

```sh
pnpm --filter @djarr/controller exec vitest run test/talk.test.ts
pnpm --filter @djarr/controller exec vitest -t "30 day rotation"
```

## Controller tests

The controller takes a `fetch` function, so every outside service (playout, voice, brain, ACE-Step, media servers, weather, RSS) is faked in the test instead of mocked at the module level. `test/station.test.ts` is a good one to read first: it builds the whole app on a temp data dir, fakes everything around it, then schedules a block, reports it on air and takes a request.

Time is injectable too, so things like the 30 day playlist rotation or the nightly render window are tested by moving a fake clock instead of waiting.

What to test when you add something:

- The happy path through the public API or the unit's public method
- What happens when the brain returns garbage, nothing, or times out
- What happens when a service is down
- Anything that touches on-air text in every language pack (there's a test that every pack has every phrase with matching placeholders)

## Web tests

`apps/web/test/fake.ts` has the helpers:

- `settings()` builds settings from the controller's real schema, so the fixtures can't drift from the server
- `backend(routes)` is a fake `fetch` that records calls
- `FakeEventSource` lets a test push live events
- `browserStubs()` stubs audio and Media Session

Tests drive the UI like a user (find by role and label, click, type) and assert on what's on screen and what was sent to the API.

## End to end

The e2e suite boots the real compose stack (controller, playout, Icecast, voice, edge) with a fake brain and fake ACE-Step that answer instantly, then drives it in Chromium:

1. Runs the setup wizard
2. Checks the music stream plays and the DJ talks between songs
3. Sends a request and waits for it to be queued
4. Turns on talk and AI music and checks both streams are real MP3

```sh
cd e2e
pnpm stack:up          # builds images and starts the stack on :8088
pnpm e2e
pnpm stack:down
```

`E2E_BUILD=1 pnpm stack:up` forces a rebuild. CI runs this on every push and uploads the Playwright report when it fails.

## Prompt check

Unit tests use fake brains, so they don't tell you if the prompts actually work on a small model. For that there's a grader that runs every prompt against a real model and checks the output (right language, right length, valid JSON, no banned words, lyrics have verse and chorus tags, and so on).

```sh
pnpm --filter @djarr/controller prompt-check
pnpm --filter @djarr/controller prompt-check --only dj,talk --lang en,es --runs 3 --show
```

It defaults to Ollama on `localhost:11434` with `qwen3:4b`, English, Spanish and Japanese, two runs each. Point it at another model with `BRAIN_PROVIDER`, `BRAIN_MODEL`, `BRAIN_BASE_URL` and `BRAIN_API_KEY`. Run it after you touch any prompt. On CPU the talk and song checks take a few minutes each.

## CI

GitHub Actions runs typecheck and tests for the controller, web and mobile, the voice tests, the Liquidsoap check, and the e2e suite. Images are only built and pushed after all of those pass.
