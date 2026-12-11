"use client";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/client";
import { Kpi, Num, Section } from "./ui";

interface CI { mean: number; lo: number; hi: number }
interface Pt { share: number; precision: CI; recall: CI; attackRecall: CI; f1: CI; alertsPerHour: CI }
interface Plan {
  capacity: number;
  analystsNeeded: number;
  expected: (Pt & { clamped: string | null }) | null;
  curve: Pt[];
  live: { alertsLastHour: number; currentShare: number; confirmedRate: number | null; decisions: number; mode: string };
  source: string;
}

export default function PlannerView() {
  const [cap, setCap] = useState(40);
  const [mins, setMins] = useState(4);
  const [plan, setPlan] = useState<Plan | null>(null);
  useEffect(() => {
    const h = setTimeout(() => api<Plan>(`/api/planner?capacity=${cap}&minutesPerAlert=${mins}`).then(setPlan).catch(() => undefined), 80);
    return () => clearTimeout(h);
  }, [cap, mins]);

  const e = plan?.expected;
  const maxCap = plan?.curve.length ? Math.max(40, Math.ceil((Math.max(...plan.curve.map((p) => p.alertsPerHour.mean)) * 1.15) / 10) * 10) : 300;
  return (
    <div className="h-full space-y-4 overflow-y-auto p-5">
      <div className="grid grid-cols-[1.5fr_1fr] gap-4">
        <Section title="Operating-point planner" kicker="Drag your review capacity">
          <p className="mb-5 max-w-[640px] text-[13px] leading-relaxed text-[var(--mute)]">How many alerts per hour can your team really review? Drag the budget; the planner interpolates expected precision and recall from the evaluation operating curve (budget-matched, 95% CIs over seeds).</p>
          <div className="mb-2 flex items-end justify-between">
            <div className="display text-[64px] leading-none text-[var(--bone)]"><Num value={cap} /> <span className="text-[22px] text-[var(--mute)]">alerts / hour</span></div>
            <div className="text-right text-[12px] text-[var(--mute)]">
              <div>reviewer minutes per alert</div>
              <input type="number" min={1} max={30} value={mins} onChange={(ev) => setMins(Math.max(1, Math.min(30, Number(ev.target.value) || 4)))} className="!h-8 !w-20 text-right" />
            </div>
          </div>
          <PlannerChart curve={plan?.curve ?? []} cap={cap} onCap={setCap} maxX={maxCap} />
          <input type="range" min={5} max={maxCap} value={cap} onChange={(ev) => setCap(Number(ev.target.value))} aria-label="Reviewer capacity in alerts per hour" className="mt-3" />
          <div className="mono mt-1.5 flex justify-between text-[10px] text-[var(--dim)]"><span>5</span><span>alerts per hour</span><span>{maxCap}</span></div>
        </Section>
        <div className="space-y-4">
          <Section title="Expected at this budget" kicker="From evaluation curve">
            {e ? (
              <div className="space-y-5">
                <div className="grid grid-cols-2 gap-5">
                  <Kpi label="Precision" tone="flow"><Num value={e.precision.mean * 100} suffix="%" /></Kpi>
                  <Kpi label="Recall (accounts)" tone="hot"><Num value={e.recall.mean * 100} suffix="%" /></Kpi>
                  <Kpi label="Rings caught" hint="hub-level recall"><Num value={e.attackRecall.mean * 100} suffix="%" /></Kpi>
                  <Kpi label="F1"><Num value={e.f1.mean} digits={2} /></Kpi>
                </div>
                <div className="mono text-[11px] leading-relaxed text-[var(--mute)]">
                  95% CI precision {(e.precision.lo * 100).toFixed(0)}–{(e.precision.hi * 100).toFixed(0)}% · recall {(e.recall.lo * 100).toFixed(0)}–{(e.recall.hi * 100).toFixed(0)}%<br />
                  equivalent alert top-share ≈ {(e.share * 100).toFixed(1)}%{e.clamped && <span className="text-[var(--warn)]"> · budget outside measured range ({e.clamped}), clamped</span>}
                </div>
                <div className="rounded-lg border border-[var(--line)] bg-[var(--ink-2)] p-3 text-[12px]">
                  Needs <b className="mono text-[var(--bone)]">{plan!.analystsNeeded.toFixed(1)}</b> analyst-equivalents at {mins} min/alert.
                </div>
              </div>
            ) : (
              <div className="text-[12.5px] text-[var(--mute)]">No evaluation artifact found. Run <span className="mono">npx tsx scripts/eval.ts</span>.</div>
            )}
          </Section>
          <Section title="Live system" kicker="Observed, not estimated">
            {plan && (
              <div className="grid grid-cols-3 gap-4">
                <Kpi label="Last hour"><Num value={plan.live.alertsLastHour} /></Kpi>
                <Kpi label="Top share"><Num value={plan.live.currentShare * 100} digits={1} suffix="%" /></Kpi>
                <Kpi label="Confirmed" hint={`${plan.live.decisions} decisions`}>{plan.live.confirmedRate === null ? "—" : `${(plan.live.confirmedRate * 100).toFixed(0)}%`}</Kpi>
              </div>
            )}
            <div className="mt-3 text-[11px] leading-relaxed text-[var(--dim)]">Calibration nudges the top-share toward a 60–85% confirmed-rate band once ≥10 analyst decisions exist (mode: {plan?.live.mode}).</div>
          </Section>
        </div>
      </div>
      <p className="mono pb-4 text-[10.5px] leading-relaxed text-[var(--dim)]">{plan?.source}</p>
    </div>
  );
}

