// Detection engine: window features, Layer 1 (Graph Drift Index), Layer 2 (rings), fusion, cascade,
// counterfactuals and templated narratives. Pure functions: used by the live engine, the lab and the
// evaluation harness so all three run exactly the same code. Detectors never read ground-truth tags.
import Graph from "graphology";
import louvain from "graphology-communities-louvain";
import knobsJson from "../../shared/detection_knobs.json";
import { clamp, invertSymmetric, mulberry32, pctRanks, type Kind, type Tx } from "./core";

export type Knobs = typeof knobsJson;
export const DEFAULT_KNOBS: Knobs = knobsJson;

export function mergeKnobs<T extends object>(base: T, over: Record<string, unknown> | null | undefined): T {
  if (!over) return base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over)) {
    const b = out[k];
    if (v && typeof v === "object" && !Array.isArray(v) && b && typeof b === "object" && !Array.isArray(b)) {
      out[k] = mergeKnobs(b as object, v as Record<string, unknown>);
    } else if (v !== undefined) out[k] = v;
  }
  return out as T;
}

export const FEATURES = [
  "in_degree",
  "out_degree",
  "in_count",
  "out_count",
  "amount_entropy",
  "counterparty_diversity",
  "fan_ratio",
  "burstiness",
  "flow_through",
  "peak_3min",
  "burst_ratio",
  "peak_fanin",
  "age_days",
  "dormancy_gap",
] as const;
export type FeatureName = (typeof FEATURES)[number];
export const CORE_FEATURES: FeatureName[] = FEATURES.slice(0, 8) as FeatureName[];
const LOG_FEATURES = new Set<number>([0, 1, 2, 3, 9, 10, 11, 12, 13]);

export const FEATURE_LABELS: Record<string, string> = {
  in_degree: "Distinct senders",
  out_degree: "Distinct recipients",
  in_count: "Inbound transfers",
  out_count: "Outbound transfers",
  amount_entropy: "Amount entropy",
  counterparty_diversity: "Counterparty diversity",
  fan_ratio: "Fan balance",
  burstiness: "Burstiness",
  flow_through: "Flow-through",
  peak_3min: "Peak 3-min activity",
  burst_ratio: "Burst ratio",
  peak_fanin: "Fan-in in peak burst",
  age_days: "Account age (days)",
  dormancy_gap: "Dormancy gap (days)",
};

export function featureSetFor(k: Knobs): FeatureName[] {
  const f: FeatureName[] = [...CORE_FEATURES];
  if (k.flags.flow_through_feature) f.push("flow_through");
  if (k.flags.burst_features) f.push("peak_3min", "burst_ratio", "peak_fanin");
  if (k.flags.account_age_features) f.push("age_days", "dormancy_gap");
  return f;
}

export interface DetectCtx {
  firstSeen(id: string): number;
  kind(id: string): Kind;
}

export interface CommInfo {
  id: number;
  members: number[];
  size: number;
  hub: number;
  hubConc: number;
  extRatio: number;
  recent: number;
  density: number;
  risk: number;
}

export interface WindowData {
  scale: number;
  t: number;
  winSec: number;
  txCount: number;
  ids: string[];
  index: Map<string, number>;
  nodeTx: number[];
  X: (number[] | null)[];
  velocity: number[];
  evCp: number[][];
  evIn: boolean[][];
  adj: number[][];
  comm: Int32Array;
  communities: Map<number, CommInfo>;
  ringRisk: Float64Array;
  eligible: number[];
  txs: Tx[];
  ctx: DetectCtx;
}

