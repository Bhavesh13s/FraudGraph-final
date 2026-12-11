// Live engine: runs the simulator stream, detection cycles, alert lifecycle, audit chain, calibration loop,
// learned signal and realtime fan-out inside the server process. State that matters is persisted in Postgres.
import { createHash } from "node:crypto";
import { and, count, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { accounts, alertEvents, alerts, calibrationState, labels, rings, settings, transactions } from "@/db/schema";
import { ensureDemoUsers } from "@/lib/auth";
import type { Tx } from "./core";
import { clamp } from "./core";
import { DEFAULT_KNOBS, explain, learnedVector, mergeKnobs, type DetectCtx, type Knobs } from "./detect";
import { auditPayload, canon } from "./audit";
import { groupedCV, predictGB, trainGB, type GBModel } from "./ml";
import { detectCycle, expandId, simCtx, TxLog, type CycleDetect } from "./pipeline";
import { Simulator } from "./sim";

export type AlertRow = typeof alerts.$inferSelect;
export type Status = "new" | "reviewing" | "confirmed" | "false_positive" | "auto_closed";
const OPEN: Status[] = ["new", "reviewing"];
const TIER: Record<string, number> = { low: 0, medium: 1, high: 2 };

export interface Msg {
  seq: number;
  type: string;
  t: number;
  payload: unknown;
}
export interface GNode {
  id: string;
  k: string;
  g: number | null;
  f: number | null;
  c: string | null;
  r: string | null;
  s: "primary" | "peripheral" | "watch" | "member" | "dust";
  a: number | null;
  st: string | null;
  in: number;
  out: number;
  role: "hub" | "fan_in" | "fan_out" | "other";
  age: number;
}
export interface GEdge {
  s: string;
  r: string;
  n: number;
  amt: number;
  t0: number;
  t1: number;
}
export interface GraphPayload {
  seq: number;
  t: number;
  nodes: GNode[];
  edges: GEdge[];
}
interface RingState {
  ringId: string;
  hub: string;
  members: Set<string>;
  risk: number;
  hubConc: number;
  firstT: number;
  lastT: number;
  evidenceCycle: number;
}
interface OpenAlert {
  id: number;
  ringId: string;
  status: Status;
  score: number;
  confidence: string;
  createdT: number;
  lastPersist: number;
  kind: string;
}
export interface CalibState {
  topShare: number;
  mode: "auto" | "manual";
  lastDir: number;
  streak: number;
  lastRate: number | null;
  nDecisions: number;
  history: { t: number; rate: number | null; share: number; dir: number; applied: boolean; note: string }[];
}
export interface LearnedState {
  active: boolean;
  reasons: string[];
  confirmed: number;
  falsePositive: number;
  distinctAccounts: number;
  cvAuc: number | null;
  trainedAt: string | null;
  weight: number;
}

const LIVE_MIX = { standard: 0.4, slow_drip: 0.15, minimal_ring: 0.1, layering_chain: 0.1, structuring: 0.1, dormant_awakening: 0.05, diluted_hub: 0.05, straddle_15: 0.05 };

export { canon, auditPayload };
const sha = (x: string) => createHash("sha256").update(x).digest("hex");

const fnvHash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};

class Engine {
  startPromise: Promise<void> | null = null;
  sim!: Simulator;
  log = new TxLog();
  ctx!: DetectCtx;
  overrides: Record<string, unknown> = {};
  knobs: Knobs = DEFAULT_KNOBS;
  runtime = { speed: 15, paused: false };
  cycle = 0;
  seq = 0;
  subs = new Set<(m: Msg) => void>();
  timer: ReturnType<typeof setTimeout> | null = null;
  running = false;
  ringCounter = 0;
  rings = new Map<string, RingState>();
  ringOfAccount = new Map<string, string>();
  open = new Map<string, OpenAlert>();
  suppress = new Map<string, number>();
  last: CycleDetect | null = null;
  graph: GraphPayload = { seq: 0, t: 0, nodes: [], edges: [] };
  graphJson = new Map<string, string>();
  edgeJson = new Map<string, string>();
  frames: { seq: number; t: number; nodes: [string, number | null, string | null, string][]; edges: [string, string, number, number][]; open: number }[] = [];
  history: Record<string, number>[] = [];
  calib: CalibState = { topShare: DEFAULT_KNOBS.fusion.top_share, mode: "auto", lastDir: 0, streak: 0, lastRate: null, nDecisions: 0, history: [] };
  learned: LearnedState = { active: false, reasons: ["not trained yet"], confirmed: 0, falsePositive: 0, distinctAccounts: 0, cvAuc: null, trainedAt: null, weight: 0 };
  model: GBModel | null = null;
  lastHash = "GENESIS";
  auditQ: Promise<unknown> = Promise.resolve();
  knownAccounts = new Set<string>();
  statusCounts: Record<string, number> = {};
  cycleMs = 0;
  lastCond = 0;
  lastPop = 0;
  tps = 0;
  boot = 1;
  cyclesRun = 0;

