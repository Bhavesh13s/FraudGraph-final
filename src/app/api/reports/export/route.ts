import { desc } from "drizzle-orm";
import { db } from "@/db";
import { alerts } from "@/db/schema";
import { guard, requireAuth } from "@/lib/auth";

export const dynamic = "force-dynamic";

const q = (v: unknown) => {
  const s = String(v ?? "");
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s; // CSV formula-injection guard
  return `"${safe.replace(/"/g, '""')}"`;
};

export async function GET(req: Request) {
  return guard(async () => {
    await requireAuth(req);
    const rows = await db.select().from(alerts).orderBy(desc(alerts.createdT)).limit(5000);
    const head = ["alert_id", "account", "ring_id", "status", "kind", "confidence", "score", "gdi", "ring_risk", "scale_min", "hub", "created_t", "reviewer"];
    const lines = [head.join(",")];
    for (const a of rows) lines.push([a.id, a.account, a.ringId, a.status, a.kind, a.confidence, a.score.toFixed(3), a.gdi?.toFixed(3) ?? "", a.ringRisk?.toFixed(3) ?? "", a.scale ?? "", a.hubId ?? "", a.createdT, a.reviewer ?? ""].map(q).join(","));
    return new Response(lines.join("\n"), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="fraudgraph-alerts.csv"' } });
  });
}
