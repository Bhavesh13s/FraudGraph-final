// Small, dependency-free ML toolkit: gradient-boosted trees, logistic regression, Isolation Forest, AUC, grouped CV.
import { Rng, mean, sd } from "./core";

export function auc(scores: number[], labels: number[]): number {
  const n = scores.length;
  const idx = scores.map((_, i) => i).sort((a, b) => scores[a] - scores[b]);
  let rankSumPos = 0;
  let pos = 0;
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && scores[idx[j + 1]] === scores[idx[i]]) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) if (labels[idx[k]] === 1) {
      rankSumPos += avg;
      pos++;
    }
    i = j + 1;
  }
  const neg = n - pos;
  if (pos === 0 || neg === 0) return NaN;
  return (rankSumPos - (pos * (pos + 1)) / 2) / (pos * neg);
}

export function f1At(flagged: boolean[], labels: number[]): { p: number; r: number; f1: number } {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  for (let i = 0; i < labels.length; i++) {
    if (flagged[i] && labels[i] === 1) tp++;
    else if (flagged[i]) fp++;
    else if (labels[i] === 1) fn++;
  }
  const p = tp + fp ? tp / (tp + fp) : 0;
  const r = tp + fn ? tp / (tp + fn) : 0;
  return { p, r, f1: p + r ? (2 * p * r) / (p + r) : 0 };
}

// ---------------- gradient boosting ----------------
type TNode = { v: number } | { f: number; thr: number; l: TNode; r: TNode };
export interface GBModel {
  base: number;
  lr: number;
  trees: TNode[];
}

function buildTree(X: number[][], idx: number[], g: number[], h: number[], depth: number, maxDepth: number, minLeaf: number): TNode {
  let G = 0;
  let H = 0;
  for (const i of idx) {
    G += g[i];
    H += h[i];
  }
  const lam = 1;
  const leaf: TNode = { v: G / (H + lam) };
  if (depth >= maxDepth || idx.length < 2 * minLeaf) return leaf;
  let best = { gain: 1e-9, f: -1, thr: 0 };
  const nf = X[0].length;
  for (let f = 0; f < nf; f++) {
    const vals = idx.map((i) => X[i][f]).sort((a, b) => a - b);
    const cands = new Set<number>();
    for (let q = 1; q < 12; q++) cands.add(vals[Math.floor((q / 12) * (vals.length - 1))]);
    for (const thr of cands) {
      let gl = 0;
      let hl = 0;
      let nl = 0;
      for (const i of idx) if (X[i][f] <= thr) {
        gl += g[i];
        hl += h[i];
        nl++;
      }
      const nr = idx.length - nl;
      if (nl < minLeaf || nr < minLeaf) continue;
      const gr = G - gl;
      const hr = H - hl;
      const gain = (gl * gl) / (hl + lam) + (gr * gr) / (hr + lam) - (G * G) / (H + lam);
      if (gain > best.gain) best = { gain, f, thr };
    }
  }
  if (best.f < 0) return leaf;
  const L: number[] = [];
  const R: number[] = [];
  for (const i of idx) (X[i][best.f] <= best.thr ? L : R).push(i);
  return { f: best.f, thr: best.thr, l: buildTree(X, L, g, h, depth + 1, maxDepth, minLeaf), r: buildTree(X, R, g, h, depth + 1, maxDepth, minLeaf) };
}
function evalTree(t: TNode, x: number[]): number {
  while ("f" in t) t = x[t.f] <= t.thr ? t.l : t.r;
  return t.v;
}

export function trainGB(X: number[][], y: number[], opts: { rounds?: number; lr?: number; depth?: number; seed?: number } = {}): GBModel {
  const rounds = opts.rounds ?? 40;
  const lr = opts.lr ?? 0.2;
  const n = X.length;
  const pos = y.reduce((a, b) => a + b, 0);
  const wPos = pos > 0 ? Math.min(20, (n - pos) / pos) : 1;
  const w = y.map((v) => (v === 1 ? wPos : 1));
  const prior = Math.min(0.99, Math.max(0.01, pos / Math.max(1, n)));
  const base = Math.log(prior / (1 - prior));
  const F = new Array<number>(n).fill(base);
  const idx = X.map((_, i) => i);
  const trees: TNode[] = [];
  for (let r = 0; r < rounds; r++) {
    const g = new Array<number>(n);
    const h = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      const p = 1 / (1 + Math.exp(-F[i]));
      g[i] = w[i] * (y[i] - p);
      h[i] = w[i] * p * (1 - p) + 1e-6;
    }
    const t = buildTree(X, idx, g, h, 0, opts.depth ?? 2, 3);
    trees.push(t);
    for (let i = 0; i < n; i++) F[i] += lr * evalTree(t, X[i]);
  }
  return { base, lr, trees };
}
export function predictGB(m: GBModel, x: number[]): number {
  let f = m.base;
  for (const t of m.trees) f += m.lr * evalTree(t, x);
  return 1 / (1 + Math.exp(-f));
}