  start(): Promise<void> {
    if (!this.startPromise) this.startPromise = this.init().catch((e) => {
      this.startPromise = null;
      throw e;
    });
    return this.startPromise;
  }

  private async getSetting<T>(key: string): Promise<T | null> {
    const r = await db.select().from(settings).where(eq(settings.key, key));
    return r[0] ? (r[0].value as T) : null;
  }
  private async setSetting(key: string, value: unknown) {
    await db.insert(settings).values({ key, value: value as never }).onConflictDoUpdate({ target: settings.key, set: { value: value as never, updatedAt: new Date() } });
  }

  private applyKnobs() {
    this.knobs = mergeKnobs(DEFAULT_KNOBS, this.overrides);
  }

  private async init() {
    await ensureDemoUsers();
    this.overrides = (await this.getSetting<Record<string, unknown>>("knob_overrides")) ?? {};
    this.applyKnobs();
    this.runtime = (await this.getSetting<typeof this.runtime>("runtime")) ?? this.runtime;
    const boot = ((await this.getSetting<number>("sim_boot")) ?? 0) + 1;
    this.boot = boot;
    await this.setSetting("sim_boot", boot);
    const clock = (await this.getSetting<number>("sim_clock")) ?? Date.now() / 1000;
    this.ringCounter = (await this.getSetting<number>("ring_counter")) ?? 0;
    const cal = await db.select().from(calibrationState).where(eq(calibrationState.id, 1));
    if (cal[0]) this.calib = cal[0].state as CalibState;
    else {
      await db.insert(calibrationState).values({ id: 1, state: this.calib as never });
    }
    const lastEv = await db.select().from(alertEvents).orderBy(desc(alertEvents.id)).limit(1);
    if (lastEv[0]) this.lastHash = lastEv[0].hash;
    const openRows = await db.select().from(alerts).where(inArray(alerts.status, OPEN));
    for (const a of openRows) this.open.set(a.account, { id: a.id, ringId: a.ringId, status: a.status as Status, score: a.score, confidence: a.confidence, createdT: a.createdT, lastPersist: 0, kind: a.kind });
    const ringRows = await db.select().from(rings);
    for (const r of ringRows.slice(-300)) this.rings.set(r.ringId, { ringId: r.ringId, hub: r.hub, members: new Set(r.members as string[]), risk: r.risk, hubConc: r.hubConc, firstT: r.firstT, lastT: r.lastT, evidenceCycle: -99 });
    for (const r of this.rings.values()) for (const m of r.members) this.ringOfAccount.set(m, r.ringId);
    const maxTx = await db.select({ m: sql<number>`coalesce(max(${transactions.id}),0)` }).from(transactions);
    const maxAtk = await db.select({ m: sql<number>`coalesce(max(${transactions.attackId}),0)` }).from(transactions);
    const warmSteps = 82;
    this.sim = new Simulator({
      seed: 20260 + boot,
      startT: clock - warmSteps * 45,
      attackProb: this.knobs.sim.attack_prob_per_step,
      attackMix: LIVE_MIX,
      users: this.knobs.sim.users,
      merchants: this.knobs.sim.merchants,
      others: this.knobs.sim.others,
      rate: this.knobs.sim.rate_per_s,
    });
    this.sim.nameCounter = boot * 1_000_000;
    this.sim.txCounter = Number(maxTx[0].m) + 1000;
    this.sim.attackIdOffset = Number(maxAtk[0].m) + 100;
    this.ctx = simCtx(this.sim);
    for (let i = 0; i < warmSteps; i++) {
      if (i === 62) this.sim.launch("standard", this.sim.t + 10); // scenario seed so the first minutes are not empty
      this.log.push(this.sim.step());
    }
    await this.retrain();
    await this.refreshCounts();
    this.schedule();
  }

  private schedule() {
    if (this.timer) clearTimeout(this.timer);
    const ms = Math.max(250, (this.knobs.detection_interval_s / this.runtime.speed) * 1000);
    this.timer = setTimeout(async () => {
      if (!this.running && !this.runtime.paused) {
        this.running = true;
        try {
          await this.tick();
        } catch (e) {
          console.error(JSON.stringify({ level: "error", msg: "tick failed", err: e instanceof Error ? e.message : String(e) }));
        }
        this.running = false;
      }
      this.schedule();
    }, ms);
    this.timer.unref?.();
  }

  subscribe(fn: (m: Msg) => void): () => void {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }
  emit(type: string, payload: unknown) {
    const m: Msg = { seq: ++this.seq, type, t: this.sim?.t ?? 0, payload };
    for (const s of this.subs) {
      try {
        s(m);
      } catch {
        /* subscriber gone */
      }
    }
  }

