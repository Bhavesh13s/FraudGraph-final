// Evaluation harness: multi-seed runs, ground-truth metrics, budget-matched baselines, leave-one-seed-out
// supervised references, label-efficiency experiment, adversarial suite. Ground truth is read ONLY here.
import { Rng, bootstrapCI, mean, pairedPermutationP, quantile, type CI, type Role } from "./core";
import {
  FEATURES,
  DEFAULT_KNOBS,
  cascade,
  featureSetFor,
  mergeKnobs,
  selectTop,
  transformFeature,
  type Knobs,
  type WindowData,
} from "./detect";
import { auc, f1At, isolationForest, predictGB, predictLogReg, trainGB, trainLogReg } from "./ml";
import { TxLog, computeWindows, expandId, selectFrom, simCtx, type Windows } from "./pipeline";
import { Simulator, type AttackMeta } from "./sim";

export const TOP_GRID = [0.01, 0.02, 0.03, 0.05, 0.08, 0.1, 0.15, 0.2];
const NCOL = 30; // 14 transformed + ringRisk + 14 neighbour mean + log1p(neighbour count)

export interface Variant {
  name: string;
  knobs: Knobs;
}
export interface RowStore {
  scale: number;
  cycle: number;
  ids: string[];
  F: Float32Array;
  y: Uint8Array;
  topRank: Float32Array;
}
export interface SeedRun {
  seed: number;
  hours: number;
  evalStart: number;
  attacks: AttackMeta[];
  truth: Map<string, { attackId: number; role: Role }>;
  ledgers: Record<string, Map<string, number>>;
  rows: RowStore[];
  cycleMs: number[];
  conds: number[];
}

export const mark = (l: Map<string, number>, id: string, t: number) => {
  if (!l.has(id)) l.set(id, t);
};

export function variantsFor(base: Knobs = DEFAULT_KNOBS): Variant[] {
  const f = (flags: Partial<Knobs["flags"]>): Knobs => mergeKnobs(base, { flags });
  return [
    { name: "full", knobs: f({ burst_features: true, account_age_features: true, flow_through_feature: true }) },
    { name: "spec", knobs: f({ burst_features: false, account_age_features: false, flow_through_feature: false }) },
    { name: "spec+flow", knobs: f({ burst_features: false, account_age_features: false, flow_through_feature: true }) },
    { name: "spec+burst", knobs: f({ burst_features: true, account_age_features: false, flow_through_feature: false }) },
    { name: "spec+age", knobs: f({ burst_features: false, account_age_features: true, flow_through_feature: false }) },
    { name: "full+cohub", knobs: f({ co_hub: true }) },
    { name: "full-no-ring", knobs: mergeKnobs(base, { fusion: { w_gdi: 1, w_ring: 0 } }) },
    { name: "full-no-gdi", knobs: mergeKnobs(base, { fusion: { w_gdi: 0, w_ring: 1 } }) },
  ];
}

function rowVector(wd: WindowData, n: number): number[] {
  const x = wd.X[n]!;
  const v = new Array<number>(NCOL).fill(0);
  for (let c = 0; c < 14; c++) v[c] = transformFeature(c, x[c]);
  v[14] = wd.ringRisk[n];
  let cnt = 0;
  for (const nb of wd.adj[n]) {
    const xb = wd.X[nb];
    if (!xb) continue;
    cnt++;
    for (let c = 0; c < 14; c++) v[15 + c] += transformFeature(c, xb[c]);
  }
  if (cnt) for (let c = 0; c < 14; c++) v[15 + c] /= cnt;
  v[29] = Math.log1p(cnt);
  return v;
}

const topIdx = (scores: number[], q: number): number[] =>
  scores
    .map((_, i) => i)
    .sort((a, b) => scores[b] - scores[a] || a - b)
    .slice(0, Math.max(1, Math.ceil(q * scores.length)));

const RULES: Record<string, (x: number[]) => number> = {
  in_degree: (x) => x[0],
  out_degree: (x) => x[1],
  min_in_out: (x) => Math.min(x[0], x[1]),
  tx_count: (x) => x[2] + x[3],
  peak_3min: (x) => x[9],
  flow_x_degree: (x) => x[8] * Math.min(x[0], x[1]),
};

