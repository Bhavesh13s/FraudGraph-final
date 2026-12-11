import { asc, desc, eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import { db } from "@/db";
import { alertEvents } from "@/db/schema";
import { auditPayload } from "@/engine/audit";
import { guard, json, requireAuth } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return guard(async () => {
    await requireAuth(req);
    const u = new URL(req.url);
    const ring = u.searchParams.get("ring");
    const limit = Math.min(300, Number(u.searchParams.get("limit") ?? 100));
    const q = db.select().from(alertEvents);
    const rows = await (ring ? q.where(eq(alertEvents.ringId, ring)) : q).orderBy(desc(alertEvents.id)).limit(limit);
    let verify: { ok: boolean; checked: number; brokenAtId: number | null } | null = null;
    if (u.searchParams.get("verify") === "1") {
      const all = await db.select().from(alertEvents).orderBy(asc(alertEvents.id));
      let prev = all[0]?.prevHash ?? "GENESIS";
      let broken: number | null = null;
      for (const r of all) {
        const h = createHash("sha256").update(prev + auditPayload({ alertId: r.alertId, ringId: r.ringId, event: r.event, from: r.fromStatus, to: r.toStatus, actor: r.actor, detail: r.detail, t: r.t })).digest("hex");
        if (r.prevHash !== prev || h !== r.hash) {
          broken = r.id;
          break;
        }
        prev = r.hash;
      }
      verify = { ok: broken === null, checked: all.length, brokenAtId: broken };
    }
    return json({ v: 1, events: rows, verify });
  });
}
