import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyRequest } from "fastify";
import type { Settings } from "./settings.js";
import type { User, UserRepo } from "./users.js";

/**
 * Who gets to listen to what.
 *
 *   full   everything: the main station, library stations, requests
 *   guest  only what djarr makes itself: the talk shows and AI music
 *   none   nothing but the sign-in page
 *
 * Open stations give everyone "full". Private stations want the listener
 * key (made from the station password); accounts stations want a sign-in
 * token. Either way, guest listening (if switched on) covers everyone else.
 *
 * Keys and tokens travel as a cookie (same site), an x-djarr-key header
 * (the apps, a player hosted on another site) or ?key= (streams, images,
 * live events, VLC).
 */
export type Tier = "full" | "guest" | "none";

export function listenerKey(password: string, secret: string): string {
  return createHmac("sha256", secret).update(`listener:${password}`).digest("base64url").slice(0, 32);
}

/** The operator signing in to the player with the admin password gets a token too: a.<expiry>.<signature>. */
export function adminToken(secret: string, now = Date.now()): string {
  const exp = Math.floor(now / 1000 + 365 * 86400).toString(36);
  return `a.${exp}.${createHmac("sha256", secret).update(`admin-session:${exp}`).digest("base64url").slice(0, 22)}`;
}

function adminTokenOk(token: string, secret: string, now = Date.now()): boolean {
  const m = /^a\.([0-9a-z]+)\.[\w-]{22}$/.exec(token);
  if (!m || parseInt(m[1]!, 36) * 1000 < now) return false;
  const want = createHmac("sha256", secret).update(`admin-session:${m[1]}`).digest("base64url").slice(0, 22);
  return safeEqual(token, `a.${m[1]}.${want}`);
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function passwordMatches(given: string, s: Settings["access"]): boolean {
  return s.listenerPassword !== "" && safeEqual(given, s.listenerPassword);
}

export function keyFrom(req: FastifyRequest, originalUri?: string): string {
  const cookie = (req.headers.cookie ?? "")
    .split(";")
    .map((c) => c.trim().split("="))
    .find(([k]) => k === "djarr_key")?.[1];
  if (cookie) return decodeURIComponent(cookie);
  const uri = originalUri ?? req.url;
  const q = uri.includes("?") ? new URLSearchParams(uri.slice(uri.indexOf("?") + 1)) : null;
  return q?.get("key") ?? (req.headers["x-djarr-key"] as string | undefined) ?? "";
}

/** True when the station asks listeners for a password or an account. */
export function locked(s: Settings["access"]): boolean {
  return (s.visibility === "private" && s.listenerPassword !== "") || s.visibility === "accounts";
}

export interface Gate {
  access: Settings["access"];
  secret: string;
  users: UserRepo;
}

/** What a key or token unlocks. */
export function tierFor(key: string, g: Gate): { tier: Tier; user: User | null } {
  const s = g.access;
  if (!locked(s)) return { tier: "full", user: null };
  if (key) {
    if (s.visibility === "private" && safeEqual(key, listenerKey(s.listenerPassword, g.secret))) return { tier: "full", user: null };
    if (s.visibility === "accounts") {
      const user = g.users.fromToken(key);
      if (user) return { tier: "full", user };
    }
    // The operator's own sign-in works on either kind of locked station.
    if (adminTokenOk(key, g.secret)) return { tier: "full", user: null };
  }
  return { tier: s.guests ? "guest" : "none", user: null };
}

export function tierOf(req: FastifyRequest, g: Gate, originalUri?: string): Tier {
  return tierFor(keyFrom(req, originalUri), g).tier;
}

/**
 * API paths a guest may use: the talk and AI music channels and their covers.
 * Live events are allowed too; the stream itself leaves out everything else.
 */
export function guestPath(path: string): boolean {
  return path.startsWith("/api/talk/") || path.startsWith("/api/ai/") || path === "/api/events";
}

/** Icecast mounts a guest may play: /stream/<talk mount> and /stream/<ai mount>. */
export function guestStream(uri: string, mounts: string[]): boolean {
  let path: string;
  try {
    path = decodeURIComponent(uri.split("?")[0]!);
  } catch {
    return false;
  }
  const m = /^\/stream\/([^/]+)$/.exec(path);
  return !!m && mounts.includes(m[1]!);
}
