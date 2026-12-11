import { guard, json, requireAuth } from "@/lib/auth";
import { loadEval, loadFuzz } from "@/lib/evalData";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return guard(async () => {
    await requireAuth(req);
    const ev = loadEval();
    return json({ v: 1, available: !!ev, evaluation: ev, fuzz: loadFuzz() });
  });
}
