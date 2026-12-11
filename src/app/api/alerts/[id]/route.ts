import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { alertEvents, alerts, labels } from "@/db/schema";
import { guard, HttpError, json, requireAuth } from "@/lib/auth";
import { ensureEngine, type Status } from "@/engine/live";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guard(async () => {
    await requireAuth(req);
    const e = await ensureEngine();
    const id = Number((await ctx.params).id);
    const a = (await db.select().from(alerts).where(eq(alerts.id, id)))[0];
    if (!a) throw new HttpError(404, "not_found", "Alert not found");
    const events = await db.select().from(alertEvents).where(eq(alertEvents.alertId, id)).orderBy(asc(alertEvents.id));
    const label = (await db.select().from(labels).where(eq(labels.alertId, id)))[0] ?? null;
    return json({ v: 1, t: e.sim.t, alert: { ...e.view(a), explanation: a.explanation }, events, label: label ? { label: label.label, analyst: label.analyst, source: label.source } : null });
  });
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guard(async () => {
    const s = await requireAuth(req);
    const e = await ensureEngine();
    const id = Number((await ctx.params).id);
    const body = (await req.json().catch(() => ({}))) as { status?: Status };
    if (!body.status) throw new HttpError(400, "bad_request", "status required");
    try {
      const a = await e.setStatus(id, body.status, s.username);
      if (body.status === "confirmed" || body.status === "false_positive") void e.retrain();
      return json({ v: 1, alert: e.view(a) });
    } catch (err) {
      const m = err instanceof Error ? err.message : "error";
      if (m === "not_found") throw new HttpError(404, "not_found", "Alert not found");
      if (m.startsWith("terminal")) throw new HttpError(409, "terminal_state", "Alert is already closed and cannot change state");
      throw new HttpError(400, "bad_transition", "Invalid status transition");
    }
  });
}
