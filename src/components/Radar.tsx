"use client";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GEdge, GNode } from "@/engine/live";
import { ago, api, fmtClock, inr, short, useStore, type AlertItem, type Frame } from "@/lib/client";
import GraphCanvas from "./GraphCanvas";
import Inspector from "./Inspector";
import { Spark } from "./charts";
import { Conf, Kpi, Num } from "./ui";

export default function Radar() {
  const nodesMap = useStore((s) => s.nodes);
  const edgesMap = useStore((s) => s.edges);
  const metrics = useStore((s) => s.metrics);
  const history = useStore((s) => s.history);
  const sel = useStore((s) => s.selection);
  const select = useStore((s) => s.select);
  const txSample = useStore((s) => s.txSample);
  const [focus, setFocus] = useState(0);
  const [fitSig, setFitSig] = useState(0);
  const [replay, setReplay] = useState<{ frames: Frame[]; i: number; playing: boolean } | null>(null);

  const live = useMemo(() => ({ nodes: [...nodesMap.values()], edges: [...edgesMap.values()] }), [nodesMap, edgesMap]);

  const shown = useMemo(() => {
    if (!replay) return live;
    const f = replay.frames[replay.i];
    if (!f) return live;
    const nodes: GNode[] = f.nodes.map(([id, fused, ring, s]) => {
      const ex = nodesMap.get(id);
      return ex ? { ...ex, f: fused, r: ring, s: s as GNode["s"] } : { id, k: "user", g: null, f: fused, c: null, r: ring, s: s as GNode["s"], a: null, st: null, in: 0, out: 0, role: "other", age: 0 };
    });
    const edges: GEdge[] = f.edges.map(([s, r, n, amt]) => ({ s, r, n, amt, t0: f.t, t1: f.t }));
    return { nodes, edges };
  }, [replay, live, nodesMap]);

  useEffect(() => {
    if (!replay?.playing) return;
    const h = setInterval(() => setReplay((r) => (r ? (r.i >= r.frames.length - 1 ? { ...r, playing: false } : { ...r, i: r.i + 1 }) : r)), 260);
    return () => clearInterval(h);
  }, [replay?.playing]);

  const openReplay = async () => {
    const r = await api<{ frames: Frame[] }>("/api/graph/timeline");
    if (r.frames.length) setReplay({ frames: r.frames, i: r.frames.length - 1, playing: false });
  };

  const onPick = useCallback(
    (n: GNode | null) => {
      if (!n) return select(null);
      select({ ringId: n.r, account: n.id, alertId: n.a });
      if (n.r) setFocus((x) => x + 1);
    },
    [select],
  );

  const openSeries = history.map((h) => h.open);
  const frame = replay?.frames[replay.i];

  return (
    <div className="flex h-full min-h-0">
      <AlertRail onFocus={() => setFocus((x) => x + 1)} />
      <div className="relative min-w-0 flex-1 overflow-hidden">
        <div className="grid-bg pointer-events-none absolute inset-0" />
        <GraphCanvas nodes={shown.nodes} edges={shown.edges} selectedRing={sel.ringId} selectedAccount={sel.account} onPick={onPick} focusSignal={focus} fitSignal={fitSig} replayLabel={frame ? fmtClock(frame.t) : null} />

        {/* HUD */}
        <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2, duration: 0.6 }} className="pointer-events-none absolute left-4 top-4 flex gap-6 rounded-xl border border-[var(--line)] bg-[rgba(7,8,10,.72)] px-5 py-3.5 backdrop-blur-md">
          <Kpi label="Open alerts" tone="hot" hint={<Spark data={openSeries} w={84} h={18} color="var(--hot)" />}>
            <Num value={metrics?.open ?? 0} />
          </Kpi>
          <Kpi label="Rings tracked"><Num value={metrics?.rings ?? 0} /></Kpi>
          <Kpi label="Tx / sec" tone="flow" hint={`pop ${metrics?.population ?? 0}`}><Num value={metrics?.tps ?? 0} digits={2} /></Kpi>
          <Kpi label="Cycle" hint={`cond ${(metrics?.condition ?? 0).toFixed(0)}`}><Num value={metrics?.cycleMs ?? 0} digits={0} suffix="ms" /></Kpi>
        </motion.div>
        <div className="pointer-events-none absolute right-4 top-4 hidden w-[300px] space-y-1 rounded-xl border border-[var(--line)] bg-[rgba(7,8,10,.6)] p-3 backdrop-blur-md xl:block">
          <div className="eyebrow mb-1 flex items-center gap-2"><span className="live-dot" /> live payments</div>
          {txSample.slice(0, 5).map((x) => (
            <div key={x.id} className="mono flex justify-between gap-2 text-[10px] text-[var(--mute)]">
              <span className="truncate">{short(x.s, 13)} → {short(x.r, 13)}</span>
              <span className="text-[var(--bone)]">{inr(x.amt)}</span>
            </div>
          ))}
        </div>

        {/* time machine */}
        <div className="absolute inset-x-4 bottom-4 flex justify-center">
          <div className="pointer-events-auto flex w-full max-w-[760px] items-center gap-3 rounded-xl border border-[var(--line)] bg-[rgba(7,8,10,.82)] px-4 py-2.5 backdrop-blur-md" style={{ marginLeft: 0 }}>
            {!replay ? (
              <>
                <button className="btn" onClick={openReplay}>⟲ Time machine</button>
                <button className="btn btn-ghost" onClick={() => setFitSig((x) => x + 1)}>Fit view</button>
                <span className="text-[11.5px] text-[var(--dim)]">Replay how rings formed over the last {Math.min(history.length, 240)} detection cycles.</span>
              </>
            ) : (
              <>
                <button className="btn" onClick={() => setReplay({ ...replay, playing: !replay.playing, i: replay.i >= replay.frames.length - 1 ? 0 : replay.i })}>{replay.playing ? "❚❚" : "▶"}</button>
                <input type="range" min={0} max={replay.frames.length - 1} value={replay.i} onChange={(e) => setReplay({ ...replay, i: Number(e.target.value), playing: false })} aria-label="Replay position" />
                <span className="mono w-[170px] shrink-0 text-[11px] text-[var(--warn)]">REPLAY {fmtClock(frame?.t ?? 0)} · {frame?.open ?? 0} open</span>
                <button className="btn btn-flow" onClick={() => setReplay(null)}>● LIVE</button>
              </>
            )}
          </div>
        </div>
      </div>
      <AnimatePresence>
        {sel.ringId && (
          <motion.div initial={{ width: 0, opacity: 0 }} animate={{ width: 460, opacity: 1 }} exit={{ width: 0, opacity: 0 }} transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }} className="shrink-0 overflow-hidden">
            <Inspector />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function AlertRail({ onFocus }: { onFocus: () => void }) {
  const tick = useStore((s) => s.alertsTick);
  const sel = useStore((s) => s.selection);
  const select = useStore((s) => s.select);
  const feed = useStore((s) => s.feed);
  const metrics = useStore((s) => s.metrics);
  const [items, setItems] = useState<AlertItem[]>([]);
  const [t, setT] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      try {
        const r = await api<{ alerts: AlertItem[]; t: number }>("/api/alerts?status=new,reviewing&limit=250");
        setItems(r.alerts);
        setT(r.t);
        setLoaded(true);
      } catch {
        /* ignore */
      }
    }, 200);
  }, [tick]);

  const groups = useMemo(() => {
    const g = new Map<string, AlertItem[]>();
    for (const a of items) (g.get(a.ringId) ?? g.set(a.ringId, []).get(a.ringId)!).push(a);
    return [...g.entries()]
      .map(([ringId, list]) => ({ ringId, list: list.sort((a, b) => b.score - a.score), top: Math.max(...list.map((x) => x.score)), upd: Math.max(...list.map((x) => x.updatedT)) }))
      .sort((a, b) => b.top - a.top);
  }, [items]);

  return (
    <div className="flex w-[330px] shrink-0 flex-col border-r border-[var(--line)] bg-[var(--ink-1)]">
      <div className="flex items-center justify-between px-4 pb-2 pt-4">
        <div>
          <div className="eyebrow">Review queue</div>
          <div className="display text-[22px]">{groups.length} rings · {items.length} open</div>
        </div>
        <span className="pill">top {((metrics?.topShare ?? 0.05) * 100).toFixed(1)}%</span>
      </div>
      <div className="flex-1 space-y-2 overflow-y-auto px-3 pb-3">
        {!loaded && [0, 1, 2].map((i) => <div key={i} className="shimmer h-20 rounded-xl bg-[var(--ink-2)]" />)}
        {loaded && groups.length === 0 && <div className="rounded-xl border border-dashed border-[var(--line-2)] p-5 text-center text-[12.5px] text-[var(--mute)]">No open alerts. The engine is scanning the stream — the first rings usually appear within a minute.</div>}
        <AnimatePresence initial={false}>
          {groups.map((g, gi) => {
            const hub = g.list.find((a) => a.account === a.hubId) ?? g.list[0];
            const active = sel.ringId === g.ringId;
            return (
              <motion.div key={g.ringId} layout initial={{ opacity: 0, x: -16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, scale: 0.96 }} transition={{ duration: 0.35, delay: Math.min(gi, 6) * 0.03 }}>
                <button
                  onClick={() => {
                    select({ ringId: g.ringId, account: hub.account, alertId: hub.id });
                    onFocus();
                  }}
                  className={`focusable w-full rounded-xl border p-3 text-left transition ${active ? "border-[var(--hot)] bg-[var(--hot-soft)]" : "border-[var(--line)] bg-[var(--ink-2)] hover:border-[var(--line-2)]"}`}
                >
                  <div className="flex items-center justify-between">
                    <span className="mono text-[12px] text-[var(--hot)]">{g.ringId}</span>
                    <span className="mono text-[10.5px] text-[var(--dim)]">{ago(t, g.upd)}</span>
                  </div>
                  <div className="mono mt-1 truncate text-[12.5px] text-[var(--bone)]">{short(hub.hubId ?? hub.account, 30)}</div>
                  <div className="mt-2 flex items-center gap-2">
                    <Conf c={hub.confidence} />
                    <span className="mono text-[11px] text-[var(--mute)]">{g.list.length} acct{g.list.length > 1 ? "s" : ""}</span>
                    {g.list.some((a) => a.status === "reviewing") && <span className="pill pill-medium">reviewing</span>}
                    {g.list.some((a) => a.escalations > 0) && <span className="mono text-[11px] text-[var(--warn)]">↑</span>}
                    <div className="ml-auto flex items-center gap-1.5">
                      <div className="h-[4px] w-14 rounded bg-[var(--ink-3)]"><div className="h-full rounded" style={{ width: `${(g.top / 5) * 100}%`, background: "linear-gradient(90deg,var(--warn),var(--hot))" }} /></div>
                      <span className="mono text-[11px]">{g.top.toFixed(2)}</span>
                    </div>
                  </div>
                </button>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
      <div className="max-h-[170px] overflow-hidden border-t border-[var(--line)] px-4 py-3">
        <div className="eyebrow mb-2">Event feed</div>
        <div className="space-y-1">
          {feed.slice(0, 5).map((f) => (
            <motion.div key={f.id} initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} className="mono flex gap-2 text-[10.5px] text-[var(--mute)]">
              <span className="text-[var(--dim)]">{fmtClock(f.t)}</span>
              <span className={`truncate ${f.kind === "new" ? "text-[var(--bone)]" : f.kind === "up" ? "text-[var(--warn)]" : ""}`}>{f.text}</span>
            </motion.div>
          ))}
          {feed.length === 0 && <div className="text-[11px] text-[var(--dim)]">Waiting for events…</div>}
        </div>
      </div>
    </div>
  );
}
