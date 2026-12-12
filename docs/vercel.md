# Web player on Vercel

By default the edge container serves everything from one address: the player, the admin console, the API and the streams. That's still the easiest way to run djarr and nothing below changes it.

But if you want the web player on Vercel and the Docker side on a VPS, you can split it:

- **Vercel** hosts the player and admin console (just static files).
- **The VPS** runs the usual stack: controller, voice, playout, Icecast and the edge.

The player calls the API on the VPS directly and plays the streams straight from it. I didn't route the audio through Vercel on purpose, Vercel isn't built to hold a radio stream open for hours, and there's no point paying for that bandwidth twice.

## 1. The VPS

Set it up like any other install ([getting-started.md](getting-started.md)), with one rule: **it needs HTTPS.** Vercel serves the player over HTTPS and browsers won't play an `http://` stream or call an `http://` API from an HTTPS page. Let's Encrypt or Cloudflare Tunnel both work, see [sharing.md](sharing.md).

Then in `.env` on the VPS:

```sh
# The VPS's own public address (API, streams, m3u, mobile app links)
PUBLIC_URL=https://radio.example.com
# Where the player lives on Vercel
PLAYER_URL=https://djarr.vercel.app
```

`PLAYER_URL` does two things: share links and the QR code in **Admin → Sharing** point at the Vercel site, and the server lets that site call the API from the browser (CORS). Every other site still gets nothing.

If you want Vercel preview deployments to work too, add them:

```sh
CORS_ORIGINS=https://djarr-*.vercel.app
```

Comma separate more than one. A `*` matches any run of characters in the host.

Restart the controller after changing these: `docker compose up -d controller`.

## 2. Vercel

1. Import the repo in Vercel. Leave **Root Directory** as the repo root, `vercel.json` there already sets the install, build and output folder for the monorepo.
2. Add one environment variable: `VITE_DJARR_URL=https://radio.example.com` (your VPS's `PUBLIC_URL`, no trailing slash).
3. Deploy.

The build fails on purpose if `VITE_DJARR_URL` is missing, otherwise you'd get a player that looks for the API on Vercel and quietly shows nothing.

It's baked in at build time, so if you move the server, change the variable and redeploy.

## What carries over

- **Private and accounts stations** still work, guests too. Cookies don't follow you across sites, so the listener key (or sign-in token) goes along as a header on API calls and as `?key=` on streams, cover art and live updates instead. The edge still checks it on the stream itself.
- **The admin console** works the same, at `https://djarr.vercel.app/admin`. It sends the admin password as a bearer header, never a cookie.
- **Installing the player as an app** (PWA) works from the Vercel address.
- **The mobile app** talks to the server, not the player. Point it at the VPS address (the app link in **Admin → Sharing** already does).
- The VPS keeps serving its own copy of the player too, so `https://radio.example.com` still works if you want a fallback.

## If something's off

- **"Can't reach the djarr server at ..."** in the player or console: the VPS is down, `VITE_DJARR_URL` is wrong, or `PLAYER_URL` / `CORS_ORIGINS` on the VPS doesn't match the exact address you opened (including `https://` and any `www.`).
- **Everything loads but no audio**: the stream is probably `http://`. Check `PUBLIC_URL` on the VPS is `https://` and the edge actually has a certificate.
- **Share links point at the VPS instead of Vercel**: `PLAYER_URL` isn't set on the controller, or it wasn't restarted.