/** Account-grouped K-fold CV. Returns mean AUC and a trivial baseline (always 0.5). */
export function groupedCV(X: number[][], y: number[], groups: string[], k: number, seed = 5): { auc: number; folds: number } {
  const uniq = [...new Set(groups)];
  const rng = new Rng(seed);
  rng.shuffle(uniq);
  const fold = new Map<string, number>(uniq.map((g, i) => [g, i % k]));
  const aucs: number[] = [];
  for (let f = 0; f < k; f++) {
    const tr: number[] = [];
    const te: number[] = [];
    groups.forEach((g, i) => (fold.get(g) === f ? te : tr).push(i));
    if (!te.length || !tr.length) continue;
    const ytr = tr.map((i) => y[i]);
    if (ytr.every((v) => v === ytr[0])) continue;
    const m = trainGB(tr.map((i) => X[i]), ytr, { rounds: 30 });
    const a = auc(te.map((i) => predictGB(m, X[i])), te.map((i) => y[i]));
    if (Number.isFinite(a)) aucs.push(a);
  }
  return { auc: aucs.length ? mean(aucs) : NaN, folds: aucs.length };
}

// ---------------- logistic regression (SAGE-lite head) ----------------
export interface LogReg {
  mu: number[];
  sg: number[];
  w: number[];
  b: number;
}
export function trainLogReg(X: number[][], y: number[], epochs = 150, lr = 0.1, l2 = 1e-3): LogReg {
  const d = X[0].length;
  const mu = new Array<number>(d).fill(0);
  const sg = new Array<number>(d).fill(1);
  for (let j = 0; j < d; j++) {
    const col = X.map((r) => r[j]);
    mu[j] = mean(col);
    sg[j] = sd(col) || 1;
  }
  const Z = X.map((r) => r.map((v, j) => (v - mu[j]) / sg[j]));
  const pos = y.reduce((a, b) => a + b, 0);
  const wPos = pos > 0 ? Math.min(20, (y.length - pos) / pos) : 1;
  const w = new Array<number>(d).fill(0);
  let b = 0;
  for (let e = 0; e < epochs; e++) {
    const gw = new Array<number>(d).fill(0);
    let gb = 0;
    for (let i = 0; i < Z.length; i++) {
      let s = b;
      for (let j = 0; j < d; j++) s += w[j] * Z[i][j];
      const p = 1 / (1 + Math.exp(-s));
      const err = (y[i] - p) * (y[i] === 1 ? wPos : 1);
      for (let j = 0; j < d; j++) gw[j] += err * Z[i][j];
      gb += err;
    }
    for (let j = 0; j < d; j++) w[j] += (lr * (gw[j] / Z.length - l2 * w[j])) * 3;
    b += (lr * gb) / Z.length;
  }
  return { mu, sg, w, b };
}
export function predictLogReg(m: LogReg, x: number[]): number {
  let s = m.b;
  for (let j = 0; j < x.length; j++) s += (m.w[j] * (x[j] - m.mu[j])) / m.sg[j];
  return 1 / (1 + Math.exp(-s));
}

// ---------------- Isolation Forest ----------------
type INode = { size: number } | { f: number; thr: number; l: INode; r: INode };
const cFn = (n: number) => (n <= 1 ? 0 : 2 * (Math.log(n - 1) + 0.5772156649) - (2 * (n - 1)) / n);

export function isolationForest(X: number[][], rng: Rng, nTrees = 40, sample = 128): (x: number[]) => number {
  const n = X.length;
  const d = X[0].length;
  const psi = Math.min(sample, n);
  const maxDepth = Math.ceil(Math.log2(psi));
  const build = (rows: number[][], depth: number): INode => {
    if (depth >= maxDepth || rows.length <= 1) return { size: rows.length };
    const f = rng.int(0, d - 1);
    let lo = Infinity;
    let hi = -Infinity;
    for (const r of rows) {
      lo = Math.min(lo, r[f]);
      hi = Math.max(hi, r[f]);
    }
    if (lo === hi) return { size: rows.length };
    const thr = rng.range(lo, hi);
    return { f, thr, l: build(rows.filter((r) => r[f] < thr), depth + 1), r: build(rows.filter((r) => r[f] >= thr), depth + 1) };
  };
  const trees: INode[] = [];
  for (let t = 0; t < nTrees; t++) {
    const rows: number[][] = [];
    for (let i = 0; i < psi; i++) rows.push(X[rng.int(0, n - 1)]);
    trees.push(build(rows, 0));
  }
  const path = (t: INode, x: number[], depth: number): number => ("f" in t ? path(x[t.f] < t.thr ? t.l : t.r, x, depth + 1) : depth + cFn(t.size));
  return (x) => {
    let s = 0;
    for (const t of trees) s += path(t, x, 0);
    return Math.pow(2, -(s / trees.length) / cFn(psi));
  };
}
