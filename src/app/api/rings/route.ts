import { count, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { alerts, rings } from "@/db/schema";
import { guard, json, requireAuth } from "@/lib/auth";
import { ensureEngine } from "@/engine/live";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return guard(async () => {
    await requireAuth(req);
    const e = await ensureEngine();
    const rs = await db.select().from(rings).orderBy(desc(rings.lastT)).limit(80);
    const agg = await db
      .select({ ringId: alerts.ringId, status: alerts.status, n: count(), maxScore: sql<number>`max(${alerts.score})` })
      .from(alerts)
      .groupBy(alerts.ringId, alerts.status);
    const by = new Map<string, { status: Record<string, number>; max: number }>();
    for (const a of agg) {
      const x = by.get(a.ringId) ?? { status: {}, max: 0 };
      x.status[a.status] = Number(a.n);
      x.max = Math.max(x.max, Number(a.maxScore));
      by.set(a.ringId, x);
    }
    return json({
      v: 1,
      t: e.sim.t,
      rings: rs.map((r) => ({ ringId: r.ringId, hub: r.hub, size: r.size, risk: r.risk, hubConc: r.hubConc, firstT: r.firstT, lastT: r.lastT, status: by.get(r.ringId)?.status ?? {}, maxScore: by.get(r.ringId)?.max ?? 0 })),
    });
  });
}

void eq;