  // ---------------- audit chain ----------------
  audit(e: { alertId: number | null; ringId: string | null; event: string; from?: string | null; to?: string | null; actor?: string; detail?: unknown; t: number }) {
    const ev = { alertId: e.alertId, ringId: e.ringId, event: e.event, from: e.from ?? null, to: e.to ?? null, actor: e.actor ?? "system", detail: e.detail ?? null, t: Math.round(e.t * 1000) / 1000 };
    const p = this.auditQ.then(async () => {
      const prev = this.lastHash;
      const hash = sha(prev + auditPayload(ev));
      await db.insert(alertEvents).values({ alertId: ev.alertId, ringId: ev.ringId, event: ev.event, fromStatus: ev.from, toStatus: ev.to, actor: ev.actor, detail: ev.detail as never, t: ev.t, prevHash: prev, hash });
      this.lastHash = hash;
    });
    this.auditQ = p.catch(() => undefined);
    return p;
  }

  // ---------------- tick ----------------
  get effectiveTopShare() {
    return this.calib.topShare;
  }

  private learnedOpts() {
    if (this.knobs.flags.learned_signal && this.learned.active && this.model) {
      const m = this.model;
      return { learnedFn: (x: number[], rr: number) => predictGB(m, learnedVector(x, rr)), wLearned: this.learned.weight };
    }
    return {};
  }

  async tick() {
    const t0 = performance.now();
    const txs = this.sim.step();
    this.log.push(txs);
    const t = this.sim.t;
    this.cycle++;
    this.cyclesRun++;
    this.tps = txs.length / this.knobs.detection_interval_s;
    await this.persistTx(txs);
    const det = detectCycle(this.log, t, this.ctx, this.knobs, { topShare: this.effectiveTopShare, ...this.learnedOpts() });
    this.last = det;
    this.cycleMs = performance.now() - t0;
    const sc = det.scores.find((s) => s);
    this.lastCond = sc ? Math.max(...det.scores.filter((s) => s).map((s) => s!.cond)) : 0;
    this.lastPop = det.scores[det.scores.length - 1]?.rows.length ?? 0;
    await this.processAlerts(det);
    await this.autoClose(t);
    if (this.cycle % this.knobs.calibration.every_n_cycles === 0) await this.calibrate(t);
    if (this.cycle % 3 === 0) await this.refreshCounts();
    this.buildGraph(det);
    this.history.push({ t, cycle: this.cycle, open: this.open.size, tps: this.tps, cycleMs: this.cycleMs, flagged: det.primary.length + det.peripheral.length, cond: this.lastCond, topShare: this.effectiveTopShare * 100, pop: this.lastPop });
    if (this.history.length > 240) this.history.shift();
    this.log.prune(t - 75 * 60);
    this.emit("tx_batch", { count: txs.length, tps: this.tps, sample: txs.slice(0, 6).map((x) => ({ id: x.id, s: x.s, r: x.r, amt: x.amt, t: x.t })) });
    this.emit("metrics", this.metrics());
    if (this.cycle % 20 === 0) {
      await this.setSetting("sim_clock", t);
      await db.delete(transactions).where(sql`${transactions.ts} < ${t - 8 * 3600}`);
    }
  }

  private async persistTx(txs: Tx[]) {
    if (!txs.length) return;
    const fresh: { id: string; firstSeen: number; kind: string }[] = [];
    for (const x of txs) for (const id of [x.s, x.r]) {
      if (!this.knownAccounts.has(id)) {
        this.knownAccounts.add(id);
        const info = this.sim.info(id);
        fresh.push({ id, firstSeen: info?.firstSeen ?? x.t, kind: info?.kind ?? "user" });
      }
    }
    if (fresh.length) await db.insert(accounts).values(fresh).onConflictDoNothing();
    await db.insert(transactions).values(txs.map((x) => ({ id: x.id, sender: x.s, receiver: x.r, amount: x.amt, ts: x.t, attackId: x.attackId ?? null, attackType: x.attackType ?? null, role: x.role ?? null }))).onConflictDoNothing();
  }

  // ---------------- alerts ----------------
  private resolveRing(members: string[], hub: string, risk: number, hubConc: number, t: number): RingState {
    let best: RingState | null = null;
    let bestOv = 0;
    const set = new Set(members);
    for (const r of this.rings.values()) {
      let ov = 0;
      for (const m of set) if (r.members.has(m)) ov++;
      const frac = ov / Math.max(1, Math.min(set.size, r.members.size));
      const hubMatch = r.members.has(hub) && members.length <= 3;
      if ((ov >= 2 && frac >= 0.3) || hubMatch || (r.hub === hub && ov >= 1)) {
        if (ov >= bestOv) {
          best = r;
          bestOv = ov;
        }
      }
    }
    if (!best) {
      this.ringCounter++;
      best = { ringId: `R-${String(this.ringCounter).padStart(4, "0")}`, hub, members: new Set(), risk, hubConc, firstT: t, lastT: t, evidenceCycle: -99 };
      this.rings.set(best.ringId, best);
      void this.setSetting("ring_counter", this.ringCounter);
    }
    for (const m of members) if (best.members.size < 150) {
      best.members.add(m);
      this.ringOfAccount.set(m, best.ringId);
    }
    if (members.length > 1 && risk >= best.risk * 0.7) best.hub = hub;
    best.risk = Math.max(risk, best.risk * 0.9);
    best.hubConc = hubConc;
    best.lastT = t;
    return best;
  }

