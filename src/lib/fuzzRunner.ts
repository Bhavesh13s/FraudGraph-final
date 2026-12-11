// Background fuzz / self-play runner persisted in fuzz_runs, with live progress over the SSE feed.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { fuzzRuns } from "@/db/schema";
import { runFuzz, runSelfPlay } from "@/engine/lab";
import { ensureEngine } from "@/engine/live";

const g = globalThis as typeof globalThis & { __fgFuzzBusy?: boolean };

export async function startFuzz(kind: "fuzz" | "self_play", opts: { budget: number; rounds: number }, by: string): Promise<{ id: number } | { busy: true }> {
  if (g.__fgFuzzBusy) return { busy: true };
  g.__fgFuzzBusy = true;
  const e = await ensureEngine();
  const budget = Math.min(kind === "fuzz" ? 80 : 30, Math.max(6, opts.budget));
  const rounds = Math.min(6, Math.max(2, opts.rounds));
  const seed = 9000 + Math.floor(Math.random() * 90000);
  const row = (await db.insert(fuzzRuns).values({ kind, status: "running", params: { budget, rounds, seed, knobs: e.knobs.flags } as never, createdBy: by }).returning())[0];
  const knobs = e.knobs;
  void (async () => {
    let last = 0;
    const progress = async (done: number, total: number) => {
      if (done - last < 3 && done !== total) return;
      last = done;
      await db.update(fuzzRuns).set({ progress: done / total }).where(eq(fuzzRuns.id, row.id));
      e.emit("fuzz_progress", { id: row.id, kind, done, total, progress: done / total });
    };
    try {
      if (kind === "fuzz") {
        const res = await runFuzz({ budget, seed, knobs }, progress);
        await db.update(fuzzRuns).set({ status: "done", progress: 1, result: res as never, fixtures: res.fixtures as never, finishedAt: new Date() }).where(eq(fuzzRuns.id, row.id));
      } else {
        const res = await runSelfPlay({ rounds, budgetPerRound: budget, seed, knobs }, progress);
        await db.update(fuzzRuns).set({ status: "done", progress: 1, result: { rounds: res.rounds, note: res.note } as never, fixtures: res.fixtures as never, finishedAt: new Date() }).where(eq(fuzzRuns.id, row.id));
      }
      e.emit("fuzz_progress", { id: row.id, kind, done: 1, total: 1, progress: 1, finished: true });
    } catch (err) {
      await db.update(fuzzRuns).set({ status: "failed", result: { error: String(err) } as never, finishedAt: new Date() }).where(eq(fuzzRuns.id, row.id));
    } finally {
      g.__fgFuzzBusy = false;
    }
  })();
  return { id: row.id };
}
