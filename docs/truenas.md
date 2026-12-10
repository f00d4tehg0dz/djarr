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
