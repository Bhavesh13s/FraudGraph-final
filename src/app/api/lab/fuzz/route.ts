import { desc } from "drizzle-orm";
import { db } from "@/db";
import { fuzzRuns } from "@/db/schema";
import { guard, HttpError, json, requireAuth } from "@/lib/auth";
import { startFuzz } from "@/lib/fuzzRunner";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return guard(async () => {
    await requireAuth(req);
    const rows = await db.select().from(fuzzRuns).orderBy(desc(fuzzRuns.id)).limit(10);
    return json({ v: 1, runs: rows });
  });
}

export async function POST(req: Request) {
  return guard(async () => {
    const s = await requireAuth(req);
    const b = (await req.json().catch(() => ({}))) as { kind?: string; budget?: number; rounds?: number };
    const kind = b.kind === "self_play" ? "self_play" : "fuzz";
    const r = await startFuzz(kind, { budget: Number(b.budget ?? (kind === "fuzz" ? 40 : 14)), rounds: Number(b.rounds ?? 4) }, s.username);
    if ("busy" in r) throw new HttpError(409, "busy", "A fuzz run is already in progress");
    return json({ v: 1, id: r.id }, { status: 202 });
  });
}
