import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { alerts, rings } from "@/db/schema";
import { guard, HttpError, json, requireAuth } from "@/lib/auth";
import { ensureEngine, type Status } from "@/engine/live";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ ringId: string }> }) {
  return guard(async () => {
    await requireAuth(req);
    const e = await ensureEngine();
    const ringId = (await ctx.params).ringId;
    const r = (await db.select().from(rings).where(eq(rings.ringId, ringId)))[0];
    if (!r) throw new HttpError(404, "not_found", "Ring not found");
    const al = await db.select().from(alerts).where(eq(alerts.ringId, ringId)).orderBy(desc(alerts.score));
    return json({
      v: 1,
      t: e.sim.t,
      ring: { ringId: r.ringId, hub: r.hub, size: r.size, risk: r.risk, hubConc: r.hubConc, firstT: r.firstT, lastT: r.lastT, members: r.members, snapshot: r.snapshot },
      alerts: al.map((a) => ({ ...e.view(a), explanation: a.explanation })),
    });
  });
}

export async function PATCH(req: Request, ctx: { params: Promise<{ ringId: string }> }) {
  return guard(async () => {
    const s = await requireAuth(req);
    const e = await ensureEngine();
    const body = (await req.json().catch(() => ({}))) as { status?: Status };
    if (!body.status || !["reviewing", "confirmed", "false_positive"].includes(body.status)) throw new HttpError(400, "bad_request", "valid status required");
    const res = await e.setRingStatus((await ctx.params).ringId, body.status, s.username);
    return json({ v: 1, ...res });
  });
}
