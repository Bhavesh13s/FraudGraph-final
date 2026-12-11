import { ensureEngine } from "@/engine/live";
import { guard, json, requireAuth } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return guard(async () => {
    await requireAuth(req);
    const e = await ensureEngine();
    return json({ v: 1, ...e.metrics(), calibration: e.calib, learned: e.learned });
  });
}