export function computeWindow(txs: Tx[], t: number, scale: number, ctx: DetectCtx, knobs: Knobs, withCommunities = true): WindowData {
  const winSec = scale * 60;
  const sub = knobs.burst.sub_window_s;
  const index = new Map<string, number>();
  const ids: string[] = [];
  const evT: number[][] = [];
  const evIn: boolean[][] = [];
  const evCp: number[][] = [];
  const evAmt: number[][] = [];
  const firstPrev: number[] = [];
  const node = (id: string): number => {
    let i = index.get(id);
    if (i === undefined) {
      i = ids.length;
      index.set(id, i);
      ids.push(id);
      evT.push([]);
      evIn.push([]);
      evCp.push([]);
      evAmt.push([]);
      firstPrev.push(NaN);
    }
    return i;
  };
  const edgeKeys = new Set<number>();
  const pairs: number[] = [];
  const adj: number[][] = [];
  for (const tx of txs) {
    if (tx.s === tx.r) continue;
    const a = node(tx.s);
    const b = node(tx.r);
    evT[a].push(tx.t);
    evIn[a].push(false);
    evCp[a].push(b);
    evAmt[a].push(tx.amt);
    if (Number.isNaN(firstPrev[a])) firstPrev[a] = tx.sPrev;
    evT[b].push(tx.t);
    evIn[b].push(true);
    evCp[b].push(a);
    evAmt[b].push(tx.amt);
    if (Number.isNaN(firstPrev[b])) firstPrev[b] = tx.rPrev;
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const key = lo * 4194304 + hi;
    if (!edgeKeys.has(key)) {
      edgeKeys.add(key);
      pairs.push(lo, hi);
    }
  }
  const N = ids.length;
  for (let i = 0; i < N; i++) adj.push([]);
  for (let e = 0; e < pairs.length; e += 2) {
    adj[pairs[e]].push(pairs[e + 1]);
    adj[pairs[e + 1]].push(pairs[e]);
  }
  const minTx = knobs.min_tx_for_scoring;
  const X: (number[] | null)[] = new Array(N).fill(null);
  const velocity = new Array<number>(N).fill(0);
  const nodeTx = new Array<number>(N);
  const eligible: number[] = [];
  const excluded = new Set<string>(knobs.exclude_kinds);
  for (let i = 0; i < N; i++) {
    const n = evT[i].length;
    nodeTx[i] = n;
    velocity[i] = n / (winSec / 60);
    if (n < minTx) continue;
    let inC = 0;
    let outC = 0;
    let inAmt = 0;
    let outAmt = 0;
    const inSet = new Set<number>();
    const outSet = new Set<number>();
    const all = new Set<number>();
    const bins = new Map<number, number>();
    for (let e = 0; e < n; e++) {
      const cp = evCp[i][e];
      all.add(cp);
      if (evIn[i][e]) {
        inC++;
        inAmt += evAmt[i][e];
        inSet.add(cp);
      } else {
        outC++;
        outAmt += evAmt[i][e];
        outSet.add(cp);
      }
      const b = Math.floor(Math.log2(Math.max(1, evAmt[i][e])) * 2);
      bins.set(b, (bins.get(b) ?? 0) + 1);
    }
    let H = 0;
    for (const c of bins.values()) {
      const p = c / n;
      H -= p * Math.log2(p);
    }
    // burstiness (Goh-Barabasi)
    const ts = evT[i];
    let mu = 0;
    for (let e = 1; e < n; e++) mu += ts[e] - ts[e - 1];
    mu /= n - 1;
    let v = 0;
    for (let e = 1; e < n; e++) v += (ts[e] - ts[e - 1] - mu) ** 2;
    const sg = Math.sqrt(v / (n - 1));
    const burstiness = mu + sg > 0 ? (sg - mu) / (sg + mu) : 0;
    // sub-window peaks
    let lo = 0;
    const inCnt = new Map<number, number>();
    let distinctIn = 0;
    let peak = 0;
    let peakFan = 0;
    for (let hi = 0; hi < n; hi++) {
      if (evIn[i][hi]) {
        const c = inCnt.get(evCp[i][hi]) ?? 0;
        if (c === 0) distinctIn++;
        inCnt.set(evCp[i][hi], c + 1);
      }
      while (ts[hi] - ts[lo] > sub) {
        if (evIn[i][lo]) {
          const c = (inCnt.get(evCp[i][lo]) ?? 1) - 1;
          inCnt.set(evCp[i][lo], c);
          if (c === 0) distinctIn--;
        }
        lo++;
      }
      const cnt = hi - lo + 1;
      if (cnt > peak || (cnt === peak && distinctIn > peakFan)) {
        peak = cnt;
        peakFan = distinctIn;
      }
    }
    const burstRatio = (peak * (winSec / sub)) / n;
    const mn = Math.min(inAmt, outAmt);
    const mx = Math.max(inAmt, outAmt, 1);
    const age = Math.max(0, (t - ctx.firstSeen(ids[i])) / 86400);
    const dorm = Number.isNaN(firstPrev[i]) ? 0 : Math.max(0, (ts[0] - firstPrev[i]) / 86400);
    X[i] = [
      inSet.size,
      outSet.size,
      inC,
      outC,
      H,
      all.size / n,
      inSet.size && outSet.size ? Math.min(inSet.size, outSet.size) / Math.max(inSet.size, outSet.size) : 0,
      burstiness,
      mn / mx,
      peak,
      burstRatio,
      peakFan,
      age,
      dorm,
    ];
    if (!excluded.has(ctx.kind(ids[i]))) eligible.push(i);
  }

  const comm = new Int32Array(N).fill(-1);
  const communities = new Map<number, CommInfo>();
  const ringRisk = new Float64Array(N);
  if (withCommunities && N > 0) {
    const g = new Graph({ type: "undirected", multi: false, allowSelfLoops: false });
    for (let i = 0; i < N; i++) g.addNode(String(i));
    for (let e = 0; e < pairs.length; e += 2) g.addEdge(String(pairs[e]), String(pairs[e + 1]));
    const res = louvain(g, {
      resolution: knobs.ring.louvain_resolution,
      rng: mulberry32(knobs.ring.louvain_seed),
      randomWalk: false,
    }) as Record<string, number>;
    for (let i = 0; i < N; i++) comm[i] = res[String(i)];
    const members = new Map<number, number[]>();
    for (let i = 0; i < N; i++) {
      const c = comm[i];
      if (!members.has(c)) members.set(c, []);
      members.get(c)!.push(i);
    }
    const intCount = new Map<number, number>();
    const extCount = new Map<number, number>();
    const degInt = new Int32Array(N);
    for (let e = 0; e < pairs.length; e += 2) {
      const a = pairs[e];
      const b = pairs[e + 1];
      if (comm[a] === comm[b]) {
        intCount.set(comm[a], (intCount.get(comm[a]) ?? 0) + 1);
        degInt[a]++;
        degInt[b]++;
      } else {
        extCount.set(comm[a], (extCount.get(comm[a]) ?? 0) + 1);
        extCount.set(comm[b], (extCount.get(comm[b]) ?? 0) + 1);
      }
    }
    const R = knobs.ring;
    for (const [c, mem] of members) {
      if (mem.length < R.min_size) continue;
      const ie = intCount.get(c) ?? 0;
      const ee = extCount.get(c) ?? 0;
      let hub = mem[0];
      for (const m of mem) if (degInt[m] > degInt[hub]) hub = m;
      const hubConc = ie > 0 ? degInt[hub] / ie : 0;
      const extRatio = ie + ee > 0 ? ee / (ie + ee) : 0;
      let recentN = 0;
      for (const m of mem) if ((t - ctx.firstSeen(ids[m])) / 86400 < R.recent_account_days) recentN++;
      const recent = recentN / mem.length;
      const density = mem.length > 1 ? (2 * ie) / (mem.length * (mem.length - 1)) : 0;
      const risk = 5 * (R.w_hub * hubConc + R.w_external * Math.min(extRatio, R.external_cap) / R.external_cap + R.w_recent * recent);
      communities.set(c, { id: c, members: mem, size: mem.length, hub, hubConc, extRatio, recent, density, risk });
      for (const m of mem) ringRisk[m] = risk;
    }
  }
  return { scale, t, winSec, txCount: txs.length, ids, index, nodeTx, X, velocity, evCp, evIn, adj, comm, communities, ringRisk, eligible, txs, ctx };
}

