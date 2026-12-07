# Contributing

Thanks for wanting to help out.

## Setup

```sh
pnpm install
pnpm test
pnpm typecheck
```

You'll need Node 22.13+ and pnpm 10. For the full stack you need Docker. [docs/testing.md](docs/testing.md) has everything about running the tests, including the end-to-end suite.

To work on the web app against a running station:

```sh
pnpm --filter @djarr/web dev    # :5173, proxies to DJARR_URL (default http://localhost)
```

## Ground rules

- **Tests first.** New behaviour comes with tests. Bug fixes come with a test that fails without the fix.
- **Music never stops.** Anything that talks to an AI service needs a fallback that keeps the station on air.
- **Every language.** On-air text goes in the language packs in `apps/controller/src/locales`, never hard coded. If you add a phrase, add it to every pack.
- **Touch a prompt, run the prompt check.** `pnpm --filter @djarr/controller prompt-check --only <suite>` against a real small model.
- **Keep it small.** One thing per PR is way easier to review.

## Adding a language

Copy `apps/controller/src/locales/en.json`, translate the phrases (keep the `{placeholders}`), set default voices and news feeds, and run `pnpm test`. The tests check that every pack has every phrase.

## Reporting bugs

Open an issue with what you expected, what happened, and the relevant bit of `docker compose logs controller playout`. Your djarr version and the model you use help a lot too.
