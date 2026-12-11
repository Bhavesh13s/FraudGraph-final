"use client";
// FraudGraph "Constellation of Flow Lenses": every ring is laid out as a left→right money-flow lens
// (senders left · hub centre · recipients right). Comets travel along edges in the direction of the money.
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type Simulation } from "d3-force";
import { useCallback, useEffect, useRef, useState } from "react";
import type { GEdge, GNode } from "@/engine/live";
import { inr, short } from "@/lib/client";

interface SN {
  id: string;
  x: number;
  y: number;
  vx?: number;
  vy?: number;
  n: GNode;
  tx: number;
  ty: number;
  k: number;
  r: number;
  born: number;
}
interface Props {
  nodes: GNode[];
  edges: GEdge[];
  selectedRing: string | null;
  selectedAccount: string | null;
  onPick: (n: GNode | null) => void;
  focusSignal: number;
  fitSignal: number;
  replayLabel?: string | null;
}

const COL = { hot: "#ff4d2e", warn: "#ffb02e", flow: "#4ff0c2", bone: "#ece6d6", out: "#ff8a5e", ink: "#07080a" };
const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
};
const hull = (pts: [number, number][]): [number, number][] => {
  if (pts.length < 3) return pts;
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo: [number, number][] = [];
  for (const q of p) {
    while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop();
    lo.push(q);
  }
  const up: [number, number][] = [];
  for (const q of p.slice().reverse()) {
    while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop();
    up.push(q);
  }
  return lo.slice(0, -1).concat(up.slice(0, -1));
};