export interface ScoreOpts {
  featureSet?: readonly string[];
  topShare?: number;
  minGdi?: number;
  learnedFn?: ((x: number[], ringRisk: number) => number) | null;
  wLearned?: number;
}

export interface ScoreResult {
  scale: number;
  rows: number[];
  gdi: number[];
  d2: number[];
  gdiPct: number[];
  ringPct: number[];
  learnedPct: number[] | null;
  fused: number[];
  order: number[];
  nSel: number;
  selected: number[];
  nextFused: number;
  cond: number;
  cols: number[];
  Z: number[][];
  P: number[][];
  mu: number[];
  sig: number[];
  sortedGdi: number[];
  sortedRing: number[];
  topShare: number;
  minGdi: number;
  featureSet: string[];
}

export function transformFeature(col: number, v: number): number {
  return LOG_FEATURES.has(col) ? Math.log1p(v) : v;
}
export function invTransformFeature(col: number, v: number): number {
  return LOG_FEATURES.has(col) ? Math.max(0, Math.expm1(v)) : v;
}

export function scoreWindow(wd: WindowData, knobs: Knobs, opts: ScoreOpts = {}): ScoreResult | null {
  const featureSet = [...(opts.featureSet ?? featureSetFor(knobs))];
  const cols = featureSet.map((f) => FEATURES.indexOf(f as FeatureName));
  const rows = wd.eligible;
  const N = rows.length;
  if (N < knobs.min_population) return null;
  const p = cols.length;
  const M = rows.map((i) => cols.map((c) => transformFeature(c, wd.X[i]![c])));
  const mu = new Array<number>(p).fill(0);
  for (const r of M) for (let j = 0; j < p; j++) mu[j] += r[j];
  for (let j = 0; j < p; j++) mu[j] /= N;
  const sig = new Array<number>(p).fill(0);
  for (const r of M) for (let j = 0; j < p; j++) sig[j] += (r[j] - mu[j]) ** 2;
  const floor = Math.sqrt(knobs.gdi.variance_floor);
  for (let j = 0; j < p; j++) sig[j] = Math.max(Math.sqrt(sig[j] / Math.max(1, N - 1)), floor);
  const Z = M.map((r) => r.map((v, j) => (v - mu[j]) / sig[j]));
  const R: number[][] = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  for (const z of Z) for (let a = 0; a < p; a++) for (let b = a; b < p; b++) R[a][b] += z[a] * z[b];
  const alpha = knobs.gdi.shrinkage_alpha;
  for (let a = 0; a < p; a++) {
    for (let b = a; b < p; b++) {
      let v = R[a][b] / Math.max(1, N - 1);
      v = (1 - alpha) * v + (a === b ? alpha : 0);
      R[a][b] = v;
      R[b][a] = v;
    }
    R[a][a] = Math.max(R[a][a], knobs.gdi.variance_floor);
  }
  const { inv: P, cond } = invertSymmetric(R);
  const d2: number[] = [];
  const gdi: number[] = [];
  const G = knobs.gdi;
  for (const z of Z) {
    let s = 0;
    for (let a = 0; a < p; a++) {
      let t = 0;
      for (let b = 0; b < p; b++) t += P[a][b] * z[b];
      s += z[a] * t;
    }
    s = Math.max(0, s);
    d2.push(s);
    gdi.push(G.gdi_min + ((G.gdi_max - G.gdi_min) * Math.min(Math.sqrt(s), G.mahalanobis_clip)) / G.mahalanobis_clip);
  }
  const ringVals = rows.map((i) => wd.ringRisk[i]);
  const gdiPct = pctRanks(gdi);
  const ringPct = pctRanks(ringVals);
  let learnedPct: number[] | null = null;
  const wL = opts.learnedFn ? clamp(opts.wLearned ?? 0, 0, knobs.fusion.learned_weight_cap) : 0;
  if (opts.learnedFn && wL > 0) learnedPct = pctRanks(rows.map((i) => opts.learnedFn!(wd.X[i]!, wd.ringRisk[i])));
  const F = knobs.fusion;
  const fused = gdiPct.map((g, k) => {
    const base = F.w_gdi * g + F.w_ring * ringPct[k];
    return 5 * (learnedPct ? (1 - wL) * base + wL * learnedPct[k] : base);
  });
  const order = fused.map((_, k) => k).sort((a, b) => fused[b] - fused[a] || gdi[b] - gdi[a]);
  const topShare = opts.topShare ?? F.top_share;
  const nSel = Math.max(1, Math.ceil(topShare * N));
  return {
    scale: wd.scale,
    rows,
    gdi,
    d2,
    gdiPct,
    ringPct,
    learnedPct,
    fused,
    order,
    nSel,
    selected: order.slice(0, nSel).filter((k) => gdi[k] >= (opts.minGdi ?? F.min_gdi)),
    nextFused: order.length > nSel ? fused[order[nSel]] : 0,
    cond,
    cols,
    Z,
    P,
    mu,
    sig,
    sortedGdi: gdi.slice().sort((a, b) => a - b),
    sortedRing: ringVals.slice().sort((a, b) => a - b),
    topShare,
    minGdi: opts.minGdi ?? F.min_gdi,
    featureSet,
  };
}

