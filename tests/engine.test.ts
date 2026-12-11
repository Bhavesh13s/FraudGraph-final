// Run: npx tsx --test tests/*.test.ts
import assert from "node:assert/strict";
import test from "node:test";
import { auditPayload, canon } from "../src/engine/audit";
import { pctRanks, jacobiEigen } from "../src/engine/core";
import { DEFAULT_KNOBS as K, computeWindow, explain, mergeCoHubs, scoreWindow } from "../src/engine/detect";
import { auc } from "../src/engine/ml";
import { TxLog, simCtx, computeWindows, selectFrom } from "../src/engine/pipeline";
import { Simulator } from "../src/engine/sim";

const run = (seed: number, steps = 90, mix: Record<string, number> | null = null, prob = 0.02) => {
  const sim = new Simulator({ seed, attackProb: prob, attackMix: mix });
  const log = new TxLog();
  for (let i = 0; i < steps; i++) log.push(sim.step());
  return { sim, log, ctx: simCtx(sim) };
};

test("simulator is deterministic from a seed", () => {
  const a = run(5);
  const b = run(5);
  assert.equal(JSON.stringify(a.log.arr.slice(0, 200)), JSON.stringify(b.log.arr.slice(0, 200)));
  assert.notEqual(JSON.stringify(run(6).log.arr.slice(0, 20)), JSON.stringify(a.log.arr.slice(0, 20)));
});

test("percentile ranks use mid-ranks for ties", () => {
  const r = pctRanks([1, 1, 2, 3]);
  assert.equal(r[0], r[1]);
  assert.ok(r[3] > r[2] && r[2] > r[0]);
  assert.ok(r.every((x) => x > 0 && x < 1));
});

test("jacobi eigen reconstructs a symmetric matrix", () => {
  const M = [[4, 1, 0.5], [1, 3, 0.2], [0.5, 0.2, 2]];
  const { values, vectors } = jacobiEigen(M);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    let s = 0;
    for (let k = 0; k < 3; k++) s += vectors[i][k] * values[k] * vectors[j][k];
    assert.ok(Math.abs(s - M[i][j]) < 1e-8);
  }
});

test("feature extraction never reads ground-truth tags", () => {
  const { log, sim, ctx } = run(11, 100);
  const t = sim.t;
  const tagged = log.window(t, 60);
  const stripped = tagged.map(({ attackId, attackType, role, ...rest }) => (void attackId, void attackType, void role, rest));
  const a = computeWindow(tagged, t, 60, ctx, K);
  const b = computeWindow(stripped, t, 60, ctx, K);
  assert.deepEqual(a.X, b.X);
});

test("per-feature contributions sum exactly to squared Mahalanobis distance", () => {
  const { log, sim, ctx } = run(3, 120, { standard: 1 }, 0.1);
  const wd = computeWindow(log.window(sim.t, 60), sim.t, 60, ctx, K);
  const sr = scoreWindow(wd, K)!;
  assert.ok(sr);
  const pos = sr.order[0];
  const ex = explain(wd, sr, pos, K);
  const sum = ex.features.reduce((a, f) => a + f.contribution, 0);
  assert.ok(Math.abs(sum - sr.d2[pos]) < 1e-6, `${sum} vs ${sr.d2[pos]}`);
  assert.ok(sr.cond < 1e3, "shrinkage keeps the condition number small");
});

test("fusion is computed per scale and unioned (no cross-scale max)", () => {
  const { log, sim, ctx } = run(4, 110, { standard: 1 }, 0.1);
  const det = selectFrom(computeWindows(log, sim.t, ctx, K, false), K);
  for (const h of det.primary) {
    const sr = det.scores[h.scaleIdx]!;
    assert.equal(sr.scale, h.scale);
    assert.ok(sr.selected.includes(h.pos));
  }
});

test("a standard ring's hub is flagged with fan-in/out visible", () => {
  const sim = new Simulator({ seed: 21, attackProb: 0, users: 500, merchants: 30, others: 15, rate: 0.55 });
  const log = new TxLog();
  for (let i = 0; i < 82; i++) log.push(sim.step());
  const meta = sim.launch("standard", sim.t + 5);
  let hit = false;
  for (let i = 0; i < 40 && !hit; i++) {
    log.push(sim.step());
    const det = selectFrom(computeWindows(log, sim.t, simCtx(sim), K, false), K);
    hit = det.primary.some((p) => meta.hubs.includes(p.id));
  }
  assert.ok(hit, "hub should be flagged within 30 minutes");
});

test("evidence floor suppresses alerts when nothing is anomalous", () => {
  const { log, sim, ctx } = run(8, 100, null, 0);
  const hi = { ...K, fusion: { ...K.fusion, min_gdi: 4.9 } };
  const det = selectFrom(computeWindows(log, sim.t, ctx, hi, false), hi);
  assert.equal(det.primary.length, 0);
});

test("co-hub merging groups coordinated similar-degree accounts (opt-in)", () => {
  const sim = new Simulator({ seed: 33, attackProb: 0 });
  const log = new TxLog();
  for (let i = 0; i < 82; i++) log.push(sim.step());
  const meta = sim.launch("diluted_hub", sim.t + 5, { coMules: 3 });
  for (let i = 0; i < 40; i++) log.push(sim.step());
  const m = mergeCoHubs(log.window(sim.t, 60), simCtx(sim), K);
  const merged = [...m.groups.values()].some((g) => g.filter((x) => meta.hubs.includes(x)).length >= 2);
  assert.ok(merged);
});

test("audit canonicalisation is independent of key order", () => {
  assert.equal(canon({ b: 1, a: { d: 2, c: 3 } }), canon({ a: { c: 3, d: 2 }, b: 1 }));
  const e = { alertId: 1, ringId: "R-1", event: "x", from: null, to: "new", actor: "a", detail: { z: 1, y: 2 }, t: 12.00049 };
  assert.equal(auditPayload(e), auditPayload({ ...e, detail: { y: 2, z: 1 } }));
});

test("AUC matches a hand-computed value", () => {
  assert.equal(auc([0.1, 0.4, 0.35, 0.8], [0, 0, 1, 1]), 0.75);
});
