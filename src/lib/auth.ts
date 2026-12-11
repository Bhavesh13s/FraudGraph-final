// Authentication: scrypt password hashing, HS256 JWT (12h), server-side revocation, role checks, login rate limit.
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { jwtVerify, SignJWT } from "jose";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { revokedTokens, settings, users } from "@/db/schema";

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export const SESSION_COOKIE = "fg_session";
const TOKEN_TTL_S = 12 * 3600;
const MIN_PASSWORD = 12;

// ---- password hashing (memory-hard scrypt; argon2 needs a native build, see DECISIONS.md) ----
export function hashPassword(pw: string): string {
  if (pw.length < MIN_PASSWORD) throw new HttpError(400, "weak_password", `Password must be at least ${MIN_PASSWORD} characters`);
  const salt = randomBytes(16);
  const dk = scryptSync(pw, salt, 32, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$16384$${salt.toString("hex")}$${dk.toString("hex")}`;
}
export function verifyPassword(pw: string, stored: string): boolean {
  const [alg, n, salt, hash] = stored.split("$");
  if (alg !== "scrypt") return false;
  const dk = scryptSync(pw, Buffer.from(salt, "hex"), 32, { N: Number(n), r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const want = Buffer.from(hash, "hex");
  return dk.length === want.length && timingSafeEqual(dk, want);
}

// ---- secret ----
let secretCache: Uint8Array | null = null;
async function secret(): Promise<Uint8Array> {
  if (secretCache) return secretCache;
  let s = process.env.FG_JWT_SECRET;
  if (!s) {
    const row = await db.select().from(settings).where(eq(settings.key, "jwt_secret"));
    if (row[0]) s = row[0].value as string;
    else {
      s = randomBytes(48).toString("hex");
      await db.insert(settings).values({ key: "jwt_secret", value: s }).onConflictDoNothing();
      const again = await db.select().from(settings).where(eq(settings.key, "jwt_secret"));
      s = again[0].value as string;
    }
  }
  secretCache = new TextEncoder().encode(s);
  return secretCache;
}

export interface Session {
  sub: number;
  username: string;
  role: "analyst" | "admin";
  jti: string;
  exp: number;
}

export async function signToken(u: { id: number; username: string; role: string }): Promise<string> {
  return new SignJWT({ username: u.username, role: u.role })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(u.id))
    .setJti(randomUUID())
    .setIssuedAt()
    .setExpirationTime(`${TOKEN_TTL_S}s`)
    .sign(await secret());
}

const revokedCache = new Set<string>();
const epochCache = new Map<number, number>();
async function sessionEpoch(uid: number): Promise<number> {
  const hit = epochCache.get(uid);
  if (hit !== undefined) return hit;
  const r = await db.select().from(settings).where(eq(settings.key, `revoked_before:${uid}`));
  const v = r[0] ? Number(r[0].value) : 0;
  epochCache.set(uid, v);
  return v;
}
/** Admin-initiated session termination: every token issued before now becomes invalid. */
export async function terminateSessions(uid: number) {
  const now = Math.floor(Date.now() / 1000) + 1;
  epochCache.set(uid, now);
  await db.insert(settings).values({ key: `revoked_before:${uid}`, value: now }).onConflictDoUpdate({ target: settings.key, set: { value: now, updatedAt: new Date() } });
}
/** Single validation function shared by REST and the live stream. */
export async function verifyToken(token: string | null | undefined): Promise<Session | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, await secret(), { algorithms: ["HS256"] });
    const jti = payload.jti as string;
    if (revokedCache.has(jti)) return null;
    const rev = await db.select().from(revokedTokens).where(eq(revokedTokens.jti, jti));
    if (rev.length) {
      revokedCache.add(jti);
      return null;
    }
    const epoch = await sessionEpoch(Number(payload.sub));
    if (epoch && (payload.iat ?? 0) < epoch) return null;
    const u = await db.select().from(users).where(eq(users.id, Number(payload.sub)));
    if (!u[0] || u[0].disabled) return null;
    return { sub: Number(payload.sub), username: u[0].username, role: u[0].role as Session["role"], jti, exp: payload.exp as number };
  } catch {
    return null;
  }
}

export async function revokeToken(jti: string, userId: number | null, exp: number, reason = "logout") {
  revokedCache.add(jti);
  await db.insert(revokedTokens).values({ jti, userId, reason, expiresAt: new Date(exp * 1000) }).onConflictDoNothing();
}

export function tokenFrom(req: Request): string | null {
  const h = req.headers.get("authorization");
  if (h?.toLowerCase().startsWith("bearer ")) return h.slice(7).trim();
  const c = req.headers.get("cookie");
  if (c) for (const part of c.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === SESSION_COOKIE) return decodeURIComponent(v.join("="));
  }
  return new URL(req.url).searchParams.get("token");
}

export async function requireAuth(req: Request, role?: "admin"): Promise<Session> {
  const s = await verifyToken(tokenFrom(req));
  if (!s) throw new HttpError(401, "unauthenticated", "Authentication required");
  if (role === "admin" && s.role !== "admin") throw new HttpError(403, "forbidden", "Admin role required");
  return s;
}

export function cookieHeader(token: string | null): string {
  const secure = process.env.NODE_ENV === "production" && process.env.FG_INSECURE_COOKIE !== "1" ? "; Secure" : "";
  return token
    ? `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${TOKEN_TTL_S}${secure}`
    : `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`;
}

// ---- login rate limiting (in-memory sliding window). Behind a proxy, FORWARDED_ALLOW_IPS must NEVER be "*":
// a spoofed X-Forwarded-For would give every attempt a fresh bucket and defeat this limiter. ----
const attempts = new Map<string, number[]>();
export function clientIp(req: Request): string {
  const xf = req.headers.get("x-forwarded-for");
  return xf ? xf.split(",")[0].trim() : "local";
}
export function checkLoginRate(key: string, max = 6, windowMs = 10 * 60_000) {
  const now = Date.now();
  const arr = (attempts.get(key) ?? []).filter((t) => now - t < windowMs);
  if (arr.length >= max) throw new HttpError(429, "rate_limited", "Too many login attempts. Try again later.");
  arr.push(now);
  attempts.set(key, arr);
}
export function clearLoginRate(key: string) {
  attempts.delete(key);
}

// ---- demo provisioning (disabled when FG_DEMO_MODE=0; production uses scripts/provision-admin.ts) ----
export const DEMO_USERS = [
  { username: "analyst", password: "fraudgraph-analyst-2026", role: "analyst" },
  { username: "admin", password: "fraudgraph-admin-2026", role: "admin" },
];
export async function ensureDemoUsers() {
  if (process.env.FG_DEMO_MODE === "0") return;
  for (const u of DEMO_USERS) {
    const ex = await db.select().from(users).where(eq(users.username, u.username));
    if (!ex.length) await db.insert(users).values({ username: u.username, passwordHash: hashPassword(u.password), role: u.role }).onConflictDoNothing();
  }
}

// ---- route wrapper with versioned error shape ----
export function json(data: unknown, init?: ResponseInit) {
  return NextResponse.json(data, init);
}
export async function guard(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof HttpError) return NextResponse.json({ v: 1, error: { code: e.code, message: e.message } }, { status: e.status });
    console.error(JSON.stringify({ level: "error", msg: e instanceof Error ? e.message : String(e) }));
    return NextResponse.json({ v: 1, error: { code: "internal", message: "Internal error" } }, { status: 500 });
  }
}
