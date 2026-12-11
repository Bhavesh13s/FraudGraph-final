// Deterministic UPI-style transaction simulator + parameterised mule-ring attack library.
// This is the ONLY synthetic component. Ground-truth tags live on Tx.attackId/attackType/role and
// are read only by the evaluation harness and the lab, never by detectors.
import { Rng, type Kind, type Role, type Tx } from "./core";

export const ATTACK_TYPES = [
  "standard",
  "slow_drip",
  "straddle_15",
  "straddle_60",
  "diluted_hub",
  "minimal_ring",
  "layering_chain",
  "structuring",
  "dormant_awakening",
] as const;
export type AttackType = (typeof ATTACK_TYPES)[number];

export interface AttackParams {
  n: number; // senders
  m: number; // receivers
  amtLo: number;
  amtHi: number;
  fanInSpread: number; // seconds
  gap: number; // seconds between last fan-in and start of dispersal
  fanOutSpread: number;
  retain: number; // fraction the hub keeps
  coMules: number; // dilution across co-mules
  dormantDays: number; // hub dormancy before awakening
  chain: number; // layering depth
  jitter: number; // 0..1 timing jitter
  noise: number; // benign txs per minute made by the hub during the attack
}

export interface AttackMeta {
  id: number;
  type: string;
  start: number;
  firstFanIn: number;
  lastFanIn: number;
  lastFanOut: number;
  hubs: string[];
  accounts: Record<string, Role>;
  params: AttackParams;
}

export interface AcctInfo {
  kind: Kind;
  firstSeen: number;
  last: number;
}

const BASE: AttackParams = {
  n: 9,
  m: 9,
  amtLo: 44000,
  amtHi: 49900,
  fanInSpread: 150,
  gap: 60,
  fanOutSpread: 220,
  retain: 0.1,
  coMules: 1,
  dormantDays: 0,
  chain: 0,
  jitter: 0,
  noise: 0,
};

export function presetParams(type: string, rng: Rng): AttackParams {
  const p: AttackParams = { ...BASE, n: rng.int(8, 10), m: rng.int(8, 10), fanInSpread: rng.range(120, 180), gap: rng.range(30, 120), fanOutSpread: rng.range(120, 300) };
  switch (type) {
    case "slow_drip":
      return { ...p, fanInSpread: rng.range(720, 900), fanOutSpread: rng.range(600, 900), gap: rng.range(120, 240) };
    case "straddle_15":
      return { ...p, fanInSpread: 600, gap: 480, fanOutSpread: 600 };
    case "straddle_60":
      return { ...p, fanInSpread: 180, gap: 1500, fanOutSpread: 600, noise: 1 };
    case "diluted_hub":
      return { ...p, coMules: rng.int(2, 4), n: rng.int(10, 12) };
    case "minimal_ring":
      return { ...p, n: 4, m: 4 };
    case "layering_chain":
      return { ...p, chain: rng.int(2, 4) };
    case "structuring":
      return { ...p, amtLo: 9000, amtHi: 9900, n: rng.int(14, 18), m: rng.int(10, 12) };
    case "dormant_awakening":
      return { ...p, dormantDays: rng.range(60, 180) };
    default:
      return p;
  }
}

const NAMES = ["aarav", "meera", "rohan", "isha", "kabir", "ananya", "vikram", "diya", "arjun", "sneha", "neha", "karan", "pooja", "rahul", "priya", "amit", "sana", "yash", "tara", "dev", "nisha", "ravi", "kavya", "imran", "lata", "om", "zoya", "farhan", "gita", "harsh", "juhi", "manav", "nikhil", "ria", "sahil", "tanvi", "uday", "vani", "wasim", "zara"];
const BANKS = ["okaxis", "ybl", "paytm", "oksbi", "ibl", "axl", "okhdfcbank"];
const SHOPS = ["chaiwala", "kiranastore", "metro-cab", "freshmart", "pharmaplus", "bookbarn", "snackbox", "fuelpoint", "recharge-hub", "tiffinco", "salonpro", "gadgetcorner"];

