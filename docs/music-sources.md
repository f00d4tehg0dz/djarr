# Music sources

Mix and match any of these. Turn them on in **Admin → Music**, or seed them from `.env` on first start.

| Source | Settings | How it plays |
| --- | --- | --- |
| Folder | `MUSIC_PATH` | Files are read straight from disk (mounted read-only at `/music`) |
| Navidrome, or any Subsonic server | `NAVIDROME_URL`, `NAVIDROME_USER`, `NAVIDROME_PASSWORD` | Streamed from `/rest/stream` |
| Jellyfin | `JELLYFIN_URL`, `JELLYFIN_API_KEY` | Streams the original file |
| Plex | `PLEX_URL`, `PLEX_TOKEN` | Streams the track's media part |

Each one has a **Test** button.

## Tips

- **Tags matter.** The DJ talks about artist, title, album and year, and the brain picks songs by genre and mood. Files with no tags get their name parsed as `Artist - Title`.
- **Rescans are safe.** If a media server is down during a rescan, djarr keeps what it already had. Rebooting your NAS won't empty the station.
- **Same network.** The controller needs to reach your media server. If it's another container, put them on the same Docker network and use the container name, e.g. `http://navidrome:4533`.
- **Plex token.** Grab it from any media item: **Get Info → View XML**, it's the `X-Plex-Token` in the URL.
- **Jellyfin API key.** Dashboard → API Keys.

Rescan any time from the console or with `POST /api/admin/library/scan`.