  private async processAlerts(det: CycleDetect) {
    const t = det.t;
    const touched = new Set<string>();
    const fusedOf = new Map<string, number>();
    const ringOf = new Map<string, string>();
    for (const h of det.primary) {
      const wd = det.windows.scales[h.scaleIdx].wd;
      const sr = det.scores[h.scaleIdx]!;
      const ex = explain(wd, sr, h.pos, this.knobs);
      const node = sr.rows[h.pos];
      const ci = wd.communities.get(wd.comm[node]);
      const memberIds = ci ? ci.members.map((m) => wd.ids[m]) : [h.id];
      const hubId = ci ? wd.ids[ci.hub] : h.id;
      const ring = this.resolveRing(memberIds.flatMap((m) => expandId(m, det.windows.groups)), hubId, ci?.risk ?? 0, ci?.hubConc ?? 0, t);
      touched.add(ring.ringId);
      const vec = learnedVector(wd.X[node]!, wd.ringRisk[node]);
      for (const acct of expandId(h.id, det.windows.groups)) {
        fusedOf.set(acct, ex.fused);
        ringOf.set(acct, ring.ringId);
        await this.upsertAlert({ account: acct, kind: "primary", ringId: ring.ringId, score: ex.fused, gdi: ex.gdi, ringRisk: wd.ringRisk[node], scale: h.scale, confidence: ex.confidence, hubId: ring.hub, explanation: { ...ex, scales: h.scales, peripheral: false }, vec, t });
      }
    }
    for (const p of det.peripheral) {
      const rid = ringOf.get(p.hubId) ?? this.ringOfAccount.get(p.hubId);
      if (!rid) continue;
      const ring = this.rings.get(rid);
      if (ring) {
        ring.members.add(p.id);
        this.ringOfAccount.set(p.id, rid);
        touched.add(rid);
      }
      const base = fusedOf.get(p.hubId) ?? 3;
      const explanation = {
        peripheral: true,
        leg: p.leg,
        hubId: p.hubId,
        confidence: "low",
        narrative: `${p.id} has ${p.leg === "fan_in_sender" ? "only sent funds into" : "only received funds from"} flagged hub ${p.hubId} in the last ${p.scale} minutes. This is association with a flagged hub, not independent evidence: the account has too little history to be scored on its own.`,
        counterfactual: { sentence: `Would not be flagged if hub ${p.hubId} were not selected, or if this account had any activity outside the hub.` },
      };
      await this.upsertAlert({ account: p.id, kind: "peripheral_structural", ringId: rid, score: base * this.knobs.cascade.score_factor, gdi: null, ringRisk: null, scale: p.scale, confidence: "low", hubId: p.hubId, explanation, vec: null, t });
    }
    // refresh ring evidence for touched rings
    const w60 = this.log.window(t, 60);
    for (const rid of touched) {
      const ring = this.rings.get(rid);
      if (!ring || this.cycle - ring.evidenceCycle < 4) continue;
      ring.evidenceCycle = this.cycle;
      const mem = ring.members;
      const edges = new Map<string, { s: string; r: string; n: number; amt: number; t0: number; t1: number }>();
      const txl: { t: number; s: string; r: string; amt: number }[] = [];
      for (const x of w60) {
        if (!mem.has(x.s) || !mem.has(x.r)) continue;
        const k = `${x.s}>${x.r}`;
        const e = edges.get(k) ?? { s: x.s, r: x.r, n: 0, amt: 0, t0: x.t, t1: x.t };
        e.n++;
        e.amt += x.amt;
        e.t1 = x.t;
        edges.set(k, e);
        if (txl.length < 400) txl.push({ t: x.t, s: x.s, r: x.r, amt: x.amt });
      }
      const snap = { edges: [...edges.values()], txs: txl, window: 60, t };
      await db.insert(rings).values({ ringId: rid, hub: ring.hub, members: [...mem] as never, size: mem.size, risk: ring.risk, hubConc: ring.hubConc, firstT: ring.firstT, lastT: ring.lastT, snapshot: snap as never }).onConflictDoUpdate({ target: rings.ringId, set: { hub: ring.hub, members: [...mem] as never, size: mem.size, risk: ring.risk, hubConc: ring.hubConc, lastT: ring.lastT, snapshot: snap as never } });
    }
  }

