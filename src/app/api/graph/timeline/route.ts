import { guard, json, requireAuth } from "@/lib/auth";
import { ensureEngine } from "@/engine/live";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return guard(async () => {
    await requireAuth(req);
    const e = await ensureEngine();
    const u = new URL(req.url);
    const from = Number(u.searchParams.get("from") ?? 0);
    const to = Number(u.searchParams.get("to") ?? Number.MAX_SAFE_INTEGER);
    const frames = e.frames.filter((f) => f.t >= from && f.t <= to);
    return json({ v: 1, min: e.frames[0]?.t ?? null, max: e.frames[e.frames.length - 1]?.t ?? null, count: frames.length, frames });
  });
}
