import { and, desc, eq, inArray, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { alerts } from "@/db/schema";
import { guard, json, requireAuth } from "@/lib/auth";
import { ensureEngine } from "@/engine/live";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return guard(async () => {
    await requireAuth(req);
    const e = await ensureEngine();
    const u = new URL(req.url);
    const conds: SQL[] = [];
    const status = u.searchParams.get("status");
    if (status && status !== "all") conds.push(inArray(alerts.status, status.split(",")));
    const kind = u.searchParams.get("kind");
    if (kind) conds.push(eq(alerts.kind, kind));
    const ring = u.searchParams.get("ring");
    if (ring) conds.push(eq(alerts.ringId, ring));
    const limit = Math.min(500, Number(u.searchParams.get("limit") ?? 200));
    const rows = await db.select().from(alerts).where(conds.length ? and(...conds) : undefined).orderBy(desc(alerts.updatedT)).limit(limit);
    return json({ v: 1, t: e.sim.t, alerts: rows.map((a) => ({ ...e.view(a), narrative: ((a.explanation ?? {}) as { narrative?: string }).narrative ?? null })) });
  });
}