const IST = 5.5 * 3600;
export function rhythm(t: number): number {
  const h = (((t + IST) / 3600) % 24 + 24) % 24;
  if (h < 6 || h > 22) return 0.3;
  return 0.35 + 0.65 * Math.max(0, Math.sin((Math.PI * (h - 6)) / 16));
}

export interface SimConfig {
  seed: number;
  users: number;
  merchants: number;
  others: number;
  rate: number;
  attackProb: number;
  stepSec: number;
  startT: number;
  attackMix?: Partial<Record<string, number>> | null;
}

export const DEFAULT_MIX: Record<string, number> = { standard: 1 };

export class Simulator {
  rng: Rng;
  cfg: SimConfig;
  t: number;
  txCounter = 0;
  attackCounter = 0;
  nameCounter = 0;
  accounts = new Map<string, AcctInfo>();
  users: string[] = [];
  merchants: string[] = [];
  others: string[] = [];
  contacts = new Map<string, string[]>();
  fav = new Map<string, string[]>();
  userCum: number[] = [];
  merchCum: number[] = [];
  pending: Tx[] = [];
  attacks = new Map<number, AttackMeta>();
  accountTruth = new Map<string, { attackId: number; role: Role }>();
  attackIdOffset = 0;

  constructor(cfg: Partial<SimConfig> & { seed: number }) {
    this.cfg = {
      users: 800,
      merchants: 40,
      others: 20,
      rate: 0.7,
      attackProb: 0.02,
      stepSec: 45,
      startT: 1_760_000_000 - (1_760_000_000 % 86400) + 4.5 * 3600, // 10:00 IST on some day
      attackMix: null,
      ...cfg,
    };
    this.rng = new Rng(this.cfg.seed);
    this.t = this.cfg.startT;
    this.bootstrapPopulation();
  }

  private handle(prefix?: string): string {
    const i = ++this.nameCounter;
    const base = prefix ?? this.rng.pick(NAMES);
    return `${base}.${i}@${this.rng.pick(BANKS)}`;
  }

  newAccount(kind: Kind, firstSeen: number, last?: number, prefix?: string): string {
    const id = this.handle(prefix);
    this.accounts.set(id, { kind, firstSeen, last: last ?? firstSeen });
    return id;
  }

  private bootstrapPopulation() {
    const { users, merchants, others } = this.cfg;
    const t0 = this.t;
    for (let i = 0; i < users; i++) {
      const ageDays = Math.min(1500, this.rng.lognormal(Math.log(220), 0.9));
      const id = this.newAccount("user", t0 - ageDays * 86400, t0 - this.rng.range(0, 12 * 3600));
      this.users.push(id);
    }
    for (let i = 0; i < merchants; i++) {
      this.merchants.push(this.newAccount("merchant", t0 - this.rng.range(200, 1500) * 86400, t0 - 600, this.rng.pick(SHOPS)));
    }
    for (let i = 0; i < others; i++) {
      this.others.push(this.newAccount("other", t0 - this.rng.range(300, 2000) * 86400, t0 - 3600, "payroll"));
    }
    let c = 0;
    this.userCum = this.users.map(() => (c += this.rng.lognormal(0, 0.8)));
    c = 0;
    this.merchCum = this.merchants.map((_, i) => (c += 1 / Math.pow(i + 1, 0.8)));
    for (const u of this.users) {
      this.contacts.set(u, Array.from({ length: this.rng.int(2, 6) }, () => this.pickUser()));
      this.fav.set(u, Array.from({ length: this.rng.int(2, 4) }, () => this.pickMerchant()));
    }
  }

  private pickCum(cum: number[]): number {
    const x = this.rng.next() * cum[cum.length - 1];
    let lo = 0;
    let hi = cum.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] < x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  private pickUser(): string {
    return this.users[this.pickCum(this.userCum)];
  }
  private pickMerchant(): string {
    return this.merchants[this.pickCum(this.merchCum)];
  }

