// Detection pipeline glue: rolling transaction log + one detection cycle over both window scales.
import type { Tx } from "./core";
import {
  cascade,
  computeWindow,
  mergeCoHubs,
  scoreWindow,
  type DetectCtx,
  type Knobs,
  type ScoreOpts,
  type ScoreResult,
  type WindowData,
} from "./detect";
import type { Simulator } from "./sim";

export class TxLog {
  arr: Tx[] = [];
  push(txs: Tx[]) {
    for (const t of txs) this.arr.push(t);
  }
  private firstAfter(x: number): number {
    let lo = 0;
    let hi = this.arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.arr[mid].t <= x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  /** Transactions with t in (tEnd - minutes*60, tEnd]. */
  window(tEnd: number, minutes: number): Tx[] {
    return this.arr.slice(this.firstAfter(tEnd - minutes * 60), this.firstAfter(tEnd));
  }
  between(a: number, b: number): Tx[] {
    return this.arr.slice(this.firstAfter(a), this.firstAfter(b));
  }
  prune(before: number) {
    const i = this.firstAfter(before);
    if (i > 0) this.arr = this.arr.slice(i);
  }
}

export function simCtx(sim: Simulator): DetectCtx {
  return {
    firstSeen: (id) => sim.info(id)?.firstSeen ?? 0,
    kind: (id) => sim.info(id)?.kind ?? "user",
  };
}

export interface Windows {
  t: number;
  scales: { scale: number; wd: WindowData }[];
  groups: Map<string, string[]>;
}

export function computeWindows(log: TxLog, t: number, ctx: DetectCtx, knobs: Knobs, coHub: boolean): Windows {
  const groups = new Map<string, string[]>();
  const scales = knobs.windows_min.map((scale) => {
    let txs = log.window(t, scale);
    let c = ctx;
    if (coHub) {
      const m = mergeCoHubs(txs, ctx, knobs);
      txs = m.txs;
      c = m.ctx;
      for (const [k, v] of m.groups) groups.set(k, v);
    }
    return { scale, wd: computeWindow(txs, t, scale, c, knobs) };
  });
  return { t, scales, groups };
}

export interface PrimaryHit {
  id: string;
  scale: number;
  scales: number[];
  scaleIdx: number;
  pos: number;
}
export interface PeripheralHit {
  id: string;
  hubId: string;
  leg: "fan_in_sender" | "fan_out_receiver";
  scale: number;
  scaleIdx: number;
}
export interface CycleDetect {
  t: number;
  windows: Windows;
  scores: (ScoreResult | null)[];
  primary: PrimaryHit[];
  peripheral: PeripheralHit[];
}

export function selectFrom(w: Windows, knobs: Knobs, opts: ScoreOpts = {}): CycleDetect {
  const scores = w.scales.map((s) => scoreWindow(s.wd, knobs, opts));
  const primary: PrimaryHit[] = [];
  const seen = new Map<string, PrimaryHit>();
  scores.forEach((sr, si) => {
    if (!sr) return;
    for (const pos of sr.selected) {
      const id = w.scales[si].wd.ids[sr.rows[pos]];
      const prev = seen.get(id);
      if (prev) prev.scales.push(sr.scale);
      else {
        const h: PrimaryHit = { id, scale: sr.scale, scales: [sr.scale], scaleIdx: si, pos };
        seen.set(id, h);
        primary.push(h);
      }
    }
  });
  const peripheral: PeripheralHit[] = [];
  const pSeen = new Set<string>();
  scores.forEach((sr, si) => {
    if (!sr) return;
    const wd = w.scales[si].wd;
    for (const h of cascade(wd, sr, knobs)) {
      const id = wd.ids[h.node];
      if (seen.has(id) || pSeen.has(id)) continue;
      pSeen.add(id);
      peripheral.push({ id, hubId: wd.ids[h.hubNode], leg: h.leg, scale: sr.scale, scaleIdx: si });
    }
  });
  return { t: w.t, windows: w, scores, primary, peripheral };
}

export function detectCycle(log: TxLog, t: number, ctx: DetectCtx, knobs: Knobs, opts: ScoreOpts = {}): CycleDetect {
  return selectFrom(computeWindows(log, t, ctx, knobs, knobs.flags.co_hub), knobs, opts);
}

export function expandId(id: string, groups: Map<string, string[]>): string[] {
  return groups.get(id) ?? [id];
}
