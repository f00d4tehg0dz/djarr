/** A station the app knows how to reach. */
export interface StationRef {
  /** Base URL, e.g. https://radio.example.com (no trailing slash). */
  url: string;
  /** Listener key for private stations. */
  key: string | null;
}

function normaliseBase(raw: string): string | null {
  let s = raw.trim();
  if (!s) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) && !/^https?:\/\//i.test(s)) return null; // ftp://, file://, ...
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  try {
    const u = new URL(s);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    // A pasted player or stream link: keep only the station's origin and base path.
    let path = u.pathname.replace(/\/(stream\/[^/]+|listen\.m3u|admin)\/?$/, "").replace(/\/+$/, "");
    if (path === "/") path = "";
    return `${u.protocol}//${u.host}${path}`;
  } catch {
    return null;
  }
}

/**
 * Understand whatever the listener gives us: a djarr://add link (from the
 * console's QR code), a player URL with ?key=, a stream URL, or a bare host.
 */
export function parseStationLink(input: string): StationRef | null {
  const s = input.trim();
  if (/^djarr:/i.test(s)) {
    const q = s.includes("?") ? s.slice(s.indexOf("?") + 1) : "";
    const params = new URLSearchParams(q);
    const url = params.get("url");
    const base = url ? normaliseBase(url) : null;
    return base ? { url: base, key: params.get("key") || null } : null;
  }
  const base = normaliseBase(s);
  if (!base) return null;
  let key: string | null = null;
  try {
    key = new URL(/^https?:\/\//i.test(s) ? s : `http://${s}`).searchParams.get("key");
  } catch {
    key = null;
  }
  return { url: base, key: key || null };
}

/**
 * Where to fetch the stream. The station reports its public stream URL;
 * if it lives on the same host as the station's public address, swap in
 * the address this listener used (a LAN IP, say) so it stays reachable.
 */
export function streamUrlFor(ref: StationRef, reported: { streamUrl: string; shareUrl: string }): string {
  let url = reported.streamUrl;
  try {
    const stream = new URL(reported.streamUrl);
    const share = new URL(reported.shareUrl);
    if (stream.origin === share.origin) {
      const base = new URL(ref.url);
      url = `${base.origin}${stream.pathname}`;
    }
  } catch {
    // keep what the station reported
  }
  if (!ref.key) return url;
  return `${url}${url.includes("?") ? "&" : "?"}key=${encodeURIComponent(ref.key)}`;
}
