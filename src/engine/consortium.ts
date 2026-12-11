// Simulated two-institution consortium with privacy-preserving signal sharing.
// Each bank sees only transactions with at least one local endpoint. Banks never exchange transactions:
// they publish only keyed HMAC hashes of accounts they flagged as hubs. A receiving bank tests its own
// counterparties against the hashed set and promotes low-history legs that connect to a foreign hub.
import { createHmac } from "node:crypto";
import { DEFAULT_KNOBS } from "./detect";
import { detectCycle, simCtx, TxLog } from "./pipeline";
import { Simulator } from "./sim";
import { mark, metricsFor, type RunMetrics, type SeedRun } from "./harness";

function fnv(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
const bankOf = (id: string) => fnv(id) % 2;

export interface ConsortiumResult {
  isolated: RunMetrics;
  shared: RunMetrics;
  central: RunMetrics;
  sharedHashesPublished: number;
}

export function runConsortium(seed: number, hours = 3): ConsortiumResult {
  const K = DEFAULT_KNOBS;
  const sim = new Simulator({ seed, attackProb: K.sim.attack_prob_per_step, users: K.sim.users, merchants: K.sim.merchants, others: K.sim.others, rate: K.sim.rate_per_s });
  const ctx = simCtx(sim);
  const logs = [new TxLog(), new TxLog()];
  const central = new TxLog();
  const ctxB = [0, 1].map((b) => ({ firstSeen: ctx.firstSeen, kind: (id: string) => (bankOf(id) === b ? ctx.kind(id) : ("merchant" as const)) }));
  const key = "epoch-key-" + seed; // per-epoch shared secret (simulated key agreement)
  const hcache = new Map<string, string>();
  const H = (id: string) => hcache.get(id) ?? (hcache.set(id, createHmac("sha256", key).update(id).digest("hex").slice(0, 16)), hcache.get(id)!);
  const push = (txs: ReturnType<Simulator["step"]>) => {
    central.push(txs);
    for (const t of txs) {
      const a = bankOf(t.s);
      const b = bankOf(t.r);
      logs[a].push([t]);
      if (b !== a) logs[b].push([t]);
    }
  };
  for (let i = 0; i < 80; i++) push(sim.step());
  const evalStart = sim.t;
  const steps = Math.round((hours * 3600) / 45);
  const isolated = new Map<string, number>();
  const shared = new Map<string, number>();
  const cen = new Map<string, number>();
  const published: Map<string, number>[] = [new Map(), new Map()];
  let nPub = 0;
  for (let c = 0; c < steps; c++) {
    if (c === steps - 40) sim.cfg.attackProb = 0;
    push(sim.step());
    const t = sim.t;
    const dc = detectCycle(central, t, ctx, K);
    for (const h of dc.primary) mark(cen, h.id, t);
    for (const h of dc.peripheral) mark(cen, h.id, t);
    for (let b = 0; b < 2; b++) {
      const d = detectCycle(logs[b], t, ctxB[b], K);
      for (const h of d.primary) {
        mark(isolated, h.id, t);
        mark(shared, h.id, t);
        const wd = d.windows.scales[h.scaleIdx].wd;
        const x = wd.X[wd.index.get(h.id)!];
        if (x && x[0] >= 3 && x[1] >= 3) {
          const hh = H(h.id);
          if (!published[b].has(hh)) nPub++;
          published[b].set(hh, t);
        }
      }
      for (const h of d.peripheral) {
        mark(isolated, h.id, t);
        mark(shared, h.id, t);
      }
      // consume hashes published by the other bank in the last 60 minutes
      const other = published[1 - b];
      for (const [hh, tt] of other) if (t - tt > 3600) other.delete(hh);
      if (other.size) {
        const perAcct = new Map<string, { n: number; cps: Set<string> }>();
        for (const tx of logs[b].window(t, 60)) {
          for (const [me, cp] of [[tx.s, tx.r], [tx.r, tx.s]] as const) {
            if (bankOf(me) !== b || bankOf(cp) === b || ctx.kind(me) === "merchant") continue;
            let e = perAcct.get(me);
            if (!e) perAcct.set(me, (e = { n: 0, cps: new Set() }));
            e.n++;
            if (other.has(H(cp))) e.cps.add(cp);
          }
        }
        for (const [me, e] of perAcct) {
          if (e.cps.size === 0) continue;
          if ((e.n <= 2 && e.cps.size >= 1) || e.cps.size >= 2) mark(shared, me, t);
        }
      }
    }
  }
  const attacks = [...sim.attacks.values()].filter((a) => a.start >= evalStart);
  const run: SeedRun = { seed, hours, evalStart, attacks, truth: sim.accountTruth, ledgers: {}, rows: [], cycleMs: [], conds: [] };
  return { isolated: metricsFor(run, isolated), shared: metricsFor(run, shared), central: metricsFor(run, cen), sharedHashesPublished: nPub };
}