export function runSeed(
  seed: number,
  o: { hours?: number; warmMin?: number; variants: Variant[]; baselines: boolean; curve?: boolean; mix?: Record<string, number> | null; every?: number },
): SeedRun {
  const hours = o.hours ?? 4;
  const warmSteps = Math.round(((o.warmMin ?? 60) * 60) / 45);
  const evalSteps = Math.round((hours * 3600) / 45);
  const sim = new Simulator({ seed, attackProb: DEFAULT_KNOBS.sim.attack_prob_per_step, attackMix: o.mix ?? null, users: DEFAULT_KNOBS.sim.users, merchants: DEFAULT_KNOBS.sim.merchants, others: DEFAULT_KNOBS.sim.others, rate: DEFAULT_KNOBS.sim.rate_per_s });
  const log = new TxLog();
  const ctx = simCtx(sim);
  for (let i = 0; i < warmSteps; i++) log.push(sim.step());
  const evalStart = sim.t;
  const ledgers: Record<string, Map<string, number>> = {};
  const L = (n: string) => (ledgers[n] ??= new Map());
  const rows: RowStore[] = [];
  const cycleMs: number[] = [];
  const conds: number[] = [];
  const full = o.variants[0];
  const every = o.every ?? 1;
  const rng = new Rng(seed * 7919 + 13);
  for (let c = 0; c < evalSteps; c++) {
    if (c === evalSteps - Math.round(1800 / 45)) sim.cfg.attackProb = 0;
    log.push(sim.step());
    if (c % every !== 0) continue;
    const t = sim.t;
    const cache = new Map<boolean, Windows>();
    const winFor = (k: Knobs): Windows => {
      const key = k.flags.co_hub;
      let w = cache.get(key);
      if (!w) cache.set(key, (w = computeWindows(log, t, ctx, k, key)));
      return w;
    };
    for (const v of o.variants) {
      const t0 = performance.now();
      const w = winFor(v.knobs);
      const det = selectFrom(w, v.knobs);
      if (v === full) {
        cycleMs.push(performance.now() - t0);
        det.scores.forEach((s) => s && conds.push(s.cond));
      }
      for (const h of det.primary) for (const id of expandId(h.id, w.groups)) {
        mark(L(v.name), id, t);
        mark(L(v.name + ":core"), id, t);
      }
      for (const h of det.peripheral) mark(L(v.name), h.id, t);
      if (v === full && o.curve) {
        det.scores.forEach((sr, si) => {
          if (!sr) return;
          const wd = w.scales[si].wd;
          for (const q of TOP_GRID) {
            const sel = selectTop(sr, q);
            const nodes = sel.map((p) => sr.rows[p]);
            for (const nd of nodes) mark(L(`curve:${q}`), wd.ids[nd], t);
            for (const h of cascade(wd, sr, v.knobs, nodes)) mark(L(`curve:${q}`), wd.ids[h.node], t);
          }
        });
      }
    }
    if (!o.baselines) continue;
    const w = winFor(full.knobs);
    const det = selectFrom(w, full.knobs);
    w.scales.forEach(({ scale, wd }, si) => {
      const sr = det.scores[si];
      if (!sr) return;
      const n = sr.rows.length;
      const F = new Float32Array(n * NCOL);
      const y = new Uint8Array(n);
      const topRank = new Float32Array(n);
      const vecs: number[][] = [];
      sr.order.forEach((pos, rank) => (topRank[pos] = rank / n));
      for (let k = 0; k < n; k++) {
        const node = sr.rows[k];
        const v = rowVector(wd, node);
        vecs.push(v);
        F.set(v, k * NCOL);
        const tr = sim.accountTruth.get(wd.ids[node]);
        if (tr && (sim.attacks.get(tr.attackId)?.start ?? Infinity) <= t) y[k] = 1;
      }
      // default rule (fixed thresholds, not budget-matched)
      sr.rows.forEach((node, k) => {
        const x = wd.X[node]!;
        if (x[0] >= 5 && x[1] >= 5) mark(L("default_rule"), wd.ids[node], t);
        void k;
      });
      for (const [name, fn] of Object.entries(RULES)) {
        const sc = sr.rows.map((nd) => fn(wd.X[nd]!));
        for (const k of topIdx(sc, full.knobs.fusion.top_share)) mark(L(`rule:${name}`), wd.ids[sr.rows[k]], t);
      }
      const ifc = isolationForest(vecs.map((v) => v.slice(0, 8)), new Rng(rng.int(1, 1e9)));
      for (const k of topIdx(vecs.map((v) => ifc(v.slice(0, 8))), 0.05)) mark(L("iforest_core"), wd.ids[sr.rows[k]], t);
      const ifs = isolationForest(vecs.map((v) => v.slice(0, 15)), new Rng(rng.int(1, 1e9)));
      for (const k of topIdx(vecs.map((v) => ifs(v.slice(0, 15))), 0.05)) mark(L("iforest_structural"), wd.ids[sr.rows[k]], t);
      rows.push({ scale, cycle: c, ids: sr.rows.map((nd) => wd.ids[nd]), F, y, topRank });
      void si;
    });
  }
  const attacks = [...sim.attacks.values()].filter((a) => a.start >= evalStart);
  return { seed, hours, evalStart, attacks, truth: sim.accountTruth, ledgers, rows, cycleMs, conds };
}

