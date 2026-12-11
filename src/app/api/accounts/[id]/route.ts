import { asc, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { accountScoreHistory, alerts } from "@/db/schema";
import { FEATURES, FEATURE_LABELS } from "@/engine/detect";
import { ensureEngine } from "@/engine/live";
import { guard, HttpError, json, requireAuth } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guard(async () => {
    await requireAuth(req);
    const e = await ensureEngine();
    const id = decodeURIComponent((await ctx.params).id);
    const info = e.sim.info(id);
    const al = await db.select().from(alerts).where(eq(alerts.account, id)).orderBy(desc(alerts.updatedT)).limit(20);
    if (!info && !al.length) throw new HttpError(404, "not_found", "Unknown account");
    const history = await db.select().from(accountScoreHistory).where(eq(accountScoreHistory.account, id)).orderBy(asc(accountScoreHistory.t)).limit(200);
    let current: unknown = null;
    const det = e.last;
    if (det) {
      const si = det.windows.scales.length - 1;
      const wd = det.windows.scales[si].wd;
      const sr = det.scores[si];
      const idx = wd.index.get(id);
      if (idx !== undefined && wd.X[idx]) {
        const pos = sr ? sr.rows.indexOf(idx) : -1;
        current = {
          window: wd.scale,
          features: FEATURES.map((f, i) => ({ key: f, label: FEATURE_LABELS[f], value: wd.X[idx]![i] })),
          velocity: wd.velocity[idx],
          gdi: pos >= 0 ? sr!.gdi[pos] : null,
          fused: pos >= 0 ? sr!.fused[pos] : null,
          ringRisk: wd.ringRisk[idx],
        };
      } else current = { window: wd.scale, features: null, txCount: idx !== undefined ? wd.nodeTx[idx] : 0, note: "Fewer than 3 transactions in the window: Layer 1 cannot score this account." };
    }
    return json({ v: 1, t: e.sim.t, account: { id, kind: info?.kind ?? "user", firstSeen: info?.firstSeen ?? null, ageDays: info ? (e.sim.t - info.firstSeen) / 86400 : null, ringId: e.ringOfAccount.get(id) ?? null }, alerts: al.map((a) => e.view(a)), history, current });
  });
}
