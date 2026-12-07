import type { FetchLike } from "./types.js";

export async function postJson<T>(
  fetchImpl: FetchLike,
  url: string,
  body: unknown,
  headers: Record<string, string>,
  signal?: AbortSignal,
): Promise<T> {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: signal ?? AbortSignal.timeout(90_000),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${url} answered ${res.status}: ${text.slice(0, 300)}`);
  }
  return JSON.parse(text) as T;
}

export function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

/**
 * How long to wait for a reply. A short DJ link should fail fast (the DJ
 * falls back to a template), but a long talk-show script or song lyrics from
 * a small model on a CPU can take minutes: allow about 5 tokens a second.
 */
export function replyTimeout(maxTokens = 400): number {
  return Math.max(90_000, maxTokens * 200);
}
