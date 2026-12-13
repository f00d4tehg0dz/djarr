# TrueNAS SCALE

There's a ready-made compose file at [`deploy/truenas/docker-compose.yaml`](../deploy/truenas/docker-compose.yaml) for **Apps → Discover Apps → Custom App → Install via YAML**.

1. Make datasets for the app, e.g. `/mnt/tank/apps/djarr/data` and `/mnt/tank/apps/djarr/models`. Note the path of your music dataset too.
2. Paste the YAML. Replace every value that starts with `CHANGE`, and fix up the `/mnt/tank` paths.
3. Install, then open `http://<truenas-ip>:8480/admin`.

It uses the published images (amd64 and arm64), so nothing gets built on the NAS.

## Permissions

The controller and voice containers start as root just long enough to give their folders (`data` and `models`) to the user in `PUID`/`PGID`, then drop to that user. The YAML uses 568, TrueNAS's built-in `apps` user, so the datasets stay manageable from the TrueNAS UI. Don't add a `user:` line, it stops the containers from fixing ownership.

If the controller log says `unable to open database file`, you're running an older image or a `user:` line. Pull the latest images, or fix it by hand:

```sh
chown -R 568:568 /mnt/tank/apps/djarr/data /mnt/tank/apps/djarr/models
```

## "unauthorized" when pulling images

If the install fails with something like `Head "https://ghcr.io/v2/.../djarr-edge/manifests/latest": unauthorized`, the images on GitHub's registry are private. GitHub makes new container packages private by default. Two ways to fix it:

- **Make them public** (if you're the one publishing them). On GitHub go to your profile, **Packages**, open each `djarr-*` package, then **Package settings → Change visibility → Public**. You only do this once per package.
- **Log in from the NAS.** Create a GitHub token with the `read:packages` scope, then in TrueNAS go to **Apps → Configuration → Manage Container Image Registries** and add `ghcr.io` with your GitHub username and that token. Or from a shell: `echo <token> | docker login ghcr.io -u <username> --password-stdin`.

Building your own images? Point the `image:` lines at your registry, or build them on another machine with `docker compose build` and push them wherever your NAS can pull from.

## LLM on the NAS

No GPU? Use `qwen3:1.7b` or `qwen3:4b` with Ollama. Either add Ollama as its own TrueNAS app and point the brain at it, or point it at Ollama running on another machine on your network.

## Sharing it

Add the Cloudflare Tunnel service from the main `docker-compose.yml`, or point your existing reverse proxy at port 8480. See [sharing.md](sharing.md).

## AI music on TrueNAS

ACE-Step needs a GPU (NVIDIA, or Intel Arc with the `djarr-acestep-xpu` image). If your NAS has one passed through to apps you can run it there, otherwise run it on a desktop with a GPU and set **AI music → Engine URL** to that machine. It only renders at night by default anyway.

## Chatterbox on TrueNAS

The YAML has a commented out `chatterbox` service, one for CPU and one for Intel Arc. Uncomment one, update the app, then pick **Chatterbox** under Admin → Voice. English runs fine on the CPU one. If you're running other languages, use the GPU. It shares the `models` dataset with the voice container, so there's nothing new to make.

If you've got an Arc card, use the Intel block (image `djarr-chatterbox-xpu`). The `devices: - /dev/dri:/dev/dri` line is the whole GPU passthrough for Intel; TrueNAS's GPU setting under Apps is for NVIDIA drivers, so you don't need it. The CPU image never touches the GPU even if one's there. The system check in the console tells you which one you're on ("Chatterbox is up on the Intel Arc GPU" vs "running on the CPU"). Kokoro and Piper always run on the CPU, and the brain runs wherever your Ollama app runs.

## Memory and log limits

Every service in the YAML has a `mem_limit` and a `logging:` cap. Without them, Docker lets a container eat RAM until the whole NAS runs out (TrueNAS has no swap by default, so it just locks up instead of slowing down), and it keeps every log line forever on the apps dataset. With them, a container that misbehaves gets killed and restarted on its own and the rest of the box carries on.

The numbers are on the roomy side. Run `docker stats --no-stream` after a day or two and tighten or loosen them to taste. If you already installed from an older copy of the YAML, add the `x-logging` block and the `init`, `mem_limit`, `pids_limit` and `logging` lines to your own YAML. Editing the app in the TrueNAS UI recreates the containers, which is what makes the new limits stick (a plain restart doesn't).

The Arc ACE-Step image also deletes its own copies of finished songs after 6 hours now. It used to keep every song it ever made inside the container, a few GB a month. `ACESTEP_KEEP_HOURS` changes that (0 turns it off).

## If the NAS freezes

A hard freeze that needs the power button is nearly always the box running out of RAM or a GPU driver hang, not one container crashing. These tell you which.

After the reboot, look at what the kernel said right before it went down:

```sh
# Memory: OOM kills, tasks stuck for minutes
grep -iE "out of memory|oom-kill|killed process|blocked for more than" /var/log/messages | tail -30
# Intel Arc: GPU hangs, resets, GuC errors
grep -iE "xe |xe:|i915|guc|gt reset|job timed out|wedged" /var/log/messages | tail -30
# Same thing from the journal, if it kept the last boot
journalctl -k -b -1 --no-pager | grep -iE "oom|killed process|xe|i915|guc|hung|blocked" | tail -50
```

If it's slow but still answers over SSH, grab this before rebooting:

```sh
free -h                                  # is RAM actually gone?
cat /proc/pressure/memory                # "full avg60" above ~10 means it's thrashing
arc_summary | grep -A3 "ARC size"        # how much ZFS is holding for cache
docker stats --no-stream                 # which container is the big one
docker ps -a --format '{{.Names}}' | grep djarr | xargs -n1 docker inspect -f '{{.Name}} restarts={{.RestartCount}} oom={{.State.OOMKilled}}'
dmesg -T | tail -50
```

Disk filling up:

```sh
df -h | grep -iE "ix-apps|Pool1"
zfs list -o name,used,avail | grep -iE "ix-apps|djarr"
du -h $(docker inspect --format '{{.LogPath}}' $(docker ps -q)) 2>/dev/null | sort -h | tail
docker system df -v | head -40
```

And one container at a time (names look like `ix-djarr-controller-1`, `docker ps` lists them):

```sh
docker logs --tail 200 ix-djarr-controller-1
docker logs --tail 200 ix-djarr-playout-1
docker logs --tail 200 ix-djarr-acestep-1
```

To catch the moment it happens, add a cron job under **System → Advanced → Cron Jobs** (every 5 minutes, as root). The log stays on the pool, so it survives the reboot, and it trims itself:

```sh
f=/mnt/tank/apps/djarr/health.log; { date; free -m | sed -n 2p; cat /proc/pressure/memory; docker stats --no-stream --format '{{.Name}} {{.MemUsage}} {{.CPUPerc}}'; } >> $f 2>&1; tail -n 20000 $f > $f.tmp && mv $f.tmp $f
```

The last entries before a freeze show which container was climbing. If memory looks fine right up to the end and `/var/log/messages` has GPU lines (or nothing at all), it's the Arc. Turn off ACE-Step and run Chatterbox on the CPU image for a week. If the freezes stop, it's the GPU driver, and a newer TrueNAS release (newer kernel) is the real fix. Don't leave `intel_gpu_top` running while you test, it's been known to hang Arc cards on TrueNAS by itself.