// ---------------- metrics ----------------
export interface RunMetrics {
  attackRecall: number;
  precision: number;
  recall: number;
  f1: number;
  alertsPerHour: number;
  leadMin: number[];
  preCashOut: number;
  nAttacks: number;
}
export function metricsFor(run: SeedRun, ledger: Map<string, number> | undefined): RunMetrics {
  const led = ledger ?? new Map<string, number>();
  const evalIds = new Set(run.attacks.map((a) => a.id));
  const positives = new Set<string>();
  for (const a of run.attacks) for (const id of Object.keys(a.accounts)) positives.add(id);
  let tp = 0;
  let fp = 0;
  for (const id of led.keys()) {
    const tr = run.truth.get(id);
    if (tr && !evalIds.has(tr.attackId)) continue;
    if (tr) tp++;
    else fp++;
  }
  let det = 0;
  let pre = 0;
  const lead: number[] = [];
  for (const a of run.attacks) {
    let tmin = Infinity;
    for (const h of a.hubs) if (led.has(h)) tmin = Math.min(tmin, led.get(h)!);
    if (Number.isFinite(tmin)) {
      det++;
      lead.push(Math.max(0, (tmin - a.firstFanIn) / 60));
      if (tmin < a.lastFanOut) pre++;
    }
  }
  const p = tp + fp ? tp / (tp + fp) : 0;
  const r = positives.size ? tp / positives.size : 0;
  return {
    attackRecall: run.attacks.length ? det / run.attacks.length : NaN,
    precision: p,
    recall: r,
    f1: p + r ? (2 * p * r) / (p + r) : 0,
    alertsPerHour: led.size / run.hours,
    leadMin: lead,
    preCashOut: run.attacks.length ? pre / run.attacks.length : NaN,
    nAttacks: run.attacks.length,
  };
}

// ---------------- leave-one-seed-out references ----------------
export function addSupervised(runs: SeedRun[], seedBase = 99) {
  runs.forEach((test, ti) => {
    const train = runs.filter((_, i) => i !== ti);
    const pos: number[][] = [];
    const neg: number[][] = [];
    const rng = new Rng(seedBase + ti);
    for (const r of train) for (const rs of r.rows) {
      for (let k = 0; k < rs.ids.length; k++) {
        const v = Array.from(rs.F.subarray(k * NCOL, (k + 1) * NCOL));
        if (rs.y[k]) pos.push(v);
        else if (rng.chance(0.004)) neg.push(v);
      }
    }
    const X = [...pos, ...neg];
    const y = [...pos.map(() => 1), ...neg.map(() => 0)];
    if (pos.length < 5) return;
    const gb = trainGB(X.map((v) => v.slice(0, 15)), y, { rounds: 30 });
    const lr = trainLogReg(X, y);
    for (const rs of test.rows) {
      const n = rs.ids.length;
      const sg: number[] = [];
      const sl: number[] = [];
      for (let k = 0; k < n; k++) {
        const v = Array.from(rs.F.subarray(k * NCOL, (k + 1) * NCOL));
        sg.push(predictGB(gb, v.slice(0, 15)));
        sl.push(predictLogReg(lr, v));
      }
      const t = test.evalStart + (rs.cycle + 1) * 45;
      for (const k of topIdx(sg, 0.05)) mark((test.ledgers["gb_supervised"] ??= new Map()), rs.ids[k], t);
      for (const k of topIdx(sl, 0.05)) mark((test.ledgers["sage_lite"] ??= new Map()), rs.ids[k], t);
    }
  });
}

