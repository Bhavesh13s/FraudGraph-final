import { ensureEngine } from "@/engine/live";
import { guard, HttpError, json, requireAuth } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return guard(async () => {
    const s = await requireAuth(req);
    const e = await ensureEngine();
    const b = (await req.json().catch(() => ({}))) as { alertId?: number; label?: string };
    if (!b.alertId || (b.label !== "confirmed" && b.label !== "false_positive")) throw new HttpError(400, "bad_request", "alertId and label (confirmed|false_positive) required");
    try {
      const a = await e.setStatus(Number(b.alertId), b.label, s.username);
      await e.retrain();
      return json({ v: 1, alert: e.view(a), learned: e.learned });
    } catch (err) {
      const m = err instanceof Error ? err.message : "";
      if (m.startsWith("terminal")) throw new HttpError(409, "terminal_state", "Alert already closed");
      throw new HttpError(404, "not_found", "Alert not found");
    }
  });
}

export async function GET(req: Request) {
  return guard(async () => {
    await requireAuth(req);
    const e = await ensureEngine();
    return json({ v: 1, learned: e.learned, calibration: e.calib });
  });
}
