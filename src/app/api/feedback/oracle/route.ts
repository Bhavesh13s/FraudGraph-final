import { ensureEngine } from "@/engine/live";
import { guard, json, requireAuth } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** Demo-only: simulates an oracle analyst using SIMULATOR ground truth. Admin only; labels are tagged source=demo_oracle. */
export async function POST(req: Request) {
  return guard(async () => {
    const s = await requireAuth(req, "admin");
    const e = await ensureEngine();
    const b = (await req.json().catch(() => ({}))) as { n?: number };
    const res = await e.demoOracle(Math.min(200, Math.max(1, Number(b.n ?? 25))), `${s.username}(demo_oracle)`);
    return json({ v: 1, ...res, learned: e.learned });
  });
}
