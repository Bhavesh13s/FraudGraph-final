import { cookieHeader, guard, json, requireAuth, revokeToken } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return guard(async () => {
    const s = await requireAuth(req);
    await revokeToken(s.jti, s.sub, s.exp, "logout");
    return json({ v: 1, ok: true }, { headers: { "set-cookie": cookieHeader(null) } });
  });
}
