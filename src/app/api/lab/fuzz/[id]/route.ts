import { eq } from "drizzle-orm";
import { db } from "@/db";
import { alertEvents, fuzzRuns } from "@/db/schema";
import { ensureEngine } from "@/engine/live";
import type { Fixture } from "@/engine/lab";
import { guard, HttpError, json, requireAuth } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guard(async () => {
    await requireAuth(req);
    const r = (await db.select().from(fuzzRuns).where(eq(fuzzRuns.id, Number((await ctx.params).id))))[0];
    if (!r) throw new HttpError(404, "not_found", "Run not found");
    return json({ v: 1, run: r });
  });
}

/** A human decides what to do with each discovered evasion: patch | known_limitation | accepted. The detector is never changed automatically. */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guard(async () => {
    const s = await requireAuth(req);
    const e = await ensureEngine();
    const id = Number((await ctx.params).id);
    const b = (await req.json().catch(() => ({}))) as { fixtureId?: string; decision?: string; note?: string };
    if (!["patch", "known_limitation", "accepted"].includes(b.decision ?? "")) throw new HttpError(400, "bad_request", "decision must be patch|known_limitation|accepted");
    const r = (await db.select().from(fuzzRuns).where(eq(fuzzRuns.id, id)))[0];
    if (!r) throw new HttpError(404, "not_found", "Run not found");
    const fx = (r.fixtures as Fixture[]) ?? [];
    const f = fx.find((x) => x.id === b.fixtureId);
    if (!f) throw new HttpError(404, "not_found", "Fixture not found");
    f.status = b.decision as Fixture["status"];
    f.note = String(b.note ?? "").slice(0, 400);
    await db.update(fuzzRuns).set({ fixtures: fx as never }).where(eq(fuzzRuns.id, id));
    await e.audit({ alertId: null, ringId: null, event: "fixture_decision", actor: s.username, t: e.sim.t, detail: { run: id, fixture: f.id, decision: f.status } });
    void alertEvents;
    return json({ v: 1, fixtures: fx });
  });
}
