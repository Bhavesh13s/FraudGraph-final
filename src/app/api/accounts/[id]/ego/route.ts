import { ensureEngine } from "@/engine/live";
import { guard, json, requireAuth } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return guard(async () => {
    await requireAuth(req);
    const e = await ensureEngine();
    const id = decodeURIComponent((await ctx.params).id);
    const txs = e.log.window(e.sim.t, 60);
    const adj = new Map<string, Set<string>>();
    for (const x of txs) {
      if (!adj.has(x.s)) adj.set(x.s, new Set());
      if (!adj.has(x.r)) adj.set(x.r, new Set());
      adj.get(x.s)!.add(x.r);
      adj.get(x.r)!.add(x.s);
    }
    const depth = new Map<string, number>([[id, 0]]);
    let frontier = [id];
    for (let d = 1; d <= 2; d++) {
      const next: string[] = [];
      for (const n of frontier) for (const m of adj.get(n) ?? []) {
        if (!depth.has(m) && depth.size < 90) {
          depth.set(m, d);
          next.push(m);
        }
      }
      frontier = next;
    }
    const edges = new Map<string, { s: string; r: string; n: number; amt: number }>();
    for (const x of txs) {
      if (!depth.has(x.s) || !depth.has(x.r)) continue;
      const k = `${x.s}>${x.r}`;
      const ed = edges.get(k) ?? { s: x.s, r: x.r, n: 0, amt: 0 };
      ed.n++;
      ed.amt += x.amt;
      edges.set(k, ed);
    }
    return json({ v: 1, center: id, nodes: [...depth].map(([n, d]) => ({ id: n, depth: d, kind: e.sim.info(n)?.kind ?? "user", alert: e.open.get(n)?.id ?? null, ring: e.ringOfAccount.get(n) ?? null })), edges: [...edges.values()] });
  });
}