  private async upsertAlert(c: { account: string; kind: string; ringId: string; score: number; gdi: number | null; ringRisk: number | null; scale: number; confidence: string; hubId: string; explanation: unknown; vec: number[] | null; t: number }) {
    const ex = this.open.get(c.account);
    if (!ex) {
      if ((this.suppress.get(c.account) ?? 0) > c.t) return;
      const ins = await db.insert(alerts).values({ account: c.account, ringId: c.ringId, status: "new", kind: c.kind, confidence: c.confidence, score: c.score, gdi: c.gdi, ringRisk: c.ringRisk, scale: c.scale, hubId: c.hubId, createdT: c.t, updatedT: c.t, explanation: c.explanation as never, featureVec: c.vec as never }).returning();
      const row = ins[0];
      this.open.set(c.account, { id: row.id, ringId: c.ringId, status: "new", score: c.score, confidence: c.confidence, createdT: c.t, lastPersist: this.cycle, kind: c.kind });
      await this.audit({ alertId: row.id, ringId: c.ringId, event: "created", to: "new", t: c.t, detail: { kind: c.kind, score: Math.round(c.score * 1000) / 1000, confidence: c.confidence, scale: c.scale } });
      this.emit("alert_new", this.view(row));
      return;
    }
    const rise = ex.score > 0 ? (c.score - ex.score) / ex.score : 0;
    const tierUp = (TIER[c.confidence] ?? 0) > (TIER[ex.confidence] ?? 0);
    const escalate = rise > this.knobs.lifecycle.escalate_score_rise || tierUp;
    if (!escalate && this.cycle - ex.lastPersist < 6) return;
    const upd = await db.update(alerts).set({ score: c.score, gdi: c.gdi, ringRisk: c.ringRisk, confidence: tierUp || escalate ? c.confidence : ex.confidence, scale: c.scale, updatedT: c.t, explanation: c.explanation as never, featureVec: c.vec as never, ringId: ex.ringId, escalations: escalate ? sql`${alerts.escalations} + 1` : alerts.escalations }).where(eq(alerts.id, ex.id)).returning();
    ex.lastPersist = this.cycle;
    if (escalate) {
      await this.audit({ alertId: ex.id, ringId: ex.ringId, event: "escalated", t: c.t, detail: { from: Math.round(ex.score * 1000) / 1000, to: Math.round(c.score * 1000) / 1000, tier: c.confidence } });
      ex.score = c.score;
      ex.confidence = c.confidence;
      if (upd[0]) this.emit("alert_update", this.view(upd[0]));
    }
  }

  view(a: AlertRow) {
    return { id: a.id, account: a.account, ringId: a.ringId, status: a.status, kind: a.kind, confidence: a.confidence, score: a.score, gdi: a.gdi, ringRisk: a.ringRisk, scale: a.scale, hubId: a.hubId, createdT: a.createdT, updatedT: a.updatedT, escalations: a.escalations, reviewer: a.reviewer };
  }

  private async autoClose(t: number) {
    const limit = this.knobs.lifecycle.auto_close_minutes * 60;
    for (const [acct, o] of this.open) {
      if (o.status === "new" && t - o.createdT > limit) {
        const upd = await db.update(alerts).set({ status: "auto_closed", updatedT: t }).where(and(eq(alerts.id, o.id), eq(alerts.status, "new"))).returning();
        this.open.delete(acct);
        await this.audit({ alertId: o.id, ringId: o.ringId, event: "status_change", from: "new", to: "auto_closed", t, detail: { reason: `no analyst action for ${this.knobs.lifecycle.auto_close_minutes} min` } });
        if (upd[0]) this.emit("alert_update", this.view(upd[0]));
      }
    }
  }

  // ---------------- review actions (always human-initiated) ----------------
  async setStatus(id: number, to: Status, actor: string, source = "analyst"): Promise<AlertRow> {
    const rows = await db.select().from(alerts).where(eq(alerts.id, id));
    const a = rows[0];
    if (!a) throw new Error("not_found");
    const from = a.status as Status;
    if (!OPEN.includes(from)) throw new Error(`terminal:${from}`);
    if (to === from) return a;
    if (!(["reviewing", "confirmed", "false_positive"] as string[]).includes(to)) throw new Error("bad_transition");
    const t = this.sim?.t ?? Date.now() / 1000;
    const upd = await db.update(alerts).set({ status: to, reviewer: actor, updatedT: t }).where(eq(alerts.id, id)).returning();
    await this.audit({ alertId: id, ringId: a.ringId, event: "status_change", from, to, actor, t, detail: { source } });
    const o = this.open.get(a.account);
    if (to === "reviewing") {
      if (o) o.status = "reviewing";
    } else {
      this.open.delete(a.account);
      this.suppress.set(a.account, t + this.knobs.lifecycle.suppress_after_decision_minutes * 60);
      await db.insert(labels).values({ alertId: id, account: a.account, label: to, features: a.featureVec as never, gdi: a.gdi, ringRisk: a.ringRisk, fused: a.score, analyst: actor, source });
    }
    this.emit("alert_update", this.view(upd[0]));
    return upd[0];
  }

