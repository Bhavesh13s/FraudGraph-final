import { desc, or, eq } from "drizzle-orm";
import { db } from "@/db";
import { transactions } from "@/db/schema";
import { ensureEngine } from "@/engine/live";
import { guard, json, requireAuth } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guard(async () => {
    await requireAuth(req);
    const e = await ensureEngine();
    const id = decodeURIComponent((await ctx.params).id);
    const mem = e.log.window(e.sim.t, 75).filter((x) => x.s === id || x.r === id).map((x) => ({ id: x.id, t: x.t, s: x.s, r: x.r, amt: x.amt }));
    const db_ = await db.select().from(transactions).where(or(eq(transactions.sender, id), eq(transactions.receiver, id))).orderBy(desc(transactions.ts)).limit(200);
    const seen = new Map<number, { id: number; t: number; s: string; r: string; amt: number }>();
    for (const x of mem) seen.set(x.id, x);
    for (const x of db_) seen.set(x.id, { id: x.id, t: x.ts, s: x.sender, r: x.receiver, amt: x.amount });
    const list = [...seen.values()].sort((a, b) => b.t - a.t).slice(0, 200);
    return json({ v: 1, account: id, txs: list });
  });
}