  info(id: string): AcctInfo | undefined {
    return this.accounts.get(id);
  }

  private bgTx(t: number): Tx {
    const x = this.rng.next();
    let s: string;
    let r: string;
    let amt: number;
    if (x < 0.55) {
      s = this.pickUser();
      r = this.rng.chance(0.8) ? this.rng.pick(this.fav.get(s)!) : this.pickMerchant();
      amt = this.rng.lognormal(Math.log(420), 1.0);
    } else if (x < 0.85) {
      s = this.pickUser();
      r = this.rng.chance(0.85) ? this.rng.pick(this.contacts.get(s)!) : this.pickUser();
      amt = this.rng.lognormal(Math.log(1500), 1.2);
    } else if (x < 0.95) {
      s = this.rng.chance(0.5) ? this.rng.pick(this.others) : this.pickMerchant();
      r = this.pickUser();
      amt = this.rng.lognormal(Math.log(6000), 1.0);
    } else {
      s = this.pickUser();
      r = this.pickUser();
      amt = this.rng.lognormal(Math.log(900), 1.1);
    }
    while (s === r) r = this.pickUser();
    amt = Math.max(1, Math.min(190000, Math.round(amt)));
    return { id: 0, s, r, amt, t, sPrev: 0, rPrev: 0 };
  }

  private pickType(): string {
    const mix = this.cfg.attackMix ?? DEFAULT_MIX;
    const entries = Object.entries(mix).filter(([, w]) => (w ?? 0) > 0) as [string, number][];
    const total = entries.reduce((a, [, w]) => a + w, 0);
    let x = this.rng.next() * total;
    for (const [k, w] of entries) {
      x -= w;
      if (x <= 0) return k;
    }
    return entries[0][0];
  }

