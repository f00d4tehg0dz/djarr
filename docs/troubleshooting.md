# Troubleshooting

First stop is always the logs:

```sh
docker compose logs -f controller playout
```

## Start with the system check

![System check](assets/screenshots/system-check.png)

The top of the console runs a quick check on every part of the station (brain and its model, voice, Chatterbox, playout, whether playout is reporting songs, library, talk, music engine, streams). Normally it's one line: "Everything's working", or how many things need a look and which ones. Hit **Details** to see every check with a hint on how to fix it, and a button that jumps to the right page. **Check again** after a change.

## The player shows nothing playing and no album art

Playout tells the controller about every song. If the player is blank, that report isn't landing. Run `docker logs <playout container> | grep -i controller`:

- "controller rejected the on-air report: INTERNAL_TOKEN differs" means controller and playout have different `INTERNAL_TOKEN`s. Make them the same.
- "could not reach controller" means `CONTROLLER_URL` on playout is wrong. It should be `http://controller:8080`.

## Talk channel only plays music

- Check the episode list under **Talk shows**. If the latest says failed, the reason is right there (usually the brain: wrong URL or the model isn't pulled).
- If an episode is ready, **Air now** cuts in within a few seconds. Older versions waited for the queued songs to finish first, so update if it seems to take forever.
- With "Enough to fill" a 90 minute show is mostly music. Pick "1 song per break" under the show for more talk.

## "unauthorized" pulling images

The container images on GitHub's registry are private. See [truenas.md](truenas.md#unauthorized-when-pulling-images) for how to make them public or log in. Building locally with `docker compose up -d --build` skips the registry entirely.

## Controller keeps restarting with "unable to open database file"

The data folder isn't writable by the app user. Current images fix ownership on start (set `PUID`/`PGID` to the user you want, default 1000), so pull the latest and make sure there's no `user:` line in your compose. See [truenas.md](truenas.md#permissions).

## The whole NAS freezes after a few days

That's RAM running out or a GPU driver hang. Make sure your YAML has the memory and log limits, then see [truenas.md](truenas.md#if-the-nas-freezes) for what to check after the reboot.

## Nothing plays

- Check the controller found music: **Admin → Music** shows the track count. Zero means `MUSIC_PATH` is wrong or the folder isn't readable by the container.
- Check playout is connected to Icecast: `docker compose logs playout | grep -i icecast`. A password error means `ICECAST_SOURCE_PASSWORD` doesn't match, usually because you changed it after first start. `docker compose up -d --force-recreate icecast playout` fixes that.

## The DJ never talks

- **Admin → Brain → Test the brain.** If it fails, the URL or model is wrong, or Ollama hasn't pulled the model yet.
- Check the voice engine isn't `none`.
- The first link after a fresh install waits on the voice model download. Give it a few minutes.
- Over your daily token budget? The DJ uses short templates until midnight UTC.

## The DJ sounds generic

That's the template fallback, meaning the brain didn't answer in time. Common causes: the model is too big for the machine, or another app is hogging the GPU. Try `qwen3:1.7b`, or run Ollama on a beefier machine and point `BRAIN_BASE_URL` at it.

## Talk episode fails with "Couldn't reach the brain"

The controller can't talk to your LLM. Check the URL under **Admin → Brain** and hit **Test the brain**. `BRAIN_BASE_URL` in the compose file only seeds the very first start, so if you changed it later, change it in the console too. From the NAS you can check it the same way the controller does:

```
docker exec <controller-container> node -e "fetch('http://<ollama-host>:<port>/api/tags').then(r=>r.text()).then(console.log).catch(e=>console.log(e.cause))"
```

## Stream gives 502 but the page loads

Usually Icecast refusing the request. If you're on an old build, it's big cookies from other apps on the same host (Icecast drops requests with more than about 4 KB of headers); pull the latest edge image. Otherwise check the Icecast logs.

## Talk episodes stay at "writing" for ages

Normal on CPU. A full episode can take 15 to 40 minutes. If it fails, the error is shown on the episode in **Admin → Talk shows**. Make sure the brain test passes first.

## "nvidia-container-cli: initialization error" on start

The NVIDIA `acestep` block is switched on but there's no NVIDIA GPU. Comment it back out, or use the Intel block if you've got an Arc card.

## AI music channel is silent

It stays quiet until at least one song is rendered. In **Admin → AI music**:

- **Test the engine** should say Online. If not, ACE-Step isn't running or `AI_MUSIC_URL` is wrong. `docker compose --profile aimusic logs acestep` shows why. First start downloads several GB of models.
- Rendering only happens inside the render window (01:00 to 06:00 by default). Hit **Render now** to start straight away.
- `TorchCodec is required for save_with_torchcodec` in the acestep log: the song rendered fine but couldn't be saved as MP3. Set **Audio format** to FLAC (the default now) and hit **Retry failed**.
- Out of GPU memory? See the GPU table in [channels.md](channels.md#running-the-music-model).

## Stream cuts out or stutters behind a proxy

Your reverse proxy is buffering. Turn off response buffering for `/stream/` and `/api/events`. See [sharing.md](sharing.md#option-3-your-own-reverse-proxy).

## Let's Encrypt fails

- DNS for `DJARR_DOMAIN` has to point at this machine and port 80 has to be reachable from the internet.
- Run the certbot command again and read its output, it's usually clear about what's wrong.

## Private station link doesn't work

Changing the listener password invalidates every old link and QR code. Grab fresh ones from **Admin → Sharing**.

## Messed something up

**Admin → Backup** has the last 7 daily backups. Restore one and the controller restarts with it.
