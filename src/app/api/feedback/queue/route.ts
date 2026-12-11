import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { alerts } from "@/db/schema";
import { ensureEngine } from "@/engine/live";
import { predictGB } from "@/engine/ml";
import { guard, json, requireAuth } from "@/lib/auth";

export const dynamic = "force-dynamic";

// "Most informative next review": open alerts ranked by uncertainty so labelling effort goes where it helps most.
export async function GET(req: Request) {
  return guard(async () => {
    await requireAuth(req);
    const e = await ensureEngine();
    const rows = await db.select().from(alerts).where(and(eq(alerts.kind, "primary"), inArray(alerts.status, ["new", "reviewing"]))).orderBy(desc(alerts.score)).limit(150);
    const useModel = !!(e.model && e.learned.active);
    const items = rows.map((a) => {
      const ex = (a.explanation ?? {}) as { gdiPct?: number; ringPct?: number };
      let u: number;
      let p: number | null = null;
      if (useModel && Array.isArray(a.featureVec)) {
        p = predictGB(e.model!, a.featureVec as number[]);
        u = 1 - Math.abs(2 * p - 1);
      } else u = 1 - Math.abs((ex.gdiPct ?? 0.5) - (ex.ringPct ?? 0.5));
      return { ...e.view(a), uncertainty: u, modelP: p, narrative: ((a.explanation ?? {}) as { narrative?: string }).narrative ?? null };
    });
    items.sort((x, y) => y.uncertainty - x.uncertainty);
    return json({ v: 1, method: useModel ? "model-uncertainty" : "layer-disagreement", reason: useModel ? "Ranked by |p − 0.5| from the learned signal." : `Learned signal inactive (${e.learned.reasons.join("; ") || "n/a"}). Ranked by disagreement between the GDI and ring layers.`, learned: e.learned, items: items.slice(0, 12) });
  });
}
