"use client";
import { AnimatePresence, motion } from "motion/react";
import { Command } from "cmdk";
import dynamic from "next/dynamic";
import { useEffect, useState, type ReactNode } from "react";
import { openCase, reviewRing } from "@/lib/actions";
import { api, fmtClock, fmtDay, useLiveFeed, useStore, type AlertItem, type User, type View } from "@/lib/client";
import Login from "./Login";
import { Logo } from "./ui";

const Radar = dynamic(() => import("./Radar"), { ssr: false });
const QueueView = dynamic(() => import("./QueueView"), { ssr: false });
const LabView = dynamic(() => import("./LabView"), { ssr: false });
const PlannerView = dynamic(() => import("./PlannerView"), { ssr: false });
const GovernanceView = dynamic(() => import("./GovernanceView"), { ssr: false });

const NAV: { id: View; label: string; key: string; icon: ReactNode }[] = [
  { id: "radar", label: "Radar", key: "1", icon: <path d="M12 3a9 9 0 1 0 9 9M12 12l6-6M12 7a5 5 0 1 0 5 5" /> },
  { id: "queue", label: "Queue", key: "2", icon: <path d="M4 6h16M4 12h16M4 18h10" /> },
  { id: "lab", label: "Lab", key: "3", icon: <path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-9V3M8 15h8" /> },
  { id: "planner", label: "Planner", key: "4", icon: <path d="M5 21V10M12 21V4M19 21v-8M3 21h18" /> },
  { id: "governance", label: "Governance", key: "5", icon: <path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3zM9 12l2 2 4-4" /> },
];

export default function App() {
  const user = useStore((s) => s.user);
  const setUser = useStore((s) => s.setUser);
  const [booting, setBooting] = useState(true);
  useEffect(() => {
    api<{ user: User }>("/api/auth/me")
      .then((r) => setUser(r.user))
      .catch(() => setUser(null))
      .finally(() => setBooting(false));
  }, [setUser]);

  if (booting) return <div className="grid h-full place-items-center"><Logo size={40} /></div>;
  if (!user) return <Login />;
  return <Shell user={user} />;
}

function Shell({ user }: { user: User }) {
  useLiveFeed(true);
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  const metrics = useStore((s) => s.metrics);
  const conn = useStore((s) => s.conn);
  const setUser = useStore((s) => s.setUser);
  const palette = useStore((s) => s.palette);
  const setPalette = useStore((s) => s.setPalette);
  const select = useStore((s) => s.select);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette(!useStore.getState().palette);
        return;
      }
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || useStore.getState().palette) return;
      const st = useStore.getState();
      const n = NAV.find((x) => x.key === e.key);
      if (n && !e.metaKey && !e.ctrlKey) return setView(n.id);
      if (e.key === "Escape") return select(null);
      const ring = st.selection.ringId;
      if (ring && ["r", "c", "f"].includes(e.key.toLowerCase()) && !e.metaKey && !e.ctrlKey) {
        void reviewRing(ring, e.key.toLowerCase() === "r" ? "reviewing" : e.key.toLowerCase() === "c" ? "confirmed" : "false_positive");
      }
      if (e.key === "j" || e.key === "k") {
        const rings = new Map<string, number>();
        for (const x of st.nodes.values()) if (x.r && x.s === "primary") rings.set(x.r, Math.max(rings.get(x.r) ?? 0, x.f ?? 0));
        const order = [...rings.entries()].sort((a, b) => b[1] - a[1]).map((x) => x[0]);
        if (!order.length) return;
        const i = ring ? order.indexOf(ring) : -1;
        const next = order[(i + (e.key === "j" ? 1 : -1) + order.length) % order.length];
        const hub = [...st.nodes.values()].find((x) => x.r === next && x.role === "hub");
        select({ ringId: next, account: hub?.id ?? null, alertId: hub?.a ?? null });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setPalette, setView, select]);

  const logout = async () => {
    await api("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    setUser(null);
  };

  return (
    <div className="flex h-full">
      <nav className="flex w-[64px] shrink-0 flex-col items-center gap-1 border-r border-[var(--line)] bg-[var(--ink-1)] py-4" aria-label="Primary">
        <div className="mb-5"><Logo size={28} /></div>
        {NAV.map((n) => (
          <button key={n.id} onClick={() => setView(n.id)} title={`${n.label} (${n.key})`} aria-label={n.label} aria-current={view === n.id} className="focusable group relative grid h-11 w-11 place-items-center rounded-xl transition">
            {view === n.id && <motion.span layoutId="navglow" className="absolute inset-0 rounded-xl border border-[var(--line-2)] bg-[var(--ink-3)]" transition={{ type: "spring", stiffness: 420, damping: 34 }} />}
            {view === n.id && <motion.span layoutId="navbar" className="absolute -left-[13px] h-5 w-[3px] rounded-r bg-[var(--hot)]" />}
            <svg className="relative" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke={view === n.id ? "var(--bone)" : "var(--mute)"} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">{n.icon}</svg>
          </button>
        ))}
        <div className="mt-auto flex flex-col items-center gap-2">
          <button className="btn btn-ghost !h-9 !w-9 justify-center !px-0" onClick={() => setPalette(true)} title="Command palette (⌘K)" aria-label="Command palette"><span className="kbd">⌘K</span></button>
          <button onClick={logout} title={`Sign out ${user.username}`} aria-label="Sign out" className="focusable grid h-9 w-9 place-items-center rounded-full border border-[var(--line-2)] bg-[var(--ink-2)] mono text-[11px] uppercase text-[var(--bone)] hover:border-[var(--hot)]">{user.username.slice(0, 2)}</button>
        </div>
      </nav>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-[52px] shrink-0 items-center justify-between border-b border-[var(--line)] bg-[var(--ink-1)]/80 px-5 backdrop-blur">
          <div className="flex items-center gap-4">
            <div className="display text-[20px]">{NAV.find((n) => n.id === view)?.label}</div>
            <div className="hidden items-center gap-1.5 md:flex">
              {(metrics?.windows ?? [15, 60]).map((w) => <span key={w} className="pill">{w}m window</span>)}
              <span className="pill">45s cycle</span>
              {metrics?.paused && <span className="pill pill-medium">paused</span>}
            </div>
          </div>
          <div className="flex items-center gap-5">
            <div className="hidden items-center gap-2 text-[11px] text-[var(--mute)] md:flex">
              <span>×{metrics?.speed ?? 15} sim speed</span>
              <span className="text-[var(--dim)]">·</span>
              <span>simulated UPI stream</span>
            </div>
            <div className="mono text-right leading-tight">
              <div className="text-[15px] text-[var(--bone)]">{fmtClock(metrics?.t ?? 0)}</div>
              <div className="text-[9.5px] tracking-widest text-[var(--dim)]">{fmtDay(metrics?.t ?? 0)} · IST</div>
            </div>
            <div className="flex items-center gap-2 text-[11px]">
              <span className="live-dot" style={conn === "live" ? undefined : { background: "var(--warn)", boxShadow: "0 0 10px var(--warn)" }} />
              <span className="mono uppercase tracking-widest text-[var(--mute)]">{conn}</span>
            </div>
          </div>
        </header>
        <main className="relative min-h-0 flex-1">
          <AnimatePresence mode="wait">
            <motion.div key={view} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.25 }} className="absolute inset-0">
              {view === "radar" && <Radar />}
              {view === "queue" && <QueueView />}
              {view === "lab" && <LabView />}
              {view === "planner" && <PlannerView />}
              {view === "governance" && <GovernanceView />}
            </motion.div>
          </AnimatePresence>
        </main>
      </div>
      <Palette open={palette} onClose={() => setPalette(false)} user={user} />
    </div>
  );
}

