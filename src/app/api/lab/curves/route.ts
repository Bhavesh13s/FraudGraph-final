import { guard, json, requireAuth } from "@/lib/auth";
import { loadEval } from "@/lib/evalData";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return guard(async () => {
    await requireAuth(req);
    const ev = loadEval();
    return json({ v: 1, labelEfficiency: ev?.labelEfficiency ?? null, operating: ev?.curve ?? null, leadTime: ev?.leadTime ?? null });
  });
}
