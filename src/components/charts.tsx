"use client";
import { useId } from "react";

export function Spark({ data, w = 120, h = 28, color = "var(--flow)", fill = true }: { data: number[]; w?: number; h?: number; color?: string; fill?: boolean }) {
  const id = useId();
  if (data.length < 2) return <svg width={w} height={h} />;
  const lo = Math.min(...data);
  const hi = Math.max(...data);
  const span = hi - lo || 1;
  const pts = data.map((v, i) => [(i / (data.length - 1)) * w, h - 3 - ((v - lo) / span) * (h - 6)] as const);
  const d = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" ");
  return (
    <svg width={w} height={h} className="overflow-visible">
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity=".35" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {fill && <path d={`${d} L${w} ${h} L0 ${h} Z`} fill={`url(#${id})`} />}
      <path d={d} fill="none" stroke={color} strokeWidth="1.4" strokeLinejoin="round" />
      <circle cx={pts[pts.length - 1][0]} cy={pts[pts.length - 1][1]} r="2.4" fill={color} />
    </svg>
  );
}

export interface Series {
  name: string;
  color: string;
  dashed?: boolean;
  points: { x: number; y: number; lo?: number; hi?: number }[];
}

/** Line chart with 95% CI bands. xs may be plotted on a symlog axis (for label counts that start at 0). */
export function LineBand({ series, w = 560, h = 240, yMin = 0, yMax = 1, xSym = false, xLabel, yLabel, xTicks }: { series: Series[]; w?: number; h?: number; yMin?: number; yMax?: number; xSym?: boolean; xLabel?: string; yLabel?: string; xTicks?: number[] }) {
  const pad = { l: 40, r: 14, t: 12, b: 34 };
  const xs = series.flatMap((s) => s.points.map((p) => p.x));
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const tx = (x: number) => (xSym ? Math.log1p(x) : x);
  const X = (x: number) => pad.l + ((tx(x) - tx(x0)) / (tx(x1) - tx(x0) || 1)) * (w - pad.l - pad.r);
  const Y = (y: number) => pad.t + (1 - (y - yMin) / (yMax - yMin || 1)) * (h - pad.t - pad.b);
  const yt = Array.from({ length: 5 }, (_, i) => yMin + ((yMax - yMin) * i) / 4);
  const ticks = xTicks ?? [...new Set(xs)];
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full" role="img" aria-label={yLabel}>
      {yt.map((v) => (
        <g key={v}>
          <line x1={pad.l} x2={w - pad.r} y1={Y(v)} y2={Y(v)} stroke="var(--line)" />
          <text x={pad.l - 6} y={Y(v) + 3} textAnchor="end" fontSize="9" className="mono" fill="var(--dim)">
            {v.toFixed(1)}
          </text>
        </g>
      ))}
      {ticks.map((x) => (
        <text key={x} x={X(x)} y={h - 16} textAnchor="middle" fontSize="9" className="mono" fill="var(--dim)">
          {x}
        </text>
      ))}
      {xLabel && (
        <text x={(w + pad.l) / 2} y={h - 3} textAnchor="middle" fontSize="9.5" className="mono" fill="var(--mute)">
          {xLabel}
        </text>
      )}
      {series.map((s) => {
        const pts = s.points.filter((p) => Number.isFinite(p.y));
        if (!pts.length) return null;
        const band = pts.filter((p) => p.lo !== undefined && p.hi !== undefined && Number.isFinite(p.lo) && Number.isFinite(p.hi));
        const d = pts.map((p, i) => `${i ? "L" : "M"}${X(p.x).toFixed(1)} ${Y(p.y).toFixed(1)}`).join(" ");
        const bd = band.length > 1 ? band.map((p, i) => `${i ? "L" : "M"}${X(p.x).toFixed(1)} ${Y(p.hi!).toFixed(1)}`).join(" ") + band.slice().reverse().map((p) => `L${X(p.x).toFixed(1)} ${Y(p.lo!).toFixed(1)}`).join(" ") + "Z" : "";
        return (
          <g key={s.name}>
            {bd && <path d={bd} fill={s.color} fillOpacity=".13" />}
            <path d={d} fill="none" stroke={s.color} strokeWidth="1.8" strokeDasharray={s.dashed ? "4 4" : undefined} strokeLinejoin="round" />
            {pts.map((p) => (
              <circle key={p.x} cx={X(p.x)} cy={Y(p.y)} r="2.6" fill="var(--ink-1)" stroke={s.color} strokeWidth="1.5" />
            ))}
          </g>
        );
      })}
    </svg>
  );
}

