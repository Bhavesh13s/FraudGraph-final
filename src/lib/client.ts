"use client";
import { useEffect, useRef } from "react";
import { create } from "zustand";
import type { GEdge, GNode } from "@/engine/live";

export type View = "radar" | "queue" | "lab" | "planner" | "governance";
export interface User {
  username: string;
  role: "analyst" | "admin";
}
export interface Metrics {
  t: number;
  cycle: number;
  tps: number;
  cycleMs: number;
  population: number;
  condition: number;
  open: number;
  status: Record<string, number>;
  topShare: number;
  calibMode: string;
  rings: number;
  speed: number;
  paused: boolean;
  learned: { active: boolean; reasons: string[] };
  windows: number[];
}
export interface Selection {
  ringId: string | null;
  account: string | null;
  alertId: number | null;
}
export interface AlertItem {
  id: number;
  account: string;
  ringId: string;
  status: string;
  kind: string;
  confidence: string;
  score: number;
  gdi: number | null;
  ringRisk: number | null;
  scale: number | null;
  hubId: string | null;
  createdT: number;
  updatedT: number;
  escalations: number;
  reviewer: string | null;
  narrative?: string | null;
  uncertainty?: number;
  modelP?: number | null;
}
export interface Frame {
  seq: number;
  t: number;
  nodes: [string, number | null, string | null, string][];
  edges: [string, string, number, number][];
  open: number;
}

interface Store {
  user: User | null;
  setUser: (u: User | null) => void;
  view: View;
  setView: (v: View) => void;
  nodes: Map<string, GNode>;
  edges: Map<string, GEdge>;
  graphT: number;
  metrics: Metrics | null;
  history: Record<string, number>[];
  alertsTick: number;
  feed: { id: number; kind: string; text: string; t: number }[];
  conn: "connecting" | "live" | "resyncing" | "offline";
  selection: Selection;
  select: (s: Partial<Selection> | null) => void;
  palette: boolean;
  setPalette: (b: boolean) => void;
  fuzz: { id: number; progress: number; kind: string; finished?: boolean } | null;
  txSample: { id: number; s: string; r: string; amt: number }[];
}

export const useStore = create<Store>((set) => ({
  user: null,
  setUser: (user) => set({ user }),
  view: "radar",
  setView: (view) => set({ view }),
  nodes: new Map(),
  edges: new Map(),
  graphT: 0,
  metrics: null,
  history: [],
  alertsTick: 0,
  feed: [],
  conn: "connecting",
  selection: { ringId: null, account: null, alertId: null },
  select: (s) => set((st) => ({ selection: s === null ? { ringId: null, account: null, alertId: null } : { ...st.selection, ...s } })),
  palette: false,
  setPalette: (palette) => set({ palette }),
  fuzz: null,
  txSample: [],
}));

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}
export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) }, credentials: "same-origin" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) useStore.getState().setUser(null);
    throw new ApiError(res.status, body?.error?.code ?? "error", body?.error?.message ?? res.statusText);
  }
  return body as T;
}

const KEY = (n: GNode) => n.id;
let feedId = 0;

