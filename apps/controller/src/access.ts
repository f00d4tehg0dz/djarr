import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyRequest } from "fastify";
import type { Settings } from "./settings.js";

/**
 * Listener access for private stations. The listener key is derived from
 * the station password, so changing the password signs everyone out.
 * Keys travel as a cookie (browsers) or a ?key= parameter (apps, VLC).
 */
export function listenerKey(password: string, secret: string): string {
  return createHmac("sha256", secret).update(`listener:${password}`).digest("base64url").slice(0, 32);
}

function safeEqual(a: string, b: string): boolean {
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

export function listenerAllowed(req: FastifyRequest, s: Settings["access"], secret: string, originalUri?: string): boolean {
  if (s.visibility !== "private") return true;
  if (!s.listenerPassword) return true; // private without a password would lock everyone out
  return safeEqual(keyFrom(req, originalUri), listenerKey(s.listenerPassword, secret));
}