export interface MethodSummary {
  method: string;
  label: string;
  tag: string;
  n: number;
  metrics: Record<"attackRecall" | "precision" | "recall" | "f1" | "alertsPerHour" | "preCashOut", CI>;
  lead: { median: number; q1: number; q3: number; n: number };
  perSeedF1: number[];
  vsFullF1?: { diff: number; p: number };
}

export function summarize(runs: SeedRun[], method: string, label: string, tag: string, pickLedger: (r: SeedRun, i: number) => Map<string, number> | undefined): MethodSummary {
  const ms = runs.map((r, i) => metricsFor(r, pickLedger(r, i)));
  const ci = (f: (m: RunMetrics) => number) => bootstrapCI(ms.map(f));
  const lead = ms.flatMap((m) => m.leadMin);
  return {
    method,
    label,
    tag,
    n: runs.length,
    metrics: { attackRecall: ci((m) => m.attackRecall), precision: ci((m) => m.precision), recall: ci((m) => m.recall), f1: ci((m) => m.f1), alertsPerHour: ci((m) => m.alertsPerHour), preCashOut: ci((m) => m.preCashOut) },
    lead: { median: quantile(lead, 0.5), q1: quantile(lead, 0.25), q3: quantile(lead, 0.75), n: lead.length },
    perSeedF1: ms.map((m) => m.f1),
  };
}
export function pairedVs(a: MethodSummary, b: MethodSummary) {
  const d = a.perSeedF1.map((v, i) => v - b.perSeedF1[i]);
  return { diff: mean(d), p: pairedPermutationP(d) };
}

// ---------------- label-efficiency experiment ----------------
export interface LabelPoint { labels: number; auc: CI; f1: CI; f1LabelFree: CI; precision: CI }
export function labelEfficiency(runs: SeedRun[], grid = [0, 10, 25, 50, 100, 200, 400, 800], perCycle = 3, wL = 0.3): LabelPoint[] {
  const S = runs.length;
  const out: LabelPoint[] = [];
  const stream = (train: SeedRun[]): { v: number[]; y: number; id: string }[] => {
    const res: { v: number[]; y: number; id: string }[] = [];
    const seen = new Set<string>();
    const maxC = Math.max(...train.flatMap((r) => r.rows.map((x) => x.cycle)));
    const byCycle = train.map((r) => {
      const m = new Map<number, RowStore[]>();
      for (const rs of r.rows) (m.get(rs.cycle) ?? m.set(rs.cycle, []).get(rs.cycle)!).push(rs);
      return m;
    });
    for (let c = 0; c <= maxC; c++) {
      train.forEach((r, ri) => {
        const cand: { v: number[]; y: number; id: string; rank: number }[] = [];
        for (const rs of byCycle[ri].get(c) ?? []) for (let k = 0; k < rs.ids.length; k++) {
          if (rs.topRank[k] <= 0.05) cand.push({ v: Array.from(rs.F.subarray(k * NCOL, k * NCOL + 15)), y: rs.y[k], id: `${r.seed}:${rs.ids[k]}`, rank: rs.topRank[k] });
        }
        cand.sort((a, b) => a.rank - b.rank);
        let n = 0;
        for (const cd of cand) {
          if (seen.has(cd.id)) continue;
          seen.add(cd.id);
          res.push(cd);
          if (++n >= perCycle) break;
        }
      });
    }
    return res;
  };
  const perPoint: Record<number, { auc: number[]; f1: number[]; f1lf: number[]; p: number[] }> = {};
  for (const g of grid) perPoint[g] = { auc: [], f1: [], f1lf: [], p: [] };
  runs.forEach((test, ti) => {
    const labels = stream(runs.filter((_, i) => i !== ti));
    for (const g of grid) {
      const sub = labels.slice(0, g);
      const posN = sub.reduce((a, b) => a + b.y, 0);
      const model = g > 0 && posN >= 2 && posN < sub.length ? trainGB(sub.map((s) => s.v), sub.map((s) => s.y), { rounds: 30 }) : null;
      const ps: number[] = [];
      const ys: number[] = [];
      const flagLF: boolean[] = [];
      const flagBl: boolean[] = [];
      for (const rs of test.rows) {
        const idx: number[] = [];
        for (let k = 0; k < rs.ids.length; k++) if (rs.topRank[k] <= 0.15) idx.push(k);
        if (!idx.length) continue;
        const p = idx.map((k) => (model ? predictGB(model, Array.from(rs.F.subarray(k * NCOL, k * NCOL + 15))) : 0));
        const order = p.map((_, i) => i).sort((a, b) => p[b] - p[a]);
        const pct = new Array<number>(idx.length);
        order.forEach((i, r) => (pct[i] = 1 - r / idx.length));
        const base = idx.map((k) => 1 - rs.topRank[k] / 0.15);
        const bl = idx.map((_, i) => (model ? (1 - wL) * base[i] + wL * pct[i] : base[i]));
        const nFlag = idx.filter((k) => rs.topRank[k] <= 0.05).length;
        const chosen = new Set(topIdx(bl, nFlag / idx.length));
        idx.forEach((k, i) => {
          ps.push(model ? p[i] : base[i]);
          ys.push(rs.y[k]);
          flagLF.push(rs.topRank[k] <= 0.05);
          flagBl.push(chosen.has(i));
        });
      }
      const a = auc(ps, ys);
      const m = f1At(flagBl, ys);
      perPoint[g].auc.push(a);
      perPoint[g].f1.push(m.f1);
      perPoint[g].p.push(m.p);
      perPoint[g].f1lf.push(f1At(flagLF, ys).f1);
    }
  });
  for (const g of grid) {
    const P = perPoint[g];
    out.push({ labels: g, auc: bootstrapCI(P.auc), f1: bootstrapCI(P.f1), f1LabelFree: bootstrapCI(P.f1lf), precision: bootstrapCI(P.p) });
  }
  return out;
}