  async setRingStatus(ringId: string, to: Status, actor: string) {
    const rows = await db.select().from(alerts).where(and(eq(alerts.ringId, ringId), inArray(alerts.status, OPEN)));
    let changed = 0;
    for (const a of rows) {
      try {
        await this.setStatus(a.id, to, actor, "ring_cascade");
        changed++;
      } catch {
        /* skip terminal / invalid */
      }
    }
    await this.audit({ alertId: null, ringId, event: "ring_review", to, actor, t: this.sim?.t ?? 0, detail: { cascaded: changed, skipped: rows.length - changed } });
    if (to === "confirmed" || to === "false_positive") void this.retrain();
    return { changed, skipped: rows.length - changed };
  }

  /** Demo-only oracle: labels top open alerts using SIMULATOR ground truth. Admin-triggered, source='demo_oracle'. */
  async demoOracle(n: number, actor: string) {
    const rows = await db.select().from(alerts).where(and(eq(alerts.kind, "primary"), inArray(alerts.status, OPEN))).orderBy(desc(alerts.score)).limit(n);
    let done = 0;
    for (const a of rows) {
      const isMule = this.sim.accountTruth.has(a.account);
      try {
        await this.setStatus(a.id, isMule ? "confirmed" : "false_positive", actor, "demo_oracle");
        done++;
      } catch {
        /* ignore */
      }
    }
    await this.retrain();
    return { labelled: done };
  }

  // ---------------- learned signal ----------------
  async retrain() {
    const rows = await db.select().from(labels);
    const withX = rows.filter((r) => Array.isArray(r.features));
    const pos = withX.filter((r) => r.label === "confirmed");
    const neg = withX.filter((r) => r.label === "false_positive");
    const distinct = new Set(withX.map((r) => r.account)).size;
    const L = this.knobs.learned;
    const reasons: string[] = [];
    if (pos.length < L.min_labels_per_class) reasons.push(`needs ≥${L.min_labels_per_class} confirmed labels (have ${pos.length})`);
    if (neg.length < L.min_labels_per_class) reasons.push(`needs ≥${L.min_labels_per_class} false-positive labels (have ${neg.length})`);
    if (distinct < L.min_distinct_accounts) reasons.push(`needs ≥${L.min_distinct_accounts} distinct accounts (have ${distinct})`);
    let cvAuc: number | null = null;
    let model: GBModel | null = null;
    if (!reasons.length) {
      const X = withX.map((r) => r.features as number[]);
      const y = withX.map((r) => (r.label === "confirmed" ? 1 : 0));
      const cv = groupedCV(X, y, withX.map((r) => r.account), L.cv_folds);
      cvAuc = Number.isFinite(cv.auc) ? cv.auc : null;
      if (cvAuc === null || cvAuc < L.min_cv_auc) reasons.push(`account-grouped CV AUC ${cvAuc === null ? "n/a" : cvAuc.toFixed(2)} does not beat the trivial baseline by the required margin (gate ${L.min_cv_auc})`);
      else model = trainGB(X, y, { rounds: 40 });
    }
    this.model = model;
    const weight = model && cvAuc ? this.knobs.fusion.learned_weight_cap * clamp((cvAuc - 0.5) / 0.4, 0, 1) : 0;
    this.learned = { active: !!model, reasons, confirmed: pos.length, falsePositive: neg.length, distinctAccounts: distinct, cvAuc, trainedAt: new Date().toISOString(), weight };
    if (reasons.length) console.log(JSON.stringify({ level: "info", msg: "learned signal inactive", reasons }));
  }

  // ---------------- calibration loop ----------------
  private async calibrate(t: number) {
    const C = this.knobs.calibration;
    const recent = await db.select().from(labels).orderBy(desc(labels.id)).limit(20);
    const n = recent.length;
    const rate = n ? recent.filter((r) => r.label === "confirmed").length / n : null;
    let dir = 0;
    let applied = false;
    let note = "";
    if (this.calib.mode === "manual") note = "manual mode: calibration paused";
    else if (n < C.min_decisions || rate === null) note = `waiting for ≥${C.min_decisions} analyst decisions (have ${n})`;
    else {
      dir = rate < C.target_low ? -1 : rate > C.target_high ? 1 : 0;
      if (dir === 0) {
        this.calib.streak = 0;
        note = `confirmed-rate ${(rate * 100).toFixed(0)}% inside target band`;
      } else {
        this.calib.streak = dir === this.calib.lastDir ? this.calib.streak + 1 : 1;
        if (this.calib.streak >= C.damping_ticks) {
          const next = clamp(this.calib.topShare * 100 + dir * C.step_pp, C.auto_min_pct, C.auto_max_pct) / 100;
          applied = next !== this.calib.topShare;
          this.calib.topShare = next;
          note = `confirmed-rate ${(rate * 100).toFixed(0)}% → top share ${dir > 0 ? "+" : "−"}${C.step_pp}pp`;
        } else note = `confirmed-rate ${(rate * 100).toFixed(0)}% outside band, waiting for a second tick (damping)`;
      }
      this.calib.lastDir = dir;
    }
    this.calib.lastRate = rate;
    this.calib.nDecisions = n;
    const rec = { t, rate, share: this.calib.topShare * 100, dir, applied, note };
    this.calib.history = [...this.calib.history.slice(-59), rec];
    await db.update(calibrationState).set({ state: this.calib as never, updatedAt: new Date() }).where(eq(calibrationState.id, 1));
    this.emit("calibration_tick", rec);
  }

