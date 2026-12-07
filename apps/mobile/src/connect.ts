import { ApiError, stationApi, type StationInfo } from "./api";
import type { StationRef } from "./link";

export type ConnectResult =
  | { status: "ok"; ref: StationRef; info: StationInfo }
  | { status: "needs-password"; ref: StationRef; info: StationInfo }
  | { status: "error"; message: string };

/**
 * Check that an address is a djarr station and whether we can listen.
 * For a private station, the key (if any) is tried; a missing or revoked
 * key means asking the listener for the password.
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

export async function unlock(ref: StationRef, password: string, fetchImpl: typeof fetch = fetch): Promise<StationRef | null> {
  try {
    const r = await stationApi(ref, fetchImpl).unlock(password);
    return r.ok && r.key ? { ...ref, key: r.key } : null;
  } catch {
    return null;
  }
}
