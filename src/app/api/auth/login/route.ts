import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { checkLoginRate, clearLoginRate, clientIp, cookieHeader, guard, HttpError, json, signToken, verifyPassword } from "@/lib/auth";
import { ensureEngine } from "@/engine/live";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return guard(async () => {
    const body = (await req.json().catch(() => ({}))) as { username?: string; password?: string };
    const username = String(body.username ?? "").trim().toLowerCase().slice(0, 64);
    const password = String(body.password ?? "").slice(0, 256);
    checkLoginRate(`ip:${clientIp(req)}`, 30);
    checkLoginRate(`user:${username}`, 6);
    await ensureEngine();
    const u = (await db.select().from(users).where(eq(users.username, username)))[0];
    if (!u || u.disabled || !verifyPassword(password, u.passwordHash)) throw new HttpError(401, "invalid_credentials", "Invalid username or password");
    clearLoginRate(`user:${username}`);
    const token = await signToken(u);
    return json({ v: 1, token, user: { username: u.username, role: u.role } }, { headers: { "set-cookie": cookieHeader(token) } });
  });
}