/** Select top-q rows from an existing score result without recomputation (used for operating curves). */
export function selectTop(sr: ScoreResult, q: number): number[] {
  return sr.order.slice(0, Math.max(1, Math.ceil(q * sr.rows.length))).filter((k) => sr.gdi[k] >= sr.minGdi);
}

export function confidenceOf(gdiPct: number, ringPct: number, thr: number): "high" | "medium" | "low" {
  if (gdiPct > thr && ringPct > thr) return "high";
  if (gdiPct > thr || ringPct > thr) return "medium";
  return "low";
}

export type Shape = "hub" | "collector" | "disperser" | "anomaly";
export function shapeOf(x: number[], minIn: number, minOut: number): Shape {
  if (x[0] >= minIn && x[1] >= minOut) return "hub";
  if (x[0] >= minIn && x[1] < minOut) return "collector";
  if (x[1] >= minOut && x[0] < minIn) return "disperser";
  return "anomaly";
}

export interface PeripheralHit {
  node: number;
  hubNode: number;
  leg: "fan_in_sender" | "fan_out_receiver";
}

/** Peripheral cascade: low-history accounts one hop from a selected hub with a matching leg shape. */
export function cascade(wd: WindowData, sr: ScoreResult, knobs: Knobs, selectedNodes?: number[]): PeripheralHit[] {
  const C = knobs.cascade;
  if (!C.enabled) return [];
  const hubs = (selectedNodes ?? sr.selected.map((k) => sr.rows[k])).filter((n) => {
    const x = wd.X[n];
    return x && x[0] >= C.min_hub_in && x[1] >= C.min_hub_out;
  });
  const hits = new Map<number, PeripheralHit>();
  const excluded = new Set<string>(knobs.exclude_kinds);
  for (const h of hubs) {
    for (let e = 0; e < wd.evCp[h].length; e++) {
      const cp = wd.evCp[h][e];
      if (wd.nodeTx[cp] > C.max_peripheral_tx || wd.nodeTx[cp] === 0 || excluded.has(wd.ctx.kind(wd.ids[cp]))) continue;
      const wantIn = !wd.evIn[h][e]; // hub sent => cp received
      let ok = true;
      for (let k = 0; k < wd.evCp[cp].length; k++) {
        if (wd.evCp[cp][k] !== h || wd.evIn[cp][k] !== wantIn) {
          ok = false;
          break;
        }
      }
      if (ok && !hits.has(cp)) hits.set(cp, { node: cp, hubNode: h, leg: wantIn ? "fan_out_receiver" : "fan_in_sender" });
    }
  }
  return [...hits.values()];
}

