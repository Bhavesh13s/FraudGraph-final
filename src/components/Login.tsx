"use client";
import { motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { ApiError, api, useStore, type User } from "@/lib/client";
import { Logo } from "./ui";

function Backdrop() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current!;
    const ctx = cv.getContext("2d")!;
    let raf = 0;
    const fit = () => {
      cv.width = cv.clientWidth * 1.5;
      cv.height = cv.clientHeight * 1.5;
    };
    fit();
    window.addEventListener("resize", fit);
    // a decorative fan-in → hub → fan-out lens; the real renderer lives in the product
    const draw = (ts: number) => {
      const t = ts / 1000;
      const { width: W, height: H } = cv;
      ctx.clearRect(0, 0, W, H);
      const cx = W * 0.42, cy = H * 0.5;
      const L = Array.from({ length: 9 }, (_, i) => [cx - W * 0.26, cy + (i - 4) * H * 0.075] as const);
      const R = Array.from({ length: 9 }, (_, i) => [cx + W * 0.26, cy + (i - 4) * H * 0.075] as const);
      const flows = (a: readonly [number, number], b: readonly [number, number], col: string, k: number) => {
        ctx.strokeStyle = col + "22";
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.quadraticCurveTo((a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + (a[1] < b[1] ? -20 : 20), b[0], b[1]); ctx.stroke();
        const p = (t * 0.25 + k * 0.37) % 1;
        const x = (1 - p) * (1 - p) * a[0] + 2 * (1 - p) * p * ((a[0] + b[0]) / 2) + p * p * b[0];
        const y = (1 - p) * (1 - p) * a[1] + 2 * (1 - p) * p * ((a[1] + b[1]) / 2 + (a[1] < b[1] ? -20 : 20)) + p * p * b[1];
        ctx.globalCompositeOperation = "lighter";
        ctx.fillStyle = col; ctx.beginPath(); ctx.arc(x, y, 3, 0, 7); ctx.fill();
        ctx.globalCompositeOperation = "source-over";
      };
      L.forEach((p, i) => { flows(p, [cx, cy], "#4ff0c2", i); ctx.fillStyle = "#4ff0c2"; ctx.beginPath(); ctx.arc(p[0], p[1], 4, 0, 7); ctx.fill(); });
      R.forEach((p, i) => { flows([cx, cy], p, "#ff8a5e", i + 3); ctx.fillStyle = "#ff8a5e"; ctx.beginPath(); ctx.arc(p[0], p[1], 4, 0, 7); ctx.fill(); });
      for (let i = 0; i < 3; i++) {
        const ph = (t * 0.4 + i / 3) % 1;
        ctx.strokeStyle = `rgba(255,77,46,${(1 - ph) * 0.5})`;
        ctx.beginPath(); ctx.arc(cx, cy, 14 + ph * 90, 0, 7); ctx.stroke();
      }
      ctx.fillStyle = "#ff4d2e"; ctx.beginPath(); ctx.arc(cx, cy, 11, 0, 7); ctx.fill();
      ctx.fillStyle = "#07080a"; ctx.beginPath(); ctx.arc(cx, cy, 4, 0, 7); ctx.fill();
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", fit);
    };
  }, []);
  return <canvas ref={ref} className="absolute inset-0 h-full w-full opacity-70" />;
}

export default function Login() {
  const setUser = useStore((s) => s.setUser);
  const [u, setU] = useState("analyst");
  const [p, setP] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [shake, setShake] = useState(0);

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ user: User }>("/api/auth/login", { method: "POST", body: JSON.stringify({ username: u, password: p }) });
      setUser(r.user);
    } catch (x) {
      setErr(x instanceof ApiError ? x.message : "Could not sign in");
      setShake((s) => s + 1);
    }
    setBusy(false);
  };

  return (
    <div className="relative grid h-full grid-cols-1 overflow-hidden bg-[var(--ink-0)] lg:grid-cols-[1.25fr_1fr]">
      <div className="grid-bg pointer-events-none absolute inset-0" />
      <div className="relative hidden overflow-hidden lg:block">
        <Backdrop />
        <div className="absolute bottom-14 left-14 max-w-[560px]">
          <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.8, ease: [0.22, 1, 0.36, 1] }}>
            <div className="eyebrow mb-4 flex items-center gap-2"><Logo size={18} /> FraudGraph · mule-ring detection</div>
            <h1 className="display text-[68px] leading-[0.98]">
              Follow the money.<br />
              <em className="text-[var(--hot)]">Show your work.</em>
            </h1>
            <p className="mt-5 max-w-[440px] text-[15px] leading-relaxed text-[var(--mute)]">
              Label-free detection of collect-and-disperse rings in UPI-style streams. Every alert carries its reasons, a counterfactual, and a tamper-evident audit trail. Analysts decide; the system recommends.
            </p>
          </motion.div>
        </div>
      </div>
      <div className="relative flex items-center justify-center p-8">
        <motion.form key={shake} onSubmit={submit} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0, x: shake ? [0, -9, 8, -5, 0] : 0 }} transition={{ duration: shake ? 0.4 : 0.7, ease: [0.22, 1, 0.36, 1] }} className="panel w-full max-w-[400px] p-8">
          <div className="mb-6 flex items-center gap-3"><Logo size={28} /><div className="display text-[26px]">Sign in</div></div>
          <label className="eyebrow mb-1.5 block">Username</label>
          <input type="text" value={u} onChange={(e) => setU(e.target.value)} autoComplete="username" autoFocus />
          <label className="eyebrow mb-1.5 mt-4 block">Password</label>
          <input type="password" value={p} onChange={(e) => setP(e.target.value)} autoComplete="current-password" />
          {err && <div role="alert" className="mono mt-3 rounded-md border border-[var(--hot)]/40 bg-[var(--hot-soft)] px-3 py-2 text-[11.5px] text-[var(--hot)]">{err}</div>}
          <button className="btn btn-hot mt-6 w-full justify-center !h-10" disabled={busy || !p}>{busy ? "Verifying…" : "Enter the Signal Room"}</button>
          <div className="mt-6 rounded-lg border border-dashed border-[var(--line-2)] p-3.5 text-[11.5px] leading-relaxed text-[var(--mute)]">
            <div className="eyebrow mb-1.5 !text-[var(--warn)]">Demo workspace</div>
            Provisioned for this preview (production disables this with <span className="mono">FG_DEMO_MODE=0</span>).
            <div className="mt-2 space-y-1.5">
              {[["analyst", "fraudgraph-analyst-2026"], ["admin", "fraudgraph-admin-2026"]].map(([a, b]) => (
                <button type="button" key={a} onClick={() => { setU(a); setP(b); }} className="mono flex w-full items-center justify-between rounded-md border border-[var(--line)] bg-[var(--ink-0)] px-2.5 py-1.5 text-left text-[11px] hover:border-[var(--flow)]">
                  <span>{a} · {b}</span><span className="text-[var(--flow)]">fill</span>
                </button>
              ))}
            </div>
          </div>
        </motion.form>
      </div>
    </div>
  );
}