function Palette({ open, onClose, user }: { open: boolean; onClose: () => void; user: User }) {
  const setView = useStore((s) => s.setView);
  const select = useStore((s) => s.select);
  const sel = useStore((s) => s.selection);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  useEffect(() => {
    if (open) api<{ alerts: AlertItem[] }>("/api/alerts?status=new,reviewing&limit=60").then((r) => setAlerts(r.alerts)).catch(() => undefined);
  }, [open]);
  const go = (fn: () => void) => () => {
    fn();
    onClose();
  };
  return (
    <AnimatePresence>
      {open && (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-50 grid place-items-start justify-center bg-black/60 pt-[14vh] backdrop-blur-sm" onMouseDown={onClose}>
          <motion.div initial={{ y: -14, scale: 0.97, opacity: 0 }} animate={{ y: 0, scale: 1, opacity: 1 }} exit={{ y: -8, opacity: 0 }} transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }} className="w-[620px] max-w-[92vw] overflow-hidden rounded-2xl border border-[var(--line-2)] bg-[var(--ink-1)] shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
            <Command label="Command palette" loop onKeyDown={(e) => e.key === "Escape" && onClose()}>
              <Command.Input autoFocus placeholder="Jump to a ring, account, view or action…" />
              <Command.List>
                <Command.Empty>No match.</Command.Empty>
                <Command.Group heading="Navigate">
                  {NAV.map((n) => <Command.Item key={n.id} value={`go ${n.label}`} onSelect={go(() => setView(n.id))}>{n.label}<span className="kbd ml-auto">{n.key}</span></Command.Item>)}
                </Command.Group>
                {sel.ringId && (
                  <Command.Group heading={`Selected ring ${sel.ringId}`}>
                    <Command.Item value="review ring" onSelect={go(() => void reviewRing(sel.ringId!, "reviewing"))}>Start review<span className="kbd ml-auto">R</span></Command.Item>
                    <Command.Item value="confirm ring" onSelect={go(() => void reviewRing(sel.ringId!, "confirmed"))}>Confirm ring<span className="kbd ml-auto">C</span></Command.Item>
                    <Command.Item value="false positive ring" onSelect={go(() => void reviewRing(sel.ringId!, "false_positive"))}>Mark false positive<span className="kbd ml-auto">F</span></Command.Item>
                    <Command.Item value="case file export" onSelect={go(() => openCase(sel.ringId!))}>Open case file (Paper Trail)</Command.Item>
                  </Command.Group>
                )}
                <Command.Group heading="Open alerts">
                  {alerts.slice(0, 40).map((a) => (
                    <Command.Item key={a.id} value={`${a.ringId} ${a.account} ${a.confidence}`} onSelect={go(() => { setView("radar"); select({ ringId: a.ringId, account: a.account, alertId: a.id }); })}>
                      <span className="mono text-[var(--hot)]">{a.ringId}</span><span className="mono truncate">{a.account}</span><span className="mono ml-auto text-[var(--dim)]">{a.score.toFixed(2)}</span>
                    </Command.Item>
                  ))}
                </Command.Group>
                <Command.Group heading="Actions">
                  <Command.Item value="export csv alerts" onSelect={go(() => window.open("/api/reports/export", "_blank"))}>Export alerts CSV</Command.Item>
                  {user.role === "admin" && <Command.Item value="pause resume engine" onSelect={go(async () => { const m = useStore.getState().metrics; await api("/api/settings", { method: "PUT", body: JSON.stringify({ paused: !m?.paused }) }); })}>Pause / resume stream</Command.Item>}
                </Command.Group>
              </Command.List>
            </Command>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
