# Sharing and HTTPS

Everything a listener needs (player, API, streams) goes through one port on the `edge` container. So sharing a station is one port forward or one tunnel.

Set `PUBLIC_URL` in `.env` to the address people will actually use, e.g. `https://radio.example.com`. Share links, the QR code and the m3u file all use it.

Want to send someone straight to one station? Hit **Share** at the top of the player (on a phone it opens the share sheet, on a computer it copies the link). The link looks like `https://radio.example.com/?station=talk` and opens the player tuned to that station. The address bar always matches the station you're on, so copying that works too. Station links use the slot (`station-1` … `station-6`, `talk`, `ai`), so they keep working if you rename a station.

![Sharing](assets/screenshots/admin-sharing.png)

## Who can listen

In **Admin → Sharing**:

| Setting | What it means |
| --- | --- |
| `public` | Anyone with the address |
| `unlisted` | Default. Anyone with the address, it just isn't advertised anywhere. |
| `private` | Listeners need the listener password once, or a share link that carries a key |
| `accounts` | Everyone gets their own username and password, which you make in the console |

Private really is private: nginx checks the key on the stream itself, so direct stream links need it too. Change the password and every old link stops working.

### Accounts

Pick **Accounts** and a list shows up right there on the Sharing page. Add a username and password for each person, then send them the player link. They sign in once and stay signed in (a year, per browser or phone). Hit **New password** or **Delete** and that person is signed out everywhere straight away. Nobody can sign themselves up, you hand out every account.

You don't need an account for yourself: sign in to the player as `admin` with your `ADMIN_PASSWORD`.

The player shows **Sign out** in the corner once you're in.

### Guests

On a private or accounts station you can tick **Let guests listen to the talk shows and AI music**. Then anyone who opens the player without signing in gets those two channels and nothing else. No main station, no library stations, no requests, no album art from your library. That's enforced on the server and on the stream itself, not just hidden in the player, so a guest can't grab `/stream/radio` by typing it in.

The idea is that guests only hear stuff djarr made itself. The talk shows normally play songs from your library in their music breaks and between shows, so while guests are on those breaks play songs from the AI music channel instead. If you haven't made any AI songs yet, the breaks just get skipped and the talk channel goes quiet between shows. Switch guests off and the library comes back.

The Sharing tab gives you a QR code plus links for the player, the raw stream (VLC, Sonos, car radios), an m3u playlist, and the mobile app.

## Option 1: Let's Encrypt

Point a DNS name at your server and forward ports 80 and 443.

```sh
# in .env
DJARR_DOMAIN=radio.example.com
ACME_EMAIL=you@example.com
PUBLIC_URL=https://radio.example.com
```

```sh
docker compose up -d
docker compose --profile tls run --rm certbot certonly --webroot -w /var/www/certbot \
  -d "$DJARR_DOMAIN" --email "$ACME_EMAIL" --agree-tos --no-eff-email
```

The edge notices the cert within a minute and switches to HTTPS, and plain HTTP starts redirecting. Keep `docker compose --profile tls up -d certbot` running and it renews on its own.

## Option 2: Cloudflare Tunnel

No open ports at all. In the Cloudflare dashboard create a tunnel with a public hostname pointing at `http://edge:80`, put the token in `CLOUDFLARE_TUNNEL_TOKEN`, then:

```sh
docker compose --profile tunnel up -d
```

## Option 3: your own reverse proxy

Nginx Proxy Manager, Traefik, Caddy, whatever you already use. Point it at the edge port. The one thing to watch: **turn off response buffering** for `/stream/` and `/api/events`, otherwise the audio stutters and live updates lag.

## Player on Vercel

If you'd rather host the web player on Vercel and keep the server on a VPS, that works too. See [vercel.md](vercel.md).

## What's never exposed

The controller and Icecast are never published directly. Icecast's admin pages and the internal playout callbacks are blocked at the edge.
