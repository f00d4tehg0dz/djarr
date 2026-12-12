import { ApiError, stationApi, type StationInfo } from "./api";
import type { StationRef } from "./link";

export type ConnectResult =
  | { status: "ok"; ref: StationRef; info: StationInfo }
  /** A locked station: ask for the password or an account (info.signIn), or let them in as a guest (info.guests). */
  | { status: "needs-password"; ref: StationRef; info: StationInfo }
  | { status: "error"; message: string };

/**
 * Check that an address is a djarr station and whether we can listen.
 * For a locked station, the saved key (if any) is tried; a missing or
 * revoked key means asking the listener to sign in.
 */
export async function connect(ref: StationRef, fetchImpl: typeof fetch = fetch): Promise<ConnectResult> {
  const api = stationApi(ref, fetchImpl);
  let info: StationInfo;
  try {
    info = await api.station();
  } catch (err) {
    const message = err instanceof ApiError ? err.message : "Couldn't reach that address. Check it and your connection.";
    return { status: "error", message };
  }
  // Newer stations say what our key gets us.
  if (info.you) return info.you === "full" ? { status: "ok", ref, info } : { status: "needs-password", ref: { ...ref, key: null }, info };
  if (!info.requiresPassword) return { status: "ok", ref, info };
  if (!ref.key) return { status: "needs-password", ref, info };
  try {
    await api.nowPlaying();
    return { status: "ok", ref, info };
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return { status: "needs-password", ref: { ...ref, key: null }, info };
    return { status: "error", message: (err as Error).message };
  }
}

/** The station password, or an account when a username is given. */
export async function unlock(ref: StationRef, password: string, fetchImpl: typeof fetch = fetch, username?: string): Promise<StationRef | null> {
  try {
    const api = stationApi(ref, fetchImpl);
    const r = username !== undefined ? await api.signIn(username, password) : await api.unlock(password);
    return r.ok && r.key ? { ...ref, key: r.key } : null;
  } catch {
    return null;
  }
}

/** Channels a listener can tune to: guests only get the talk and AI channels. */
export function channelsFor(info: StationInfo | null, guest: boolean): ("radio" | "talk" | "ai")[] {
  const extra = [...(info?.talk?.enabled ? (["talk"] as const) : []), ...(info?.ai?.enabled ? (["ai"] as const) : [])];
  return guest ? extra : ["radio", ...extra];
}