/** Opt-in co-hub scoring: merge 2-4 coordinated, similar-degree accounts into one logical hub. */
export function mergeCoHubs(txs: Tx[], ctx: DetectCtx, knobs: Knobs): { txs: Tx[]; ctx: DetectCtx; groups: Map<string, string[]> } {
  const H = knobs.co_hub;
  const inC = new Map<string, number>();
  const outC = new Map<string, number>();
  const outN = new Map<string, Set<string>>();
  for (const tx of txs) {
    outC.set(tx.s, (outC.get(tx.s) ?? 0) + 1);
    inC.set(tx.r, (inC.get(tx.r) ?? 0) + 1);
    if (!outN.has(tx.s)) outN.set(tx.s, new Set());
    outN.get(tx.s)!.add(tx.r);
  }
  const cands = [...inC.keys()].filter((a) => (inC.get(a) ?? 0) >= 3 && (outC.get(a) ?? 0) >= 3 && ctx.kind(a) !== "merchant");
  if (cands.length > 80) cands.sort((a, b) => inC.get(b)! + outC.get(b)! - (inC.get(a)! + outC.get(a)!)).length = 80;
  const parent = new Map<string, string>(cands.map((c) => [c, c]));
  const find = (a: string): string => (parent.get(a) === a ? a : (parent.set(a, find(parent.get(a)!)), parent.get(a)!));
  for (let i = 0; i < cands.length; i++) {
    for (let j = i + 1; j < cands.length; j++) {
      const a = cands[i];
      const b = cands[j];
      const da = inC.get(a)! + outC.get(a)!;
      const db = inC.get(b)! + outC.get(b)!;
      if (Math.min(da, db) / Math.max(da, db) < H.degree_similarity) continue;
      const A = outN.get(a) ?? new Set<string>();
      const B = outN.get(b) ?? new Set<string>();
      let inter = 0;
      for (const x of A) if (B.has(x)) inter++;
      const jac = inter / Math.max(1, A.size + B.size - inter);
      if (jac >= H.neighbour_jaccard) parent.set(find(a), find(b));
    }
  }
  const byRoot = new Map<string, string[]>();
  for (const c of cands) {
    const r = find(c);
    if (!byRoot.has(r)) byRoot.set(r, []);
    byRoot.get(r)!.push(c);
  }
  const alias = new Map<string, string>();
  const groups = new Map<string, string[]>();
  for (const mem of byRoot.values()) {
    if (mem.length < H.min_group || mem.length > H.max_group) continue;
    const id = mem.slice().sort().join("|");
    groups.set(id, mem);
    for (const m of mem) alias.set(m, id);
  }
  if (!groups.size) return { txs, ctx, groups };
  const out: Tx[] = [];
  for (const tx of txs) {
    const s = alias.get(tx.s) ?? tx.s;
    const r = alias.get(tx.r) ?? tx.r;
    if (s === r) continue;
    out.push({ ...tx, s, r });
  }
  const ctx2: DetectCtx = {
    firstSeen: (id) => (groups.has(id) ? Math.min(...groups.get(id)!.map((m) => ctx.firstSeen(m))) : ctx.firstSeen(id)),
    kind: (id) => (groups.has(id) ? ctx.kind(groups.get(id)![0]) : ctx.kind(id)),
  };
  return { txs: out, ctx: ctx2, groups };
}