  /** Inject one attack starting at `start`. Its future transactions are queued and emitted when due. */
  launch(type: string, start: number, override?: Partial<AttackParams>): AttackMeta {
    const rng = this.rng;
    const p: AttackParams = { ...presetParams(type, rng), ...override };
    const id = this.attackIdOffset + ++this.attackCounter;
    const jit = (x: number) => x * (1 + p.jitter * (rng.next() * 2 - 1));
    const accounts: Record<string, Role> = {};
    const txs: Tx[] = [];
    const tag = (role: Role) => ({ attackId: id, attackType: type, role });
    const mk = (s: string, r: string, amt: number, t: number, role: Role) => txs.push({ id: 0, s, r, amt: Math.round(amt), t, sPrev: 0, rPrev: 0, ...tag(role) });

    const k = Math.max(1, Math.round(p.coMules));
    const hubs: string[] = [];
    for (let i = 0; i < k; i++) {
      const dormant = p.dormantDays > 0;
      const h = this.newAccount(
        "user",
        dormant ? start - (p.dormantDays + rng.range(200, 500)) * 86400 : start - rng.range(0.1, 10) * 86400,
        dormant ? start - p.dormantDays * 86400 : undefined,
      );
      hubs.push(h);
      accounts[h] = "hub";
    }
    const senders: string[] = [];
    for (let i = 0; i < p.n; i++) {
      let s: string;
      if (rng.chance(0.5)) s = this.users[rng.int(0, this.users.length - 1)];
      else s = this.newAccount("user", start - rng.range(0, 5) * 86400);
      senders.push(s);
      if (!accounts[s]) accounts[s] = "fan_in";
    }
    const inflow = new Array<number>(k).fill(0);
    let firstFanIn = Infinity;
    let lastFanIn = 0;
    senders.forEach((s, i) => {
      const t = start + rng.next() * jit(p.fanInSpread);
      const amt = rng.range(p.amtLo, p.amtHi);
      mk(s, hubs[i % k], amt, t, "fan_in");
      inflow[i % k] += Math.round(amt);
      firstFanIn = Math.min(firstFanIn, t);
      lastFanIn = Math.max(lastFanIn, t);
    });

    let sources = hubs.slice();
    let avail = inflow.map((x) => x * (1 - p.retain));
    let outStart = lastFanIn + jit(p.gap);
    for (let d = 0; d < Math.round(p.chain); d++) {
      const next: string[] = [];
      const nextAvail: number[] = [];
      sources.forEach((h, i) => {
        const c = this.newAccount("user", start - rng.range(0, 3) * 86400);
        accounts[c] = "hub";
        mk(h, c, avail[i] * 0.98, outStart + rng.range(40, 100), "hub");
        next.push(c);
        nextAvail.push(avail[i] * 0.98);
      });
      outStart += 100;
      sources = next;
      avail = nextAvail;
    }
    const receivers: string[] = [];
    for (let j = 0; j < p.m; j++) {
      const rc = this.newAccount("user", start - rng.range(0, 3) * 86400);
      receivers.push(rc);
      accounts[rc] = "fan_out";
    }
    let lastFanOut = outStart;
    receivers.forEach((rc, j) => {
      const payers = k >= 2 ? [j % k, (j + 1) % k] : [0];
      for (const pi of payers) {
        const share = (avail[pi] / (p.m * (k >= 2 ? 2 : 1))) * (k >= 2 ? 1 : 1) * rng.range(0.8, 1.2) * (k >= 2 ? 1 : 1);
        const t = outStart + rng.next() * jit(p.fanOutSpread);
        mk(sources[pi], rc, Math.max(1, share), t, "fan_out");
        lastFanOut = Math.max(lastFanOut, t);
      }
    });
    if (p.noise > 0) {
      const minutes = (lastFanOut - start) / 60;
      const cnt = Math.round(p.noise * minutes);
      for (let i = 0; i < cnt; i++) {
        txs.push({ id: 0, s: hubs[0], r: this.pickMerchant(), amt: Math.round(rng.lognormal(Math.log(350), 0.8)), t: start + rng.next() * (lastFanOut - start), sPrev: 0, rPrev: 0 });
      }
    }
    for (const t of txs) this.pending.push(t);
    this.pending.sort((a, b) => a.t - b.t);
    const meta: AttackMeta = { id, type, start, firstFanIn, lastFanIn, lastFanOut, hubs: Object.keys(accounts).filter((a) => accounts[a] === "hub"), accounts, params: p };
    this.attacks.set(id, meta);
    for (const [a, role] of Object.entries(accounts)) this.accountTruth.set(a, { attackId: id, role });
    return meta;
  }

  /** Advance one step; returns transactions in time order. */
  step(): Tx[] {
    const t0 = this.t;
    const t1 = t0 + this.cfg.stepSec;
    const out: Tx[] = [];
    const n = this.rng.poisson(this.cfg.rate * rhythm(t0) * this.cfg.stepSec);
    for (let i = 0; i < n; i++) out.push(this.bgTx(t0 + this.rng.next() * this.cfg.stepSec));
    if (this.cfg.attackProb > 0 && this.rng.chance(this.cfg.attackProb)) {
      this.launch(this.pickType(), t0 + this.rng.next() * this.cfg.stepSec);
    }
    while (this.pending.length && this.pending[0].t < t1) out.push(this.pending.shift()!);
    out.sort((a, b) => a.t - b.t);
    for (const tx of out) {
      tx.id = ++this.txCounter;
      let si = this.accounts.get(tx.s);
      if (!si) this.accounts.set(tx.s, (si = { kind: "user", firstSeen: tx.t, last: tx.t }));
      let ri = this.accounts.get(tx.r);
      if (!ri) this.accounts.set(tx.r, (ri = { kind: "user", firstSeen: tx.t, last: tx.t }));
      tx.sPrev = si.last;
      tx.rPrev = ri.last;
      si.last = tx.t;
      ri.last = tx.t;
    }
    this.t = t1;
    return out;
  }
}