/** Live feed: snapshot + SSE deltas with sequence-gap detection and automatic resync. */
export function useLiveFeed(enabled: boolean) {
  const last = useRef(0);
  useEffect(() => {
    if (!enabled) return;
    let es: EventSource | null = null;
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const syncSnapshot = async () => {
      useStore.setState({ conn: "resyncing" });
      const g = await api<{ seq: number; t: number; nodes: GNode[]; edges: GEdge[]; metrics: Metrics }>("/api/graph/current");
      const h = await api<{ history: Record<string, number>[] }>("/api/metrics/history");
      last.current = g.seq;
      useStore.setState({ nodes: new Map(g.nodes.map((n) => [KEY(n), n])), edges: new Map(g.edges.map((e) => [`${e.s}>${e.r}`, e])), graphT: g.t, metrics: g.metrics, history: h.history, conn: "live" });
    };
    const connect = () => {
      es = new EventSource("/api/live/stream");
      const on = (type: string, fn: (m: { seq: number; t: number; payload: any }) => void) =>
        es!.addEventListener(type, (ev) => {
          const m = JSON.parse((ev as MessageEvent).data);
          if (m.seq <= last.current) return;
          if (last.current && m.seq > last.current + 1) {
            void syncSnapshot();
            return;
          }
          last.current = m.seq;
          fn(m);
        });
      es.addEventListener("hello", () => {
        void syncSnapshot();
      });
      on("graph_delta", (m) => {
        useStore.setState((st) => {
          const nodes = new Map(st.nodes);
          const edges = new Map(st.edges);
          for (const id of m.payload.removedNodes) nodes.delete(id);
          for (const n of m.payload.nodes as GNode[]) nodes.set(KEY(n), n);
          for (const k of m.payload.removedEdges) edges.delete(k);
          for (const e of m.payload.edges as GEdge[]) edges.set(`${e.s}>${e.r}`, e);
          return { nodes, edges, graphT: m.payload.t };
        });
      });
      on("metrics", (m) =>
        useStore.setState((st) => ({
          metrics: m.payload,
          history: [...st.history.slice(-239), { t: m.payload.t, cycle: m.payload.cycle, open: m.payload.open, tps: m.payload.tps, cycleMs: m.payload.cycleMs, cond: m.payload.condition, topShare: m.payload.topShare * 100, pop: m.payload.population }],
        })),
      );
      on("tx_batch", (m) => useStore.setState({ txSample: m.payload.sample }));
      on("alert_new", (m) =>
        useStore.setState((st) => ({ alertsTick: st.alertsTick + 1, feed: [{ id: ++feedId, kind: "new", t: m.t, text: `${m.payload.account} flagged · ${m.payload.ringId}` }, ...st.feed].slice(0, 30) })),
      );
      on("alert_update", (m) =>
        useStore.setState((st) => ({ alertsTick: st.alertsTick + 1, feed: m.payload.escalations ? [{ id: ++feedId, kind: "up", t: m.t, text: `${m.payload.account} ${m.payload.status}${m.payload.escalations ? " · escalated" : ""}` }, ...st.feed].slice(0, 30) : st.feed })),
      );
      on("calibration_tick", (m) => useStore.setState((st) => ({ feed: [{ id: ++feedId, kind: "cal", t: m.t, text: `calibration · ${m.payload.note}` }, ...st.feed].slice(0, 30) })));
      on("fuzz_progress", (m) => useStore.setState({ fuzz: { id: m.payload.id, progress: m.payload.progress, kind: m.payload.kind, finished: m.payload.finished } }));
      es.onerror = () => {
        useStore.setState({ conn: "offline" });
        es?.close();
        if (!closed) retry = setTimeout(connect, 2500);
      };
    };
    connect();
    return () => {
      closed = true;
      es?.close();
      if (retry) clearTimeout(retry);
    };
  }, [enabled]);
}

// ---------- formatters ----------
export const fmtClock = (t: number) => (t ? new Date(t * 1000).toLocaleTimeString("en-GB", { hour12: false, timeZone: "Asia/Kolkata" }) : "--:--:--");
export const fmtDay = (t: number) => (t ? new Date(t * 1000).toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "Asia/Kolkata" }) : "");
export const inr = (x: number) => "₹" + Math.round(x).toLocaleString("en-IN");
export const ago = (now: number, t: number) => {
  const m = Math.max(0, (now - t) / 60);
  return m < 1 ? "just now" : m < 60 ? `${Math.round(m)}m ago` : `${(m / 60).toFixed(1)}h ago`;
};
export const short = (id: string, n = 18) => (id.length > n ? id.slice(0, n - 1) + "…" : id);
export const pct = (x: number, d = 0) => `${(x * 100).toFixed(d)}%`;
