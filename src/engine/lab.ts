// Attack fuzzer + attacker-vs-detector self-play. The detector is NEVER modified by this loop:
// every discovered evasion is stored as a fixture awaiting a human decision (patch / known limitation / accept).
import { Rng, quantile } from "./core";
import type { Knobs } from "./detect";
import { runTrial } from "./harness";
import type { AttackParams } from "./sim";

type PKey = keyof AttackParams;
export const RANGES: Record<Exclude<PKey, "amtLo">, [number, number]> = {
  n: [3, 18],
  m: [2, 14],
  amtHi: [800, 49900],
  fanInSpread: [30, 3000],
  gap: [0, 3600],
  fanOutSpread: [30, 3000],
  retain: [0.02, 0.9],
  coMules: [1, 4],
  dormantDays: [0, 180],
  chain: [0, 4],
  jitter: [0, 0.8],
  noise: [0, 6],
};
const INTS = new Set(["n", "m", "coMules", "chain"]);
const KEYS = Object.keys(RANGES) as Exclude<PKey, "amtLo">[];

export interface FuzzTrial {
  params: AttackParams;
  detected: boolean;
  margin: number;
  phase: "random" | "guided";
  trialSeed: number;
}
export interface Fixture {
  id: string;
  params: AttackParams;
  trialSeed: number;
  margin: number;
  round: number;
  status: "pending_review" | "patch" | "known_limitation" | "accepted";
  note?: string;
}
export interface FuzzResult {
  trials: number;
  evasionRate: number;
  randomRate: number;
  guidedRate: number;
  regions: { param: string; all: [number, number]; evaders: [number, number] | null }[];
  fixtures: Fixture[];
  evaders: number;
}

const toParams = (v: Record<string, number>): AttackParams => ({
  n: Math.round(v.n),
  m: Math.round(v.m),
  amtLo: Math.round(v.amtHi * 0.88),
  amtHi: Math.round(v.amtHi),
  fanInSpread: v.fanInSpread,
  gap: v.gap,
  fanOutSpread: v.fanOutSpread,
  retain: v.retain,
  coMules: Math.round(v.coMules),
  dormantDays: v.dormantDays < 20 ? 0 : v.dormantDays,
  chain: Math.round(v.chain),
  jitter: v.jitter,
  noise: v.noise < 0.3 ? 0 : v.noise,
});
const fromParams = (p: AttackParams): Record<string, number> => ({ n: p.n, m: p.m, amtHi: p.amtHi, fanInSpread: p.fanInSpread, gap: p.gap, fanOutSpread: p.fanOutSpread, retain: p.retain, coMules: p.coMules, dormantDays: p.dormantDays, chain: p.chain, jitter: p.jitter, noise: p.noise });

export function replayTrial(params: AttackParams, trialSeed: number, knobs: Knobs): boolean {
  const r = runTrial(trialSeed, "standard", [{ name: "cur", knobs }], params, { stopOnDetect: true, every: 3, users: 400, rate: 0.5 });
  return r.detected["cur"];
}