export default function GraphCanvas({ nodes, edges, selectedRing, selectedAccount, onPick, focusSignal, fitSignal, replayLabel }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const sim = useRef<Simulation<SN, undefined> | null>(null);
  const snMap = useRef(new Map<string, SN>());
  const ringIdx = useRef(new Map<string, number>());
  const edgesRef = useRef<GEdge[]>([]);
  const cam = useRef({ x: 0, y: 0, k: 0.8, tx: 0, ty: 0, tk: 0.8, moved: false, fitted: false });
  const size = useRef({ w: 800, h: 600, dpr: 1 });
  const hoverId = useRef<string | null>(null);
  const sel = useRef({ ring: selectedRing, acct: selectedAccount });
  const [tip, setTip] = useState<{ n: GNode; x: number; y: number } | null>(null);
  const reduce = useRef(false);

  sel.current = { ring: selectedRing, acct: selectedAccount };

  const fit = useCallback((ringOnly?: string | null) => {
    const list = [...snMap.current.values()].filter((s) => (ringOnly ? s.n.r === ringOnly : s.n.s !== "dust" && s.n.s !== "watch"));
    const c = cam.current;
    if (!list.length) return;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const s of list) {
      x0 = Math.min(x0, s.x); x1 = Math.max(x1, s.x); y0 = Math.min(y0, s.y); y1 = Math.max(y1, s.y);
    }
    const w = size.current.w, h = size.current.h;
    const k = Math.min(ringOnly ? 2.1 : 1.15, Math.min((w - 120) / Math.max(120, x1 - x0), (h - 160) / Math.max(120, y1 - y0)));
    c.tx = (x0 + x1) / 2; c.ty = (y0 + y1) / 2; c.tk = Math.max(0.25, k);
    c.fitted = true;
  }, []);

  // ---- layout targets & simulation ----
  useEffect(() => {
    reduce.current = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    if (!sim.current) {
      sim.current = forceSimulation<SN>([])
        .alphaDecay(0.035)
        .velocityDecay(0.42)
        .force("x", forceX<SN>((d) => d.tx).strength((d) => d.k))
        .force("y", forceY<SN>((d) => d.ty).strength((d) => d.k))
        .force("charge", forceManyBody<SN>().strength(-22).distanceMax(110))
        .force("collide", forceCollide<SN>((d) => d.r + 3.5).iterations(2))
        .force("link", forceLink<SN, any>([]).id((d: SN) => d.id).distance(70).strength(0.015));
    }
    const m = snMap.current;
    const now = performance.now();
    const keep = new Set<string>();
    for (const n of nodes) {
      keep.add(n.id);
      let tx = 0, ty = 0, k = 0.02;
      const hj = hash(n.id);
      const hj2 = hash(n.id + "y");
      const inRing = n.r && n.s !== "dust" && n.s !== "watch";
      if (inRing) {
        if (!ringIdx.current.has(n.r!)) ringIdx.current.set(n.r!, ringIdx.current.size);
        const idx = ringIdx.current.get(n.r!)!;
        const a = idx * 2.39996;
        const rr = 250 * Math.sqrt(idx);
        const ax = Math.cos(a) * rr, ay = Math.sin(a) * rr * 0.78;
        const dx = n.role === "hub" ? 0 : n.role === "fan_in" ? -135 - hj * 40 : n.role === "fan_out" ? 135 + hj * 40 : (hj > 0.5 ? 1 : -1) * (60 + hj2 * 50);
        const dy = n.role === "hub" ? 0 : (hj2 - 0.5) * 210;
        tx = ax + dx; ty = ay + dy; k = 0.16;
      } else if (n.s === "watch") {
        const a = hj * Math.PI * 2; const rr = 330 + hj2 * 120;
        tx = Math.cos(a) * rr; ty = Math.sin(a) * rr * 0.8; k = 0.03;
      } else {
        const a = hj * Math.PI * 2; const rr = 380 + hj2 * 380;
        tx = Math.cos(a) * rr * 1.25; ty = Math.sin(a) * rr * 0.8; k = 0.012;
      }
      const r = n.s === "dust" ? 1.7 : n.s === "watch" ? 3.4 : n.s === "member" ? 3.6 : n.s === "peripheral" ? 4 : Math.min(14, 4.6 + Math.sqrt(n.in + n.out) * 0.85) + (n.role === "hub" ? 2.5 : 0);
      const ex = m.get(n.id);
      if (ex) Object.assign(ex, { n, tx, ty, k, r });
      else m.set(n.id, { id: n.id, x: tx + (hj - 0.5) * 60, y: ty + (hj2 - 0.5) * 60, n, tx, ty, k, r, born: now });
    }
    for (const id of [...m.keys()]) if (!keep.has(id)) m.delete(id);
    edgesRef.current = edges;
    const s = sim.current!;
    s.nodes([...m.values()]);
    const links = edges.filter((e) => m.has(e.s) && m.has(e.r) && m.get(e.s)!.n.r && m.get(e.s)!.n.r === m.get(e.r)!.n.r).map((e) => ({ source: e.s, target: e.r }));
    (s.force("link") as any).links(links);
    s.alpha(Math.max(s.alpha(), 0.45)).restart();
  }, [nodes, edges]);

  useEffect(() => {
    fit();
    const c = cam.current;
    c.moved = false;
  }, [fitSignal, fit]);
  useEffect(() => {
    if (selectedRing) fit(selectedRing);
  }, [focusSignal, selectedRing, fit]);

  // ---- render loop ----
  useEffect(() => {
    const cv = canvas.current!;
    const ctx = cv.getContext("2d")!;
    let raf = 0;
    const bez = (ax: number, ay: number, cx: number, cy: number, bx: number, by: number, p: number) => {
      const q = 1 - p;
      return [q * q * ax + 2 * q * p * cx + p * p * bx, q * q * ay + 2 * q * p * cy + p * p * by] as const;
    };
    const draw = (ts: number) => {
      const { w, h, dpr } = size.current;
      const c = cam.current;
      if (!c.moved && !c.fitted && snMap.current.size > 8 && (sim.current?.alpha() ?? 1) < 0.25) fit();
      c.x += (c.tx - c.x) * 0.1; c.y += (c.ty - c.y) * 0.1; c.k += (c.tk - c.k) * 0.1;
      const t = ts / 1000;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.save();
      ctx.translate(w / 2, h / 2);
      ctx.scale(c.k, c.k);
      ctx.translate(-c.x, -c.y);
      const inv = 1 / c.k;
      const m = snMap.current;
      const selRing = sel.current.ring;
      const hov = hoverId.current;
      const hovRing = hov ? m.get(hov)?.n.r ?? null : null;
      const focusRing = hovRing ?? selRing;

      // ring hulls
      const byRing = new Map<string, SN[]>();
      for (const s of m.values()) if (s.n.r && s.n.s !== "dust" && s.n.s !== "watch") (byRing.get(s.n.r) ?? byRing.set(s.n.r, []).get(s.n.r)!).push(s);
      for (const [rid, list] of byRing) {
        const cx = list.reduce((a, s) => a + s.x, 0) / list.length, cy = list.reduce((a, s) => a + s.y, 0) / list.length;
        const maxF = Math.max(...list.map((s) => s.n.f ?? 0));
        const heat = Math.max(0, Math.min(1, (maxF - 3) / 2));
        const pts = hull(list.map((s) => {
          const dx = s.x - cx, dy = s.y - cy, d = Math.hypot(dx, dy) || 1;
          return [s.x + (dx / d) * 30, s.y + (dy / d) * 26] as [number, number];
        }));
        const isSel = rid === selRing;
        const dim = focusRing && focusRing !== rid ? 0.45 : 1;
        ctx.beginPath();
        if (pts.length < 3) ctx.arc(cx, cy, 44, 0, Math.PI * 2);
        else {
          const mid = (a: [number, number], b: [number, number]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
          let p0 = mid(pts[pts.length - 1], pts[0]);
          ctx.moveTo(p0[0], p0[1]);
          for (let i = 0; i < pts.length; i++) {
            const nx = pts[(i + 1) % pts.length];
            const mm = mid(pts[i], nx);
            ctx.quadraticCurveTo(pts[i][0], pts[i][1], mm[0], mm[1]);
            p0 = mm;
          }
        }
        const g = ctx.createRadialGradient(cx, cy, 6, cx, cy, 190);
        g.addColorStop(0, `rgba(255,77,46,${(0.05 + heat * 0.1 + (isSel ? 0.07 : 0)) * dim})`);
        g.addColorStop(1, `rgba(255,77,46,${0.012 * dim})`);
        ctx.fillStyle = g;
        ctx.fill();
        ctx.lineWidth = (isSel ? 1.4 : 1) * inv;
        ctx.setLineDash(isSel ? [] : [5 * inv, 5 * inv]);
        ctx.strokeStyle = `rgba(255,77,46,${(isSel ? 0.7 : 0.22) * dim})`;
        ctx.stroke();
        ctx.setLineDash([]);
        const top = Math.min(...list.map((s) => s.y)) - 40;
        ctx.font = `${10 * inv}px "JetBrains Mono Variable", monospace`;
        ctx.fillStyle = `rgba(255,150,120,${(isSel ? 1 : 0.7) * dim})`;
        ctx.textAlign = "center";
        ctx.fillText(`${rid} · ${list.length} accts`, cx, top);
      }

      // edges + comets
      ctx.lineCap = "round";
      const motion = !reduce.current;
      for (const e of edgesRef.current) {
        const a = m.get(e.s), b = m.get(e.r);
        if (!a || !b) continue;
        const ringEdge = !!a.n.r && a.n.r === b.n.r;
        const hot = ringEdge && (focusRing ? a.n.r === focusRing : true);
        const emph = hov && (e.s === hov || e.r === hov);
        let alpha = ringEdge ? 0.3 : 0.05;
        if (!hot && ringEdge) alpha = 0.1;
        if (emph) alpha = 0.85;
        const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
        const cx = (a.x + b.x) / 2 - (dy / len) * len * 0.14, cy = (a.y + b.y) / 2 + (dx / len) * len * 0.14;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.quadraticCurveTo(cx, cy, b.x, b.y);
        if (ringEdge) {
          const g = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
          const toHub = b.n.role === "hub", fromHub = a.n.role === "hub";
          g.addColorStop(0, toHub ? `rgba(79,240,194,${alpha})` : `rgba(255,138,94,${alpha * 0.6})`);
          g.addColorStop(1, fromHub ? `rgba(255,138,94,${alpha})` : `rgba(255,77,46,${alpha})`);
          ctx.strokeStyle = g;
          ctx.lineWidth = (0.7 + Math.min(1.6, Math.log10(1 + e.amt / 5000))) * inv * (emph ? 1.6 : 1);
        } else {
          ctx.strokeStyle = `rgba(236,230,214,${alpha})`;
          ctx.lineWidth = 0.6 * inv;
        }
        ctx.stroke();
        if (motion && ringEdge && (hot || emph)) {
          const cnt = Math.min(2, e.n);
          const toHub = b.n.role === "hub";
          const col = toHub ? COL.flow : a.n.role === "hub" ? COL.out : COL.bone;
          for (let i = 0; i < cnt; i++) {
            const sp = 0.16 + hash(e.s + i) * 0.1;
            const p = (t * sp + hash(e.s + e.r + i)) % 1;
            const [x, y] = bez(a.x, a.y, cx, cy, b.x, b.y, p);
            const [x2, y2] = bez(a.x, a.y, cx, cy, b.x, b.y, Math.max(0, p - 0.09));
            const lg = ctx.createLinearGradient(x2, y2, x, y);
            lg.addColorStop(0, "rgba(0,0,0,0)");
            lg.addColorStop(1, col);
            ctx.globalCompositeOperation = "lighter";
            ctx.strokeStyle = lg;
            ctx.lineWidth = 2.2 * inv;
            ctx.beginPath();
            ctx.moveTo(x2, y2);
            ctx.lineTo(x, y);
            ctx.stroke();
            ctx.fillStyle = col;
            ctx.beginPath();
            ctx.arc(x, y, 1.9 * inv, 0, Math.PI * 2);
            ctx.fill();
            ctx.globalCompositeOperation = "source-over";
          }
        }
      }

      // nodes
      const order = [...m.values()].sort((a, b) => ({ dust: 0, watch: 1, member: 2, peripheral: 3, primary: 4 })[a.n.s] - ({ dust: 0, watch: 1, member: 2, peripheral: 3, primary: 4 })[b.n.s]);
      for (const s of order) {
        const n = s.n;
        const age = Math.min(1, (performance.now() - s.born) / 700);
        const sc = 1 - Math.pow(1 - age, 3);
        const r = s.r * sc;
        const closed = n.st === "false_positive" || n.st === "auto_closed";
        const dim = (focusRing && n.r && n.r !== focusRing && n.s !== "dust" ? 0.5 : 1) * (closed ? 0.4 : 1);
        if (n.s === "dust") {
          ctx.fillStyle = "rgba(236,230,214,.2)";
          ctx.beginPath(); ctx.arc(s.x, s.y, r, 0, Math.PI * 2); ctx.fill();
          continue;
        }
        if (n.s === "watch") {
          ctx.strokeStyle = "rgba(255,176,46,.55)";
          ctx.setLineDash([2 * inv, 2 * inv]);
          ctx.lineWidth = 1 * inv;
          ctx.beginPath(); ctx.arc(s.x, s.y, r, 0, Math.PI * 2); ctx.stroke();
          ctx.setLineDash([]);
          continue;
        }
        const primary = n.s === "primary";
        const base = primary ? (n.c === "high" ? COL.hot : n.c === "medium" ? COL.warn : COL.bone) : n.role === "fan_in" ? COL.flow : n.role === "fan_out" ? COL.out : COL.bone;
        if (primary && n.role === "hub" && motion && !closed) {
          for (let i = 0; i < 2; i++) {
            const ph = (t * 0.45 + i * 0.5 + hash(n.id)) % 1;
            ctx.strokeStyle = `rgba(255,77,46,${(1 - ph) * 0.5})`;
            ctx.lineWidth = 1.2 * inv;
            ctx.beginPath(); ctx.arc(s.x, s.y, r + ph * 38, 0, Math.PI * 2); ctx.stroke();
          }
        }
        if (primary) {
          const gl = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, r * 3);
          gl.addColorStop(0, base + "55");
          gl.addColorStop(1, base + "00");
          ctx.globalAlpha = dim;
          ctx.fillStyle = gl;
          ctx.beginPath(); ctx.arc(s.x, s.y, r * 3, 0, Math.PI * 2); ctx.fill();
        }
        ctx.globalAlpha = dim;
        if (n.s === "peripheral") {
          ctx.strokeStyle = base;
          ctx.lineWidth = 1.2 * inv;
          ctx.beginPath(); ctx.arc(s.x, s.y, r, 0, Math.PI * 2); ctx.stroke();
          ctx.fillStyle = base; ctx.globalAlpha = dim * 0.5;
          ctx.beginPath(); ctx.arc(s.x, s.y, r * 0.35, 0, Math.PI * 2); ctx.fill();
        } else {
          ctx.fillStyle = base;
          ctx.beginPath(); ctx.arc(s.x, s.y, r, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = COL.ink;
          ctx.beginPath(); ctx.arc(s.x, s.y, r * 0.38, 0, Math.PI * 2); ctx.fill();
        }
        if (n.st === "reviewing") {
          ctx.strokeStyle = COL.warn; ctx.setLineDash([3 * inv, 2 * inv]); ctx.lineWidth = 1.3 * inv;
          ctx.beginPath(); ctx.arc(s.x, s.y, r + 4, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
        }
        if (n.st === "confirmed") {
          ctx.strokeStyle = COL.hot; ctx.lineWidth = 2 * inv;
          ctx.beginPath(); ctx.arc(s.x, s.y, r + 4, 0, Math.PI * 2); ctx.stroke();
        }
        ctx.globalAlpha = 1;
        const isSelAcct = sel.current.acct === n.id;
        if (isSelAcct || hov === n.id) {
          const b = r + 7;
          ctx.strokeStyle = isSelAcct ? COL.flow : "#fff";
          ctx.lineWidth = 1.4 * inv;
          const L = 5 * inv;
          for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
            ctx.beginPath();
            ctx.moveTo(s.x + sx * b, s.y + sy * (b - L)); ctx.lineTo(s.x + sx * b, s.y + sy * b); ctx.lineTo(s.x + sx * (b - L), s.y + sy * b);
            ctx.stroke();
          }
        }
        const showLabel = (n.role === "hub" && primary) || hov === n.id || isSelAcct || (selRing && n.r === selRing && c.k > 1.2);
        if (showLabel) {
          ctx.font = `${10 * inv}px "JetBrains Mono Variable", monospace`;
          ctx.textAlign = "center";
          ctx.lineWidth = 3 * inv;
          ctx.strokeStyle = "rgba(7,8,10,.9)";
          const label = short(n.id, 20);
          ctx.strokeText(label, s.x, s.y - r - 9 * inv);
          ctx.fillStyle = COL.bone;
          ctx.fillText(label, s.x, s.y - r - 9 * inv);
        }
      }
      ctx.restore();
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [fit]);

  // ---- sizing & interaction ----
  useEffect(() => {
    const el = wrap.current!;
    const cv = canvas.current!;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      size.current = { w: r.width, h: r.height, dpr };
      cv.width = r.width * dpr;
      cv.height = r.height * dpr;
      cv.style.width = r.width + "px";
      cv.style.height = r.height + "px";
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const toWorld = (px: number, py: number) => {
    const c = cam.current;
    return [(px - size.current.w / 2) / c.k + c.x, (py - size.current.h / 2) / c.k + c.y] as const;
  };
  const pick = (px: number, py: number): SN | null => {
    const [wx, wy] = toWorld(px, py);
    let best: SN | null = null;
    let bd = Infinity;
    for (const s of snMap.current.values()) {
      const d = Math.hypot(s.x - wx, s.y - wy);
      const lim = Math.max(s.r + 5, 11 / cam.current.k) * (s.n.s === "dust" ? 0.7 : 1);
      if (d < lim && d < bd) { bd = d; best = s; }
    }
    return best;
  };
  const drag = useRef<{ x: number; y: number; cx: number; cy: number; moved: boolean } | null>(null);

  return (
    <div ref={wrap} className="absolute inset-0 select-none">
      <canvas
        ref={canvas}
        className="absolute inset-0 cursor-crosshair"
        onMouseDown={(e) => {
          drag.current = { x: e.clientX, y: e.clientY, cx: cam.current.tx, cy: cam.current.ty, moved: false };
        }}
        onMouseMove={(e) => {
          const r = canvas.current!.getBoundingClientRect();
          const px = e.clientX - r.left, py = e.clientY - r.top;
          const d = drag.current;
          if (d) {
            const dx = e.clientX - d.x, dy = e.clientY - d.y;
            if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
            if (d.moved) {
              const c = cam.current;
              c.moved = true;
              c.tx = c.x = d.cx - dx / c.k;
              c.ty = c.y = d.cy - dy / c.k;
              c.fitted = true;
            }
            return;
          }
          const s = pick(px, py);
          hoverId.current = s && s.n.s !== "dust" ? s.id : null;
          canvas.current!.style.cursor = s && s.n.s !== "dust" ? "pointer" : "crosshair";
          setTip(s && s.n.s !== "dust" ? { n: s.n, x: px, y: py } : null);
        }}
        onMouseUp={(e) => {
          const d = drag.current;
          drag.current = null;
          if (d && !d.moved) {
            const r = canvas.current!.getBoundingClientRect();
            const s = pick(e.clientX - r.left, e.clientY - r.top);
            onPick(s && s.n.s !== "dust" ? s.n : null);
          }
        }}
        onMouseLeave={() => {
          drag.current = null;
          hoverId.current = null;
          setTip(null);
        }}
        onWheel={(e) => {
          const r = canvas.current!.getBoundingClientRect();
          const px = e.clientX - r.left, py = e.clientY - r.top;
          const c = cam.current;
          const [wx, wy] = toWorld(px, py);
          const nk = Math.max(0.2, Math.min(4, c.k * Math.exp(-e.deltaY * 0.0012)));
          c.k = c.tk = nk;
          c.x = c.tx = wx - (px - size.current.w / 2) / nk;
          c.y = c.ty = wy - (py - size.current.h / 2) / nk;
          c.moved = true;
          c.fitted = true;
        }}
        onDoubleClick={() => {
          cam.current.moved = false;
          fit();
        }}
      />
      {replayLabel && (
        <div className="pointer-events-none absolute inset-x-0 top-0 h-full" style={{ boxShadow: "inset 0 0 0 1px rgba(255,176,46,.35), inset 0 0 120px rgba(255,176,46,.05)" }} />
      )}
      {tip && (
        <div className="pointer-events-none absolute z-20 w-[230px] rounded-lg border border-[var(--line-2)] bg-[rgba(12,14,17,.94)] p-3 text-[11.5px] shadow-2xl backdrop-blur" style={{ left: Math.min(tip.x + 16, size.current.w - 246), top: Math.min(tip.y + 12, size.current.h - 170) }}>
          <div className="mono mb-1 break-all text-[12px] text-[var(--bone)]">{tip.n.id}</div>
          <div className="mb-2 text-[var(--dim)]">
            {tip.n.s === "peripheral" ? "peripheral · association only" : tip.n.s} · {tip.n.k} · {tip.n.age}d old
          </div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-1">
            <span className="text-[var(--mute)]">GDI</span><span className="mono text-right">{tip.n.g ?? "—"}</span>
            <span className="text-[var(--mute)]">Fused</span><span className="mono text-right">{tip.n.f ?? "—"}</span>
            <span className="text-[var(--mute)]">Senders / recipients</span><span className="mono text-right">{tip.n.in} / {tip.n.out}</span>
            {tip.n.r && (<><span className="text-[var(--mute)]">Ring</span><span className="mono text-right text-[var(--hot)]">{tip.n.r}</span></>)}
            {tip.n.st && (<><span className="text-[var(--mute)]">Status</span><span className="mono text-right">{tip.n.st}</span></>)}
          </div>
        </div>
      )}
      <div className="pointer-events-none absolute bottom-3 left-3 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-[var(--line)] bg-[rgba(7,8,10,.7)] px-3 py-2 text-[10.5px] text-[var(--mute)] backdrop-blur">
        <Leg c={COL.flow} t="senders → hub" />
        <Leg c={COL.hot} t="hub / high risk" />
        <Leg c={COL.out} t="recipients" />
        <Leg c={COL.warn} t="medium · watch" ring />
        <Leg c={COL.bone} t="peripheral (association)" ring />
        <span className="mono text-[var(--dim)]">scroll zoom · drag pan · dbl-click fit</span>
      </div>
      <span className="hidden">{inr(0)}</span>
    </div>
  );
}

function Leg({ c, t, ring }: { c: string; t: string; ring?: boolean }) {
  return (
    <span className="flex items-center gap-1.5">
      <i className="inline-block h-[8px] w-[8px] rounded-full" style={ring ? { border: `1.5px solid ${c}` } : { background: c }} />
      {t}
    </span>
  );
}
