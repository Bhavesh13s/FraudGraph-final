"use client";
import { animate, motion } from "motion/react";
import { useEffect, useRef, type ReactNode } from "react";

export function Num({ value, digits = 0, prefix = "", suffix = "" }: { value: number; digits?: number; prefix?: string; suffix?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const prev = useRef(0);
  useEffect(() => {
    const from = prev.current;
    prev.current = value;
    const c = animate(from, value, {
      duration: 0.7,
      ease: [0.22, 1, 0.36, 1],
      onUpdate: (v) => {
        if (ref.current) ref.current.textContent = `${prefix}${v.toFixed(digits)}${suffix}`;
      },
    });
    return () => c.stop();
  }, [value, digits, prefix, suffix]);
  return <span ref={ref} className="mono">{`${prefix}${value.toFixed(digits)}${suffix}`}</span>;
}

export function Kpi({ label, children, hint, tone }: { label: string; children: ReactNode; hint?: ReactNode; tone?: "hot" | "flow" | "warn" }) {
  const c = tone === "hot" ? "var(--hot)" : tone === "flow" ? "var(--flow)" : tone === "warn" ? "var(--warn)" : "var(--bone)";
  return (
    <div className="min-w-0">
      <div className="eyebrow">{label}</div>
      <div className="mt-1 text-[26px] leading-none" style={{ color: c, fontFamily: "var(--font-display)" }}>
        {children}
      </div>
      {hint && <div className="mt-1 text-[11px] text-[var(--dim)]">{hint}</div>}
    </div>
  );
}

export function Conf({ c }: { c: string | null | undefined }) {
  const k = c === "high" ? "pill pill-high" : c === "medium" ? "pill pill-medium" : "pill";
  return <span className={k}>{c ?? "—"}</span>;
}
export function StatusPill({ s }: { s: string }) {
  const tone = s === "confirmed" ? "pill pill-high" : s === "reviewing" ? "pill pill-medium" : s === "new" ? "pill pill-flow" : "pill";
  return <span className={tone}>{s.replace("_", " ")}</span>;
}

export function Section({ title, kicker, right, children, className = "" }: { title: string; kicker?: string; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <motion.section initial={{ opacity: 0, y: 14 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, margin: "-40px" }} transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }} className={`panel p-5 ${className}`}>
      <div className="mb-4 flex items-end justify-between gap-4">
        <div>
          {kicker && <div className="eyebrow mb-1">{kicker}</div>}
          <h2 className="display text-[22px] leading-tight">{title}</h2>
        </div>
        {right}
      </div>
      {children}
    </motion.section>
  );
}

export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <circle cx="6" cy="9" r="2.6" fill="var(--flow)" />
      <circle cx="6" cy="23" r="2.6" fill="var(--flow)" />
      <circle cx="16" cy="16" r="4" fill="var(--hot)" />
      <circle cx="26" cy="9" r="2.6" fill="var(--bone)" />
      <circle cx="26" cy="23" r="2.6" fill="var(--bone)" />
      <path d="M8 10l5.5 4M8 22l5.5-4M19 14.5l5-4M19 17.5l5 4" stroke="var(--mute)" strokeWidth="1.2" fill="none" />
      <circle cx="16" cy="16" r="8" fill="none" stroke="var(--hot)" strokeOpacity=".4" strokeDasharray="2 3" />
    </svg>
  );
}