export async function runFuzz(
  o: { budget: number; seed: number; knobs: Knobs; round?: number; seedFrom?: AttackParams[]; randomShare?: number },
  onProgress?: (done: number, total: number) => void | Promise<void>,
): Promise<FuzzResult> {
  const rng = new Rng(o.seed);
  const trials: FuzzTrial[] = [];
  const nRandom = Math.ceil(o.budget * (o.randomShare ?? 0.5));
  for (let i = 0; i < o.budget; i++) {
    let v: Record<string, number> = {};
    let phase: FuzzTrial["phase"] = "random";
    const elites = trials.slice().sort((a, b) => a.margin - b.margin).slice(0, Math.max(3, Math.ceil(trials.length * 0.25)));
    const memory = o.seedFrom && o.seedFrom.length ? o.seedFrom : null;
    if (i >= nRandom && (elites.length || memory)) {
      phase = "guided";
      const base = memory && (!elites.length || rng.chance(0.4)) ? fromParams(rng.pick(memory)) : fromParams(rng.pick(elites).params);
      for (const k of KEYS) {
        const [lo, hi] = RANGES[k];
        v[k] = Math.min(hi, Math.max(lo, base[k] + rng.normal() * 0.12 * (hi - lo)));
      }
    } else {
      for (const k of KEYS) {
        const [lo, hi] = RANGES[k];
        v[k] = rng.range(lo, hi);
      }
    }
    v = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, INTS.has(k) ? Math.round(x) : x]));
    const params = toParams(v);
    const trialSeed = rng.int(10, 1e8);
    const r = runTrial(trialSeed, "standard", [{ name: "cur", knobs: o.knobs }], params, { stopOnDetect: true, every: 3, users: 400, rate: 0.5 });
    trials.push({ params, detected: r.detected["cur"], margin: Number.isFinite(r.margin) ? r.margin : -5, phase, trialSeed });
    if (onProgress) await onProgress(i + 1, o.budget);
    await new Promise((res) => setImmediate(res));
  }
  const ev = trials.filter((t) => !t.detected);
  const rate = (a: FuzzTrial[]) => (a.length ? a.filter((t) => !t.detected).length / a.length : 0);
  const regions = KEYS.map((k) => {
    const all = trials.map((t) => (t.params as unknown as Record<string, number>)[k]);
    const evs = ev.map((t) => (t.params as unknown as Record<string, number>)[k]);
    return { param: k, all: [quantile(all, 0.1), quantile(all, 0.9)] as [number, number], evaders: evs.length >= 3 ? ([quantile(evs, 0.1), quantile(evs, 0.9)] as [number, number]) : null };
  });
  const fixtures: Fixture[] = ev
    .slice()
    .sort((a, b) => a.margin - b.margin)
    .slice(0, 12)
    .map((t, i) => ({ id: `E${o.seed}-${i + 1}`, params: t.params, trialSeed: t.trialSeed, margin: t.margin, round: o.round ?? 1, status: "pending_review" as const }));
  return { trials: trials.length, evasionRate: rate(trials), randomRate: rate(trials.filter((t) => t.phase === "random")), guidedRate: rate(trials.filter((t) => t.phase === "guided")), regions, fixtures, evaders: ev.length };
}

export interface SelfPlayResult {
  rounds: { round: number; evasionRate: number; evaders: number; trials: number; newFixtures: number }[];
  fixtures: Fixture[];
  note: string;
}
export async function runSelfPlay(
  o: { rounds: number; budgetPerRound: number; seed: number; knobs: Knobs },
  onProgress?: (done: number, total: number) => void | Promise<void>,
): Promise<SelfPlayResult> {
  const rounds: SelfPlayResult["rounds"] = [];
  const fixtures: Fixture[] = [];
  let memory: AttackParams[] = [];
  for (let r = 1; r <= o.rounds; r++) {
    const res = await runFuzz(
      { budget: o.budgetPerRound, seed: o.seed + r * 101, knobs: o.knobs, round: r, seedFrom: memory, randomShare: r === 1 ? 0.5 : 0.25 },
      onProgress ? (d) => onProgress((r - 1) * o.budgetPerRound + d, o.rounds * o.budgetPerRound) : undefined,
    );
    fixtures.push(...res.fixtures.map((f) => ({ ...f, id: `R${r}-${f.id}` })));
    memory = [...memory, ...res.fixtures.map((f) => f.params)].slice(-20);
    rounds.push({ round: r, evasionRate: res.evasionRate, evaders: res.evaders, trials: res.trials, newFixtures: res.fixtures.length });
  }
  return { rounds, fixtures, note: "Detector is held fixed across rounds. The attacker keeps a memory of earlier evasions. Rising evasion rate means the attacker is learning, not that the detector degraded." };
}