  async setCalibration(p: { topSharePct?: number; mode?: "auto" | "manual" }) {
    if (p.mode) this.calib.mode = p.mode;
    if (p.topSharePct !== undefined) {
      const K = this.knobs.calibration;
      const [lo, hi] = this.calib.mode === "manual" ? [K.manual_min_pct, K.manual_max_pct] : [K.auto_min_pct, K.auto_max_pct];
      this.calib.topShare = clamp(p.topSharePct, lo, hi) / 100;
    } else if (this.calib.mode === "auto") this.calib.topShare = clamp(this.calib.topShare * 100, this.knobs.calibration.auto_min_pct, this.knobs.calibration.auto_max_pct) / 100;
    await db.update(calibrationState).set({ state: this.calib as never, updatedAt: new Date() }).where(eq(calibrationState.id, 1));
  }

  async updateSettings(patch: { flags?: Record<string, boolean>; minGdi?: number; speed?: number; paused?: boolean; topSharePct?: number; mode?: "auto" | "manual" }) {
    const ov = { ...this.overrides } as { flags?: Record<string, boolean>; fusion?: { min_gdi?: number } };
    if (patch.flags) {
      const allowed = ["burst_features", "account_age_features", "flow_through_feature", "co_hub", "learned_signal"];
      ov.flags = { ...(ov.flags ?? {}) };
      for (const [k, v] of Object.entries(patch.flags)) if (allowed.includes(k) && typeof v === "boolean") ov.flags[k] = v;
    }
    if (patch.minGdi !== undefined) ov.fusion = { ...(ov.fusion ?? {}), min_gdi: clamp(Number(patch.minGdi), 0, 5) };
    this.overrides = ov;
    this.applyKnobs();
    await this.setSetting("knob_overrides", ov);
    if (patch.speed !== undefined) this.runtime.speed = clamp(Number(patch.speed), 1, 60);
    if (patch.paused !== undefined) this.runtime.paused = !!patch.paused;
    await this.setSetting("runtime", this.runtime);
    if (patch.topSharePct !== undefined || patch.mode) await this.setCalibration({ topSharePct: patch.topSharePct, mode: patch.mode });
    this.schedule();
  }

  // ---------------- metrics ----------------
  private async refreshCounts() {
    const r = await db.select({ status: alerts.status, n: count() }).from(alerts).groupBy(alerts.status);
    this.statusCounts = Object.fromEntries(r.map((x) => [x.status, Number(x.n)]));
  }
  metrics() {
    return {
      t: this.sim?.t ?? 0,
      cycle: this.cycle,
      tps: this.tps,
      cycleMs: this.cycleMs,
      population: this.lastPop,
      condition: this.lastCond,
      open: this.open.size,
      status: this.statusCounts,
      topShare: this.effectiveTopShare,
      calibMode: this.calib.mode,
      rings: this.rings.size,
      speed: this.runtime.speed,
      paused: this.runtime.paused,
      learned: { active: this.learned.active, reasons: this.learned.reasons },
      windows: this.knobs.windows_min,
    };
  }

