import { guard, json, requireAuth } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return guard(async () => {
    const s = await requireAuth(req);
    return json({ v: 1, user: { username: s.username, role: s.role }, expiresAt: s.exp });
  });
}
