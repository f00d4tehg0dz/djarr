/**
 * Where the djarr server lives.
 *
 * Normally the web app is served by djarr's own edge, so the API and the
 * streams are on the same address as the page and every path stays relative.
 * When the web app is hosted somewhere else (Vercel, Netlify, any static
 * host), build it with VITE_DJARR_URL set to the server's public address,
 * e.g. https://radio.example.com, and every call goes there instead.
 */
export const BACKEND: string = ((import.meta.env.VITE_DJARR_URL as string | undefined) ?? "").trim().replace(/\/+$/, "");

/** True when the page and the server are on different addresses. */
export const remoteBackend = BACKEND !== "";

/** The listener key for private stations, if this browser has one. */
export function listenerKey(): string {
  try {
    return localStorage.getItem("djarr_key") ?? "";
  } catch {
    return "";
  }
}

/**
 * A server path (/api/..., /stream/...) as a URL the browser can use.
 * Relative when the server is this site, absolute when it's elsewhere.
 * With `key`, adds the listener key: a cookie can't follow the page to
 * another site, so images, live events and streams carry it in the URL.
 */
export function backendUrl(path: string, opts: { key?: boolean } = {}): string {
  const url = path.startsWith("/") ? `${BACKEND}${path}` : path;
  const key = opts.key && remoteBackend ? listenerKey() : "";
  if (!key) return url;
  return `${url}${url.includes("?") ? "&" : "?"}key=${encodeURIComponent(key)}`;
}