function PlannerChart({ curve, cap, onCap, maxX }: { curve: Pt[]; cap: number; onCap: (n: number) => void; maxX: number }) {
  const ref = useRef<SVGSVGElement>(null);
  const W = 760;
  const H = 250;
  const pad = { l: 40, r: 14, t: 12, b: 28 };
  if (!curve.length) return <div className="shimmer h-[250px] rounded-xl bg-[var(--ink-2)]" />;
  const pts = curve.slice().sort((a, b) => a.alertsPerHour.mean - b.alertsPerHour.mean);
  const X = (v: number) => pad.l + (v / maxX) * (W - pad.l - pad.r);
  const Y = (v: number) => pad.t + (1 - v) * (H - pad.t - pad.b);
  const series: { k: "precision" | "recall" | "attackRecall"; c: string; n: string }[] = [
    { k: "precision", c: "#4ff0c2", n: "precision" },
    { k: "recall", c: "#ff4d2e", n: "account recall" },
    { k: "attackRecall", c: "#ffb02e", n: "rings caught" },
  ];
  const setFromEvent = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    const x = ((clientX - r.left) / r.width) * W;
    onCap(Math.max(5, Math.min(maxX, Math.round(((x - pad.l) / (W - pad.l - pad.r)) * maxX))));
  };
  return (
    <svg ref={ref} viewBox={`0 0 ${W} ${H}`} className="w-full cursor-ew-resize touch-none" onPointerDown={(e) => { (e.target as Element).setPointerCapture?.(e.pointerId); setFromEvent(e.clientX); }} onPointerMove={(e) => e.buttons === 1 && setFromEvent(e.clientX)}>
      {[0, 0.25, 0.5, 0.75, 1].map((g) => (
        <g key={g}><line x1={pad.l} x2={W - pad.r} y1={Y(g)} y2={Y(g)} stroke="var(--line)" /><text x={pad.l - 6} y={Y(g) + 3} fontSize="9" textAnchor="end" className="mono" fill="var(--dim)">{(g * 100).toFixed(0)}%</text></g>
      ))}
      {Array.from({ length: 7 }, (_, i) => Math.round((maxX * i) / 6)).map((g) => (<text key={g} x={X(g)} y={H - 10} fontSize="9" textAnchor="middle" className="mono" fill="var(--dim)">{g}</text>))}
      {series.map((s) => {
        const band = pts.map((p, i) => `${i ? "L" : "M"}${X(p.alertsPerHour.mean)} ${Y(p[s.k].hi)}`).join(" ") + pts.slice().reverse().map((p) => `L${X(p.alertsPerHour.mean)} ${Y(p[s.k].lo)}`).join(" ") + "Z";
        const line = pts.map((p, i) => `${i ? "L" : "M"}${X(p.alertsPerHour.mean)} ${Y(p[s.k].mean)}`).join(" ");
        return (
          <g key={s.k}>
            <path d={band} fill={s.c} fillOpacity=".1" />
            <path d={line} fill="none" stroke={s.c} strokeWidth="2" />
            {pts.map((p) => <circle key={p.share} cx={X(p.alertsPerHour.mean)} cy={Y(p[s.k].mean)} r="2.5" fill="var(--ink-1)" stroke={s.c} strokeWidth="1.4" />)}
          </g>
        );
      })}
      <line x1={X(cap)} x2={X(cap)} y1={pad.t} y2={H - pad.b} stroke="var(--bone)" strokeDasharray="3 3" />
      <circle cx={X(cap)} cy={H - pad.b} r="5" fill="var(--bone)" />
      {series.map((s, i) => (<g key={s.k} transform={`translate(${pad.l + 10 + i * 130} ${pad.t + 8})`}><rect width="10" height="3" y="-1.5" fill={s.c} /><text x="15" y="3" fontSize="10" fill="var(--mute)">{s.n}</text></g>))}
    </svg>
  );
}
