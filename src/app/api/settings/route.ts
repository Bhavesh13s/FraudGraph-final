import { ensureEngine } from "@/engine/live";
import { guard, HttpError, json, requireAuth } from "@/lib/auth";
import { loadEval, measuredCosts } from "@/lib/evalData";

export const dynamic = "force-dynamic";

async function snapshot() {
  const e = await ensureEngine();
  const k = e.knobs;
  return {
    v: 1,
    flags: k.flags,
    minGdi: k.fusion.min_gdi,
    topSharePct: e.calib.topShare * 100,
    mode: e.calib.mode,
    speed: e.runtime.speed,
    paused: e.runtime.paused,
    limits: { auto: [k.calibration.auto_min_pct, k.calibration.auto_max_pct], manual: [k.calibration.manual_min_pct, k.calibration.manual_max_pct] },
    knobs: { windows_min: k.windows_min, detection_interval_s: k.detection_interval_s, ring: k.ring, gdi: k.gdi, fusion: k.fusion, cascade: k.cascade, lifecycle: k.lifecycle, calibration: k.calibration, learned: k.learned, version: k.version },
    calibration: e.calib,
    learned: e.learned,
    measured: measuredCosts(loadEval()),
  };
}

export async function GET(req: Request) {
  return guard(async () => {
    await requireAuth(req);
    return json(await snapshot());
  });
}

export async function PUT(req: Request) {
  return guard(async () => {
    await requireAuth(req, "admin");
    const e = await ensureEngine();
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) throw new HttpError(400, "bad_request", "JSON body required");
    if (body.mode !== undefined && body.mode !== "auto" && body.mode !== "manual") throw new HttpError(400, "bad_request", "mode must be auto|manual");
    await e.updateSettings({
      flags: body.flags as Record<string, boolean> | undefined,
      minGdi: body.minGdi as number | undefined,
      speed: body.speed as number | undefined,
      paused: body.paused as boolean | undefined,
      topSharePct: body.topSharePct as number | undefined,
      mode: body.mode as "auto" | "manual" | undefined,
    });
    if (body.flags && typeof body.flags === "object" && "learned_signal" in body.flags) await e.retrain();
    return json(await snapshot());
  });
}