export function DotWhisker({ rows, max = 1, w = 420 }: { rows: { label: string; mean: number; lo: number; hi: number; color?: string; note?: string }[]; max?: number; w?: number }) {
  const rowH = 26;
  const h = rows.length * rowH + 8;
  const X = (v: number) => 4 + (Math.max(0, v) / max) * (w - 8);
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full">
      {[0, 0.25, 0.5, 0.75, 1].map((g) => (
        <line key={g} x1={X(g * max)} x2={X(g * max)} y1={0} y2={h} stroke="var(--line)" />
      ))}
      {rows.map((r, i) => (
        <g key={r.label} transform={`translate(0 ${i * rowH + 13})`}>
          <line x1={X(r.lo)} x2={X(r.hi)} y1={0} y2={0} stroke={r.color ?? "var(--bone)"} strokeWidth="2" strokeOpacity=".5" />
          <line x1={X(r.lo)} x2={X(r.lo)} y1={-4} y2={4} stroke={r.color ?? "var(--bone)"} />
          <line x1={X(r.hi)} x2={X(r.hi)} y1={-4} y2={4} stroke={r.color ?? "var(--bone)"} />
          <circle cx={X(r.mean)} cy={0} r="4.5" fill={r.color ?? "var(--bone)"} />
        </g>
      ))}
    </svg>
  );
}

export function Gauge({ value, min, max, threshold, label, color = "var(--hot)", size = 112 }: { value: number; min: number; max: number; threshold?: number | null; label: string; color?: string; size?: number }) {
  const r = size / 2 - 10;
  const cx = size / 2;
  const cy = size / 2 + 6;
  const ang = (v: number) => Math.PI * (1 - (Math.min(max, Math.max(min, v)) - min) / (max - min));
  const pt = (v: number, rr = r) => [cx + rr * Math.cos(ang(v)), cy - rr * Math.sin(ang(v))];
  const [ex, ey] = pt(value);
  const arc = (a: number, b: number) => {
    const [x1, y1] = pt(a);
    const [x2, y2] = pt(b);
    return `M${x1} ${y1} A${r} ${r} 0 0 1 ${x2} ${y2}`;
  };
  return (
    <svg width={size} height={size * 0.68} viewBox={`0 0 ${size} ${size * 0.68}`}>
      <path d={arc(min, max)} stroke="var(--ink-3)" strokeWidth="7" fill="none" strokeLinecap="round" />
      <path d={arc(min, value)} stroke={color} strokeWidth="7" fill="none" strokeLinecap="round" style={{ transition: "all .6s cubic-bezier(.22,1,.36,1)" }} />
      {threshold != null && (() => {
        const [a, b] = pt(threshold, r - 7);
        const [c, d] = pt(threshold, r + 7);
        return <line x1={a} y1={b} x2={c} y2={d} stroke="var(--flow)" strokeWidth="2" />;
      })()}
      <circle cx={ex} cy={ey} r="3.5" fill="var(--bone)" />
      <text x={cx} y={cy - 6} textAnchor="middle" className="mono" fontSize="18" fill="var(--bone)" fontWeight="500">
        {value.toFixed(2)}
      </text>
      <text x={cx} y={cy + 8} textAnchor="middle" className="mono" fontSize="8.5" letterSpacing="1.5" fill="var(--mute)">
        {label}
      </text>
    </svg>
  );
}

export function Waterfall({ rows }: { rows: { label: string; value: number; raw: number }[] }) {
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.value)));
  return (
    <div className="space-y-[7px]">
      {rows.map((r, i) => (
        <div key={r.label} className="grid grid-cols-[132px_1fr_48px] items-center gap-2" style={{ animation: `rise .5s var(--ease) ${i * 40}ms both` }}>
          <div className="truncate text-[11.5px] text-[var(--mute)]">{r.label}</div>
          <div className="relative h-[9px] rounded bg-[var(--ink-2)]">
            <div className="absolute inset-y-0 rounded" style={{ left: r.value < 0 ? `${50 - (Math.abs(r.value) / max) * 50}%` : "50%", width: `${(Math.abs(r.value) / max) * 50}%`, background: r.value >= 0 ? "linear-gradient(90deg,var(--hot),#ff8a5e)" : "var(--flow)", transition: "all .6s var(--ease)" }} />
            <div className="absolute inset-y-[-2px] left-1/2 w-px bg-[var(--line-2)]" />
          </div>
          <div className="mono text-right text-[11px] text-[var(--bone)]">{Number.isInteger(r.raw) ? r.raw : r.raw.toFixed(2)}</div>
        </div>
      ))}
    </div>
  );
}

export function Bars({ rows, max, color = "var(--flow)" }: { rows: { label: string; value: number; sub?: string; color?: string }[]; max?: number; color?: string }) {
  const m = max ?? Math.max(...rows.map((r) => r.value), 0.001);
  return (
    <div className="space-y-2">
      {rows.map((r) => (
        <div key={r.label} className="grid grid-cols-[150px_1fr_auto] items-center gap-3">
          <div className="truncate text-[12px] text-[var(--mute)]">{r.label}</div>
          <div className="h-[8px] rounded bg-[var(--ink-2)]">
            <div className="h-full rounded" style={{ width: `${Math.max(1, (r.value / m) * 100)}%`, background: r.color ?? color, transition: "width .7s var(--ease)" }} />
          </div>
          <div className="mono text-[11px] text-[var(--bone)]">{r.sub ?? r.value.toFixed(2)}</div>
        </div>
      ))}
    </div>
  );
}