// ---------------- explanations ----------------

export interface FeatureContribution {
  key: string;
  label: string;
  raw: number;
  contribution: number;
  z: number;
}

export interface Counterfactual {
  cutoffFused: number;
  currentFused: number;
  gdiCurrent: number;
  gdiThreshold: number | null;
  hubConcCurrent: number | null;
  hubConcThreshold: number | null;
  featureChanges: { feature: string; label: string; from: number; to: number }[];
  sentence: string;
}

export interface Explanation {
  scale: number;
  shape: Shape;
  gdi: number;
  gdiPct: number;
  ringPct: number;
  learnedPct: number | null;
  fused: number;
  d2: number;
  confidence: "high" | "medium" | "low";
  features: FeatureContribution[];
  ring: {
    size: number;
    hub: string;
    hubConc: number;
    extRatio: number;
    recent: number;
    density: number;
    risk: number;
    members: string[];
    isRingAlert: boolean;
  } | null;
  counterfactual: Counterfactual;
  velocity: number;
  narrative: string;
  condition: number;
}

export function quantileSorted(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  return sorted[clamp(Math.floor(p * sorted.length - 0.5), 0, sorted.length - 1)];
}

const fmt = (x: number, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : "–");

export function explain(wd: WindowData, sr: ScoreResult, pos: number, knobs: Knobs): Explanation {
  const node = sr.rows[pos];
  const x = wd.X[node]!;
  const z = sr.Z[pos];
  const p = sr.cols.length;
  const Pz = new Array<number>(p).fill(0);
  for (let a = 0; a < p; a++) for (let b = 0; b < p; b++) Pz[a] += sr.P[a][b] * z[b];
  const features: FeatureContribution[] = sr.cols.map((c, j) => ({
    key: sr.featureSet[j],
    label: FEATURE_LABELS[sr.featureSet[j]],
    raw: x[c],
    contribution: z[j] * Pz[j],
    z: z[j],
  }));
  features.sort((a, b) => b.contribution - a.contribution);
  const ci = wd.communities.get(wd.comm[node]);
  const ringInfo = ci
    ? {
        size: ci.size,
        hub: wd.ids[ci.hub],
        hubConc: ci.hubConc,
        extRatio: ci.extRatio,
        recent: ci.recent,
        density: ci.density,
        risk: ci.risk,
        members: ci.members.slice(0, 60).map((m) => wd.ids[m]),
        isRingAlert: ci.risk >= knobs.ring.alert_threshold,
      }
    : null;
  const conf = confidenceOf(sr.gdiPct[pos], sr.ringPct[pos], knobs.fusion.confidence_pct);
  // ---- counterfactual ----
  const next = sr.nextFused;
  const cur = sr.fused[pos];
  const needG = (2 * next) / 5 - sr.ringPct[pos];
  const rankStar = needG > 0 ? quantileSorted(sr.sortedGdi, needG) : null;
  const floorStar = sr.minGdi > 0 && sr.gdi[pos] >= sr.minGdi ? sr.minGdi - 0.005 : null;
  const cands = [rankStar, floorStar].filter((v): v is number => v !== null);
  const gdiStar = cands.length ? Math.min(Math.max(...cands), sr.gdi[pos] - 0.01) : null;
  const needR = (2 * next) / 5 - sr.gdiPct[pos];
  let hubStar: number | null = null;
  if (ci && needR > 0) {
    const riskStar = quantileSorted(sr.sortedRing, needR);
    const R = knobs.ring;
    const hc = (riskStar / 5 - (R.w_external * Math.min(ci.extRatio, R.external_cap)) / R.external_cap - R.w_recent * ci.recent) / R.w_hub;
    hubStar = clamp(hc, 0, ci.hubConc);
  }
  const changes: Counterfactual["featureChanges"] = [];
  if (gdiStar !== null) {
    const dStar = ((gdiStar - knobs.gdi.gdi_min) / (knobs.gdi.gdi_max - knobs.gdi.gdi_min)) * knobs.gdi.mahalanobis_clip;
    for (const f of features.slice(0, 3)) {
      const j = sr.featureSet.indexOf(f.key);
      const a = sr.P[j][j];
      const b = 2 * Pz[j];
      const c = sr.d2[pos] - dStar * dStar;
      const disc = b * b - 4 * a * c;
      if (disc < 0 || a <= 0) continue;
      const r1 = (-b + Math.sqrt(disc)) / (2 * a);
      const r2 = (-b - Math.sqrt(disc)) / (2 * a);
      const delta = Math.abs(r1) < Math.abs(r2) ? r1 : r2;
      const zNew = z[j] + delta;
      const raw = invTransformFeature(sr.cols[j], zNew * sr.sig[j] + sr.mu[j]);
      if (raw < f.raw - 1e-9) {
        const isCount = ["in_degree", "out_degree", "in_count", "out_count", "peak_3min", "peak_fanin"].includes(f.key);
        changes.push({ feature: f.key, label: f.label, from: f.raw, to: isCount ? Math.ceil(raw) : Math.round(raw * 100) / 100 });
      }
      if (changes.length >= 2) break;
    }
  }
  const parts: string[] = [];
  if (gdiStar !== null) {
    parts.push(`its GDI were ≤ ${fmt(gdiStar, 2)} (now ${fmt(sr.gdi[pos], 2)})`);
    if (changes[0]) parts[0] += `, e.g. ${changes[0].label.toLowerCase()} ${fmt(changes[0].to, 0)} instead of ${fmt(changes[0].from, 0)}`;
  }
  if (hubStar !== null && ci) parts.push(`its ring's hub concentration were ≤ ${fmt(hubStar, 2)} (now ${fmt(ci.hubConc, 2)})`);
  const sentence = parts.length
    ? `Would not have entered the top ${fmt(sr.topShare * 100, 1)}% (${scaleName(sr.scale)}) if ${parts.join(", or if ")}.`
    : `Fusion rank is driven by population-relative position; no single-factor change drops it below the ${fmt(sr.topShare * 100, 1)}% cutoff.`;
  const shape = shapeOf(x, knobs.cascade.min_hub_in, knobs.cascade.min_hub_out);
  const exp: Explanation = {
    scale: sr.scale,
    shape,
    gdi: sr.gdi[pos],
    gdiPct: sr.gdiPct[pos],
    ringPct: sr.ringPct[pos],
    learnedPct: sr.learnedPct ? sr.learnedPct[pos] : null,
    fused: cur,
    d2: sr.d2[pos],
    confidence: conf,
    features,
    ring: ringInfo,
    counterfactual: {
      cutoffFused: next,
      currentFused: cur,
      gdiCurrent: sr.gdi[pos],
      gdiThreshold: gdiStar,
      hubConcCurrent: ci ? ci.hubConc : null,
      hubConcThreshold: hubStar,
      featureChanges: changes,
      sentence,
    },
    velocity: wd.velocity[node],
    narrative: "",
    condition: sr.cond,
  };
  exp.narrative = narrate(wd.ids[node], x, exp);
  return exp;
}

