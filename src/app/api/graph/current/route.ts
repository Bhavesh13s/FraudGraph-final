import { guard, json, requireAuth } from "@/lib/auth";
import { ensureEngine } from "@/engine/live";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return guard(async () => {
    await requireAuth(req);
    const e = await ensureEngine();
    return json({ v: 1, seq: e.seq, t: e.graph.t, nodes: e.graph.nodes, edges: e.graph.edges, metrics: e.metrics() });
  });
}
