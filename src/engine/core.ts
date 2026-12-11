// Shared primitives: deterministic PRNG, linear algebra, statistics, common types.

export type Kind = "user" | "merchant" | "other";
export type Role = "fan_in" | "hub" | "fan_out";

export interface Tx {
  id: number;
  s: string;
  r: string;
  amt: number;
  t: number; // simulated epoch seconds
  sPrev: number; // sender's previous activity time (observable history, not ground truth)
  rPrev: number;
  // Ground-truth tags: detectors NEVER read these.
  attackId?: number;
  attackType?: string;
  role?: Role;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Rng {
  private f: () => number;
  constructor(seed: number) {
    this.f = mulberry32(seed);
  }
  next(): number {
    return this.f();
  }
  range(a: number, b: number): number {
    return a + (b - a) * this.f();
  }
  int(a: number, b: number): number {
    return a + Math.floor(this.f() * (b - a + 1));
  }
  chance(p: number): boolean {
    return this.f() < p;
  }
  normal(): number {
    const u = Math.max(1e-12, this.f());
    const v = this.f();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  lognormal(mu: number, sigma: number): number {
    return Math.exp(mu + sigma * this.normal());
  }
  pick<T>(arr: readonly T[]): T {
    return arr[Math.floor(this.f() * arr.length)];
  }
  poisson(lam: number): number {
    if (lam > 30) return Math.max(0, Math.round(lam + Math.sqrt(lam) * this.normal()));
    const L = Math.exp(-lam);
    let k = 0;
    let p = 1;
    do {
      k++;
      p *= this.f();
    } while (p > L);
    return k - 1;
  }
  shuffle<T>(arr: T[]): T[] {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(this.f() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }
}

// ---------- linear algebra (small dense symmetric matrices) ----------

export function jacobiEigen(M: number[][], maxSweeps = 60): { values: number[]; vectors: number[][] } {
  const n = M.length;
  const A = M.map((r) => r.slice());
  const V: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j): number => (i === j ? 1 : 0)),
  );
  for (let sweep = 0; sweep < maxSweeps; sweep++) {
    let off = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) off += A[i][j] * A[i][j];
    if (off < 1e-20) break;
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        if (Math.abs(A[p][q]) < 1e-14) continue;
        const theta = (A[q][q] - A[p][p]) / (2 * A[p][q]);
        const t = (theta === 0 ? 1 : Math.sign(theta)) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < n; k++) {
          const akp = A[k][p];
          const akq = A[k][q];
          A[k][p] = c * akp - s * akq;
          A[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = A[p][k];
          const aqk = A[q][k];
          A[p][k] = c * apk - s * aqk;
          A[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = V[k][p];
          const vkq = V[k][q];
          V[k][p] = c * vkp - s * vkq;
          V[k][q] = s * vkp + c * vkq;
        }
      }
    }
  }
  return { values: A.map((_, i) => A[i][i]), vectors: V };
}

export function invertSymmetric(M: number[][], floor = 1e-9): { inv: number[][]; cond: number } {
  const n = M.length;
  const { values, vectors } = jacobiEigen(M);
  const lam = values.map((v) => Math.max(v, floor));
  const inv = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let k = 0; k < n; k++) {
    const w = 1 / lam[k];
    for (let i = 0; i < n; i++) {
      const vi = vectors[i][k] * w;
      for (let j = 0; j < n; j++) inv[i][j] += vi * vectors[j][k];
    }
  }
  return { inv, cond: Math.max(...lam) / Math.min(...lam) };
}

// ---------- statistics ----------

export const mean = (a: number[]): number => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
export function sd(a: number[]): number {
  if (a.length < 2) return 0;
  const m = mean(a);
  return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1));
}
export function quantile(a: number[], q: number): number {
  if (!a.length) return NaN;
  const s = a.slice().sort((x, y) => x - y);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

/** Mid-rank percentile of each value among the array (ties share the average rank), in [0,1]. */
export function pctRanks(values: number[]): number[] {
  const n = values.length;
  const order = values.map((v, i) => i).sort((a, b) => values[a] - values[b]);
  const out = new Array<number>(n).fill(0);
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && values[order[j + 1]] === values[order[i]]) j++;
    const mid = (i + j) / 2;
    const p = n > 1 ? (mid + 0.5) / n : 0.5;
    for (let k = i; k <= j; k++) out[order[k]] = p;
    i = j + 1;
  }
  return out;
}

export interface CI {
  mean: number;
  lo: number;
  hi: number;
  n: number;
}

/** Percentile bootstrap CI of the mean across independent units (seeds). */
export function bootstrapCI(values: number[], B = 2000, seed = 7, level = 0.95): CI {
  const v = values.filter((x) => Number.isFinite(x));
  if (v.length === 0) return { mean: NaN, lo: NaN, hi: NaN, n: 0 };
  if (v.length === 1) return { mean: v[0], lo: v[0], hi: v[0], n: 1 };
  const rng = new Rng(seed);
  const means: number[] = [];
  for (let b = 0; b < B; b++) {
    let s = 0;
    for (let i = 0; i < v.length; i++) s += v[Math.floor(rng.next() * v.length)];
    means.push(s / v.length);
  }
  return { mean: mean(v), lo: quantile(means, (1 - level) / 2), hi: quantile(means, 1 - (1 - level) / 2), n: v.length };
}

/** Paired sign-flip permutation test on per-seed differences (two-sided). */
export function pairedPermutationP(diffs: number[], B = 20000, seed = 11): number {
  const d = diffs.filter((x) => Number.isFinite(x));
  if (d.length === 0) return NaN;
  const obs = Math.abs(mean(d));
  if (d.length <= 14) {
    // exact enumeration
    const total = 1 << d.length;
    let ge = 0;
    for (let m = 0; m < total; m++) {
      let s = 0;
      for (let i = 0; i < d.length; i++) s += m & (1 << i) ? d[i] : -d[i];
      if (Math.abs(s / d.length) >= obs - 1e-12) ge++;
    }
    return ge / total;
  }
  const rng = new Rng(seed);
  let ge = 0;
  for (let b = 0; b < B; b++) {
    let s = 0;
    for (let i = 0; i < d.length; i++) s += rng.next() < 0.5 ? d[i] : -d[i];
    if (Math.abs(s / d.length) >= obs - 1e-12) ge++;
  }
  return (ge + 1) / (B + 1);
}

export const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