export const scaleName = (s: number) => `${s}-minute window`;

export function narrate(id: string, x: number[], e: Explanation): string {
  const roleTxt: Record<Shape, string> = {
    hub: "sits at the centre of a collect-and-disperse pattern",
    collector: "is collecting funds from many distinct senders",
    disperser: "is dispersing funds to many distinct recipients",
    anomaly: "shows an unusual activity profile for its peer group",
  };
  const bits: string[] = [];
  bits.push(`${id} ${roleTxt[e.shape]}: ${x[2]} inbound from ${x[0]} distinct senders and ${x[3]} outbound to ${x[1]} recipients in the ${e.scale}-minute window.`);
  if (x[8] > 0.5 && x[2] > 0) bits.push(`About ${Math.round(x[8] * 100)}% of inflow value left the account inside the same window.`);
  if (x[4] < 2.2 && x[2] >= 3) bits.push(`Amounts are unusually uniform (entropy ${fmt(x[4], 2)} bits).`);
  if (x[9] >= 5) bits.push(`${x[9]} transfers landed inside a single 3-minute burst${x[11] ? `, ${x[11]} from distinct senders` : ""}.`);
  if (x[12] < 30) bits.push(`The account is only ${fmt(x[12], 0)} days old.`);
  if (x[13] > 14) bits.push(`It was dormant for ${fmt(x[13], 0)} days before this activity.`);
  if (e.ring) bits.push(`Louvain places it in a community of ${e.ring.size} accounts (hub concentration ${fmt(e.ring.hubConc, 2)}).`);
  const top = e.features.slice(0, 3).map((f) => f.label.toLowerCase()).join(", ");
  bits.push(`Strongest score drivers: ${top}. Template-generated from measured features — not an LLM.`);
  return bits.join(" ");
}

/** Feature vector for the learned signal: 14 transformed features + ring risk (matches the harness). */
export function learnedVector(x: number[], ringRisk: number): number[] {
  const v: number[] = [];
  for (let c = 0; c < 14; c++) v.push(transformFeature(c, x[c]));
  v.push(ringRisk);
  return v;
}
