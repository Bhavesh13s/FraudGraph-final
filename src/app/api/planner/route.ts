import { and, count, gte, inArray } from "drizzle-orm";
import { db } from "@/db";
import { alerts } from "@/db/schema";
import { ensureEngine } from "@/engine/live";
import { guard, json, requireAuth } from "@/lib/auth";
import { loadEval } from "@/lib/evalData";

export const dynamic = "force-dynamic";

interface CI { mean: number; lo: number; hi: number }
interface Pt { share: number; precision: CI; recall: CI; attackRecall: CI; f1: CI; alertsPerHour: CI }

const lerp = (a: number, b: number, f: number) => a + (b - a) * f;
function interp(curve: Pt[], capacity: number) {
  const pts = curve.slice().sort((a, b) => a.alertsPerHour.mean - b.alertsPerHour.mean);
  const x = capacity;
  if (x <= pts[0].alertsPerHour.mean) return { ...pts[0], clamped: "below" as const };
  const last = pts[pts.length - 1];
  if (x >= last.alertsPerHour.mean) return { ...last, clamped: "above" as const };
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (x >= a.alertsPerHour.mean && x <= b.alertsPerHour.mean) {
      const f = (x - a.alertsPerHour.mean) / Math.max(1e-9, b.alertsPerHour.mean - a.alertsPerHour.mean);
      const mix = (k: "precision" | "recall" | "attackRecall" | "f1"): CI => ({ mean: lerp(a[k].mean, b[k].mean, f), lo: lerp(a[k].lo, b[k].lo, f), hi: lerp(a[k].hi, b[k].hi, f) });
      return { share: lerp(a.share, b.share, f), precision: mix("precision"), recall: mix("recall"), attackRecall: mix("attackRecall"), f1: mix("f1"), alertsPerHour: { mean: x, lo: x, hi: x }, clamped: null };
    }
  }
  return { ...last, clamped: "above" as const };
}

export async function GET(req: Request) {
  return guard(async () => {
    await requireAuth(req);
    const e = await ensureEngine();
    const u = new URL(req.url);
    const capacity = Math.max(1, Math.min(500, Number(u.searchParams.get("capacity") ?? 40)));
    const minutes = Math.max(1, Math.min(30, Number(u.searchParams.get("minutesPerAlert") ?? 4)));
    const ev = loadEval();
    const curve = (ev?.curve ?? []) as Pt[];
    const lastHour = await db.select({ n: count() }).from(alerts).where(and(gte(alerts.createdT, e.sim.t - 3600), inArray(alerts.kind, ["primary", "peripheral_structural"])));
    const cal = e.calib;
    return json({
      v: 1,
      capacity,
      reviewerMinutesPerAlert: minutes,
      analystsNeeded: (capacity * minutes) / 60,
      expected: curve.length ? interp(curve, capacity) : null,
      curve,
      live: { alertsLastHour: Number(lastHour[0].n), currentShare: e.effectiveTopShare, confirmedRate: cal.lastRate, decisions: cal.nDecisions, mode: cal.mode },
      source: "Interpolated from evaluation/results/evaluation.json operating curve (simulated stream, seeds listed there) — an estimate, not a guarantee on real data.",
    });
  });
}