// ---------------- adversarial suite ----------------
export interface TrialResult {
  detected: Record<string, boolean>;
  minutesToDetect: Record<string, number | null>;
  margin: number; // best (hub fused - cutoff) under the first variant; negative = evaded
}

/** Run one injected attack on a background stream; return per-variant hub-level detection. */
export function runTrial(seed: number, type: string, variants: Variant[], override?: Partial<import("./sim").AttackParams>, opts?: { stopOnDetect?: boolean; every?: number; users?: number; rate?: number }): TrialResult {
  const sim = new Simulator({ seed, attackProb: 0, users: opts?.users ?? 500, merchants: 30, others: 15, rate: opts?.rate ?? 0.55 });
  const log = new TxLog();
  const ctx = simCtx(sim);
  for (let i = 0; i < 82; i++) log.push(sim.step());
  const meta = sim.launch(type, sim.t + 20, override);
  const hubs = new Set(meta.hubs);
  const detected: Record<string, boolean> = {};
  const mins: Record<string, number | null> = {};
  for (const v of variants) {
    detected[v.name] = false;
    mins[v.name] = null;
  }
  let margin = -Infinity;
  const endT = Math.min(meta.lastFanOut + 600, meta.start + 10800);
  const every = opts?.every ?? 2;
  let step = 0;
  while (sim.t < endT) {
    log.push(sim.step());
    if (++step % every) continue;
    const t = sim.t;
    const cache = new Map<boolean, Windows>();
    for (const v of variants) {
      if (detected[v.name] && opts?.stopOnDetect) continue;
      const key = v.knobs.flags.co_hub;
      let w = cache.get(key);
      if (!w) cache.set(key, (w = computeWindows(log, t, ctx, v.knobs, key)));
      const det = selectFrom(w, v.knobs);
      for (const h of det.primary) {
        if (expandId(h.id, w.groups).some((x) => hubs.has(x)) && !detected[v.name]) {
          detected[v.name] = true;
          mins[v.name] = (t - meta.firstFanIn) / 60;
        }
      }
      if (v === variants[0]) {
        det.scores.forEach((sr, si) => {
          if (!sr) return;
          const wd = w.scales[si].wd;
          sr.rows.forEach((nd, k) => {
            if (expandId(wd.ids[nd], w.groups).some((x) => hubs.has(x))) margin = Math.max(margin, sr.fused[k] - sr.nextFused);
          });
        });
      }
    }
    if (opts?.stopOnDetect && variants.every((v) => detected[v.name])) break;
  }
  return { detected, minutesToDetect: mins, margin };
}

export { featureSetFor, FEATURES };
