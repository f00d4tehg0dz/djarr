import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { Db } from "./db.js";

/**
 * Listener accounts, made by the operator in the console. Passwords are
 * scrypt hashes. A sign-in hands back a small signed token (it has to fit in
 * a cookie or a ?key= next to the stream, and Icecast drops big headers).
 * The token is tied to the password hash, so a new password or a deleted
 * account signs that person out everywhere.
 */
export interface User {
  id: number;
  username: string;
  createdAt: string;
  lastSeenAt: string | null;
}

interface Row {
  id: number;
  username: string;
  password_hash: string;
  created_at: string;
  last_seen_at: string | null;
}

const toUser = (r: Row): User => ({ id: r.id, username: r.username, createdAt: r.created_at, lastSeenAt: r.last_seen_at });

/** Sessions last a year; listening on a phone shouldn't mean signing in every week. */
const SESSION_DAYS = 365;

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("base64url")}$${scryptSync(password, salt, 32).toString("base64url")}`;
}

export function checkPassword(password: string, stored: string): boolean {
  const [scheme, salt, hash] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const want = Buffer.from(hash, "base64url");
  const got = scryptSync(password, Buffer.from(salt, "base64url"), want.length);
  return timingSafeEqual(got, want);
}

export function cleanUsername(name: string): string {
  return name.trim().toLowerCase();
}

export class UserRepo {
  constructor(private db: Db, private secret: string) {}

  list(): User[] {
    return (this.db.prepare("SELECT * FROM users ORDER BY username").all() as unknown as Row[]).map(toUser);
  }

  count(): number {
    return Number((this.db.prepare("SELECT count(*) AS n FROM users").get() as { n: number }).n);
  }

  private row(id: number): Row | undefined {
    return this.db.prepare("SELECT * FROM users WHERE id = ?").get(id) as unknown as Row | undefined;
  }

  get(id: number): User | undefined {
    const r = this.row(id);
    return r ? toUser(r) : undefined;
  }

  create(username: string, password: string): User {
    const name = cleanUsername(username);
    const r = this.db
      .prepare("INSERT INTO users (username, password_hash) VALUES (?, ?) RETURNING *")
      .get(name, hashPassword(password)) as unknown as Row;
    return toUser(r);
  }

  setPassword(id: number, password: string): boolean {
    return Number(this.db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(password), id).changes) > 0;
  }

  delete(id: number): boolean {
    return Number(this.db.prepare("DELETE FROM users WHERE id = ?").run(id).changes) > 0;
  }

  /** The account for these details, or null. */
  verify(username: string, password: string): User | null {
    const r = this.db.prepare("SELECT * FROM users WHERE username = ?").get(cleanUsername(username)) as unknown as Row | undefined;
    // Hash anyway when there's no such account, so a wrong name takes as long as a wrong password.
    if (!r) {
      checkPassword(password, "scrypt$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
      return null;
    }
    return checkPassword(password, r.password_hash) ? toUser(r) : null;
  }

  /** A sign-in token for this account: u<id>.<expiry>.<signature>, about 40 characters. */
  token(id: number, now = Date.now()): string {
    const r = this.row(id);
    if (!r) throw new Error("no such account");
    const exp = Math.floor(now / 1000 + SESSION_DAYS * 86400).toString(36);
    return `u${id}.${exp}.${this.sign(`u${id}.${exp}`, r.password_hash)}`;
  }

  /** The account a token belongs to, if it's still good. */
  fromToken(token: string, now = Date.now()): User | null {
    const m = /^u(\d+)\.([0-9a-z]+)\.([\w-]{22})$/.exec(token);
    if (!m) return null;
    const [, id, exp, sig] = m;
    if (parseInt(exp!, 36) * 1000 < now) return null;
    const r = this.row(Number(id));
    if (!r || !same(sig!, this.sign(`u${id}.${exp}`, r.password_hash))) return null;
    this.seen(r);
    return toUser(r);
  }

  private sign(payload: string, passwordHash: string): string {
    return createHmac("sha256", this.secret).update(`session:${payload}:${passwordHash}`).digest("base64url").slice(0, 22);
  }

  /** Remember roughly when someone last listened (at most once an hour, so it isn't a write per request). */
  private seen(r: Row): void {
    const last = r.last_seen_at ? Date.parse(`${r.last_seen_at.replace(" ", "T")}Z`) : 0;
    if (Date.now() - last > 3600_000) this.db.prepare("UPDATE users SET last_seen_at = datetime('now') WHERE id = ?").run(r.id);
  }
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