  // ---------------- graph ----------------
  private buildGraph(det: CycleDetect) {
    const t = det.t;
    const si = det.windows.scales.length - 1;
    const wd = det.windows.scales[si].wd;
    const sr = det.scores[si];
    const flagged = new Map<string, "primary" | "peripheral">();
    for (const h of det.primary) for (const id of expandId(h.id, det.windows.groups)) flagged.set(id, "primary");
    for (const p of det.peripheral) if (!flagged.has(p.id)) flagged.set(p.id, "peripheral");
    for (const [acct, o] of this.open) if (!flagged.has(acct)) flagged.set(acct, o.kind === "primary" ? "primary" : "peripheral");
    const set = new Map<string, GNode["s"]>();
    for (const [id, s] of flagged) set.set(id, s);
    const ringIds = new Set<string>();
    for (const id of flagged.keys()) {
      const r = this.ringOfAccount.get(id);
      if (r) ringIds.add(r);
    }
    for (const rid of ringIds) {
      const ring = this.rings.get(rid);
      if (!ring) continue;
      let c = 0;
      for (const m of ring.members) {
        if (c++ > 45) break;
        if (!set.has(m)) set.set(m, "member");
      }
    }
    const scoreOf = new Map<string, { g: number; f: number; c: string }>();
    if (sr) {
      sr.rows.forEach((nd, k) => {
        const id = wd.ids[nd];
        scoreOf.set(id, { g: sr.gdi[k], f: sr.fused[k], c: sr.gdiPct[k] > 0.9 && sr.ringPct[k] > 0.9 ? "high" : sr.gdiPct[k] > 0.9 || sr.ringPct[k] > 0.9 ? "medium" : "low" });
      });
      let w = 0;
      for (const k of sr.order) {
        const id = wd.ids[sr.rows[k]];
        if (!set.has(id)) {
          set.set(id, "watch");
          if (++w >= 14) break;
        }
      }
    }
    let dust = 0;
    for (const nd of wd.eligible) {
      const id = wd.ids[nd];
      if (!set.has(id) && fnvHash(id) % 100 < 14 && dust < 70) {
        set.set(id, "dust");
        dust++;
      }
    }
    const w60 = this.log.window(t, 60);
    const edges = new Map<string, GEdge>();
    for (const x of w60) {
      if (!set.has(x.s) || !set.has(x.r)) continue;
      const k = `${x.s}>${x.r}`;
      const e = edges.get(k);
      if (e) {
        e.n++;
        e.amt += x.amt;
        e.t1 = x.t;
      } else edges.set(k, { s: x.s, r: x.r, n: 1, amt: x.amt, t0: x.t, t1: x.t });
    }
    const hubOf = (id: string) => this.rings.get(this.ringOfAccount.get(id) ?? "")?.hub;
    const toHub = new Set<string>();
    const fromHub = new Set<string>();
    for (const e of edges.values()) {
      if (hubOf(e.s) === e.r) toHub.add(e.s);
      if (hubOf(e.r) === e.s) fromHub.add(e.r);
    }
    const alertIdOf = (id: string) => this.open.get(id);
    const nodes: GNode[] = [];
    for (const [id, s] of set) {
      const idx = wd.index.get(id);
      const x = idx !== undefined ? wd.X[idx] : null;
      const sc = scoreOf.get(id);
      const ringId = this.ringOfAccount.get(id) ?? null;
      const o = alertIdOf(id);
      const isHub = ringId ? this.rings.get(ringId)?.hub === id : false;
      nodes.push({
        id,
        k: this.sim.info(id)?.kind ?? "user",
        g: sc ? Math.round(sc.g * 100) / 100 : null,
        f: sc ? Math.round(sc.f * 100) / 100 : null,
        c: o ? o.confidence : sc?.c ?? null,
        r: s === "dust" || s === "watch" ? null : ringId,
        s,
        a: o ? o.id : null,
        st: o ? o.status : null,
        in: idx !== undefined ? new Set(wd.evCp[idx].filter((_, i) => wd.evIn[idx][i])).size : 0,
        out: idx !== undefined ? new Set(wd.evCp[idx].filter((_, i) => !wd.evIn[idx][i])).size : 0,
        role: isHub ? "hub" : toHub.has(id) ? "fan_in" : fromHub.has(id) ? "fan_out" : "other",
        age: Math.round(x ? x[12] : Math.max(0, (t - this.ctx.firstSeen(id)) / 86400)),
      });
    }
    const gp: GraphPayload = { seq: this.seq + 1, t, nodes, edges: [...edges.values()] };
    // delta against previous snapshot
    const nj = new Map<string, string>();
    const upN: GNode[] = [];
    for (const n of nodes) {
      const j = JSON.stringify(n);
      nj.set(n.id, j);
      if (this.graphJson.get(n.id) !== j) upN.push(n);
    }
    const remN = [...this.graphJson.keys()].filter((k) => !nj.has(k));
    const ej = new Map<string, string>();
    const upE: GEdge[] = [];
    for (const e of gp.edges) {
      const k = `${e.s}>${e.r}`;
      const j = JSON.stringify(e);
      ej.set(k, j);
      if (this.edgeJson.get(k) !== j) upE.push(e);
    }
    const remE = [...this.edgeJson.keys()].filter((k) => !ej.has(k));
    this.graphJson = nj;
    this.edgeJson = ej;
    this.graph = gp;
    if (upN.length || remN.length || upE.length || remE.length) this.emit("graph_delta", { nodes: upN, removedNodes: remN, edges: upE, removedEdges: remE, t });
    const fl = nodes.filter((n) => n.s === "primary" || n.s === "peripheral");
    const flIds = new Set(fl.map((n) => n.id));
    this.frames.push({ seq: this.seq, t, nodes: fl.map((n) => [n.id, n.f, n.r, n.s]), edges: gp.edges.filter((e) => flIds.has(e.s) && flIds.has(e.r)).map((e) => [e.s, e.r, e.n, Math.round(e.amt)]), open: this.open.size });
    if (this.frames.length > 240) this.frames.shift();
  }
}

const g = globalThis as typeof globalThis & { __fgEngine?: Engine };
export function getEngine(): Engine {
  if (!g.__fgEngine) g.__fgEngine = new Engine();
  return g.__fgEngine;
}
export async function ensureEngine(): Promise<Engine> {
  const e = getEngine();
  await e.start();
  return e;
}
export type { Engine };
