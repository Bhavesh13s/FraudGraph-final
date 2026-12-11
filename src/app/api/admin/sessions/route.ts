import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { guard, HttpError, json, requireAuth, terminateSessions } from "@/lib/auth";

export const dynamic = "force-dynamic";

// Admin-initiated session termination: invalidates every token issued to the user before now.
export async function POST(req: Request) {
  return guard(async () => {
    await requireAuth(req, "admin");
    const b = (await req.json().catch(() => ({}))) as { username?: string };
    const u = (await db.select().from(users).where(eq(users.username, String(b.username ?? "").toLowerCase())))[0];
    if (!u) throw new HttpError(404, "not_found", "User not found");
    await terminateSessions(u.id);
    return json({ v: 1, ok: true, username: u.username });
  });
}
