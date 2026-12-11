"use client";
import { motion } from "motion/react";
import { useEffect, useMemo, useState } from "react";
import { reviewAlert } from "@/lib/actions";
import { ago, api, short, useStore, type AlertItem } from "@/lib/client";
import { Conf, Section, StatusPill } from "./ui";

interface Queue {
  method: string;
  reason: string;
  learned: { active: boolean; reasons: string[]; confirmed: number; falsePositive: number; distinctAccounts: number; cvAuc: number | null };
  items: AlertItem[];
}
const FILTERS = ["open", "new", "reviewing", "confirmed", "false_positive", "auto_closed", "all"];

export default function QueueView() {
  const tick = useStore((s) => s.alertsTick);
  const setView = useStore((s) => s.setView);
  const select = useStore((s) => s.select);
  const [filter, setFilter] = useState("open");
  const [kind, setKind] = useState("");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ k: keyof AlertItem; dir: 1 | -1 }>({ k: "score", dir: -1 });
  const [rows, setRows] = useState<AlertItem[]>([]);
  const [t, setT] = useState(0);
  const [queue, setQueue] = useState<Queue | null>(null);
  const [cursor, setCursor] = useState(0);

  useEffect(() => {
    const h = setTimeout(async () => {
      const st = filter === "open" ? "new,reviewing" : filter;
      const r = await api<{ alerts: AlertItem[]; t: number }>(`/api/alerts?status=${st}&limit=400${kind ? `&kind=${kind}` : ""}`);
      setRows(r.alerts);
      setT(r.t);
      api<Queue>("/api/feedback/queue").then(setQueue).catch(() => undefined);
    }, 250);
    return () => clearTimeout(h);
  }, [filter, kind, tick]);

  const list = useMemo(() => {
    const f = rows.filter((a) => !q || `${a.account} ${a.ringId}`.toLowerCase().includes(q.toLowerCase()));
    return f.sort((a, b) => {
      const x = a[sort.k] as number | string | null;
      const y = b[sort.k] as number | string | null;
      return (x! > y! ? 1 : x! < y! ? -1 : 0) * sort.dir;
    });
  }, [rows, q, sort]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || useStore.getState().palette) return;
      if (e.key === "ArrowDown" || e.key === "n") setCursor((c) => Math.min(list.length - 1, c + 1));
      if (e.key === "ArrowUp" || e.key === "p") setCursor((c) => Math.max(0, c - 1));
      if (e.key === "Enter" && list[cursor]) open(list[cursor]);
      if (e.key === "/") {
        e.preventDefault();
        document.getElementById("qsearch")?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const open = (a: AlertItem) => {
    select({ ringId: a.ringId, account: a.account, alertId: a.id });
    setView("radar");
  };
  const th = (k: keyof AlertItem, label: string) => (
    <th onClick={() => setSort((s) => ({ k, dir: s.k === k ? (s.dir === 1 ? -1 : 1) : -1 }))} style={{ cursor: "pointer" }}>
      {label} {sort.k === k ? (sort.dir === 1 ? "↑" : "↓") : ""}
    </th>
  );

  return (
    <div className="grid h-full grid-cols-[1fr_400px] gap-4 overflow-hidden p-4">
      <div className="panel flex min-h-0 flex-col overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--line)] p-3">
          {FILTERS.map((f) => (
            <button key={f} onClick={() => setFilter(f)} className={`pill focusable cursor-pointer ${filter === f ? "pill-flow" : ""}`}>{f.replace("_", " ")}</button>
          ))}
          <select value={kind} onChange={(e) => setKind(e.target.value)} className="ml-2 h-7 rounded-md border border-[var(--line-2)] bg-[var(--ink-0)] px-2 text-[11px]" aria-label="Alert kind">
            <option value="">all kinds</option>
            <option value="primary">primary</option>
            <option value="peripheral_structural">peripheral</option>
          </select>
          <input id="qsearch" type="text" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search account or ring ( / )" className="!h-7 !w-[220px] !text-[12px]" />
          <button className="btn ml-auto !h-7" onClick={() => window.open("/api/reports/export", "_blank")}>Export CSV</button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          <table className="t">
            <thead>
              <tr>{th("id", "#")}{th("account", "Account")}{th("ringId", "Ring")}{th("kind", "Kind")}{th("confidence", "Conf.")}{th("score", "Score")}{th("gdi", "GDI")}{th("scale", "Win")}{th("updatedT", "Updated")}{th("status", "Status")}</tr>
            </thead>
            <tbody>
              {list.map((a, i) => (
                <motion.tr key={a.id} layout="position" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className={`row ${i === cursor ? "sel" : ""}`} onClick={() => open(a)} onMouseEnter={() => setCursor(i)}>
                  <td className="mono text-[var(--dim)]">{a.id}</td>
                  <td className="mono">{short(a.account, 26)}</td>
                  <td className="mono text-[var(--hot)]">{a.ringId}</td>
                  <td className="text-[11.5px] text-[var(--mute)]">{a.kind === "primary" ? "scored" : "peripheral"}</td>
                  <td><Conf c={a.confidence} /></td>
                  <td>
                    <div className="flex items-center gap-2">
                      <div className="h-[4px] w-12 rounded bg-[var(--ink-3)]"><div className="h-full rounded" style={{ width: `${(a.score / 5) * 100}%`, background: "linear-gradient(90deg,var(--warn),var(--hot))" }} /></div>
                      <span className="mono text-[11.5px]">{a.score.toFixed(2)}</span>
                    </div>
                  </td>
                  <td className="mono text-[var(--mute)]">{a.gdi?.toFixed(2) ?? "—"}</td>
                  <td className="mono text-[var(--mute)]">{a.scale ? `${a.scale}m` : "—"}</td>
                  <td className="mono text-[11px] text-[var(--dim)]">{ago(t, a.updatedT)}</td>
                  <td><StatusPill s={a.status} /></td>
                </motion.tr>
              ))}
            </tbody>
          </table>
          {list.length === 0 && <div className="p-10 text-center text-[var(--mute)]">Nothing here yet.</div>}
        </div>
        <div className="flex items-center gap-4 border-t border-[var(--line)] px-4 py-2 text-[11px] text-[var(--dim)]">
          <span>{list.length} alerts</span>
          <span><span className="kbd">↑</span> <span className="kbd">↓</span> move · <span className="kbd">Enter</span> open on radar · <span className="kbd">/</span> search</span>
        </div>
      </div>

      <div className="min-h-0 space-y-4 overflow-y-auto pr-1">
        <Section title="Most informative next review" kicker="Active learning">
          {!queue && <div className="shimmer h-24 rounded-lg bg-[var(--ink-2)]" />}
          {queue && (
            <>
              <div className="mb-3 rounded-lg border border-[var(--line)] bg-[var(--ink-2)] p-3 text-[11.5px] leading-relaxed text-[var(--mute)]">
                <span className="pill pill-flow mr-2">{queue.method}</span>
                {queue.reason}
              </div>
              <div className="space-y-2">
                {queue.items.slice(0, 6).map((a) => (
                  <div key={a.id} className="rounded-lg border border-[var(--line)] p-3">
                    <div className="flex items-center justify-between gap-2">
                      <button className="mono truncate text-left text-[12px] hover:text-[var(--flow)]" onClick={() => open(a)}>{short(a.account, 26)}</button>
                      <span className="mono text-[11px] text-[var(--warn)]">u {(a.uncertainty ?? 0).toFixed(2)}</span>
                    </div>
                    <div className="mt-1.5 flex items-center gap-2">
                      <div className="h-[3px] flex-1 rounded bg-[var(--ink-3)]"><div className="h-full rounded bg-[var(--warn)]" style={{ width: `${(a.uncertainty ?? 0) * 100}%` }} /></div>
                      <button className="btn !h-6 !px-2 text-[11px]" onClick={() => reviewAlert(a.id, "confirmed")}>Confirm</button>
                      <button className="btn !h-6 !px-2 text-[11px]" onClick={() => reviewAlert(a.id, "false_positive")}>FP</button>
                    </div>
                  </div>
                ))}
                {queue.items.length === 0 && <div className="text-[12px] text-[var(--dim)]">No open scored alerts.</div>}
              </div>
            </>
          )}
        </Section>
        <Section title="Learned signal" kicker="Self-gating">
          {queue && (
            <div className="space-y-2 text-[12px]">
              <div className="flex items-center gap-2">
                <span className={`pill ${queue.learned.active ? "pill-flow" : "pill-medium"}`}>{queue.learned.active ? "active" : "inactive"}</span>
                <span className="mono text-[var(--mute)]">{queue.learned.confirmed} confirmed · {queue.learned.falsePositive} false-pos · {queue.learned.distinctAccounts} accounts</span>
              </div>
              {queue.learned.reasons.map((r) => <div key={r} className="rounded-md border border-dashed border-[var(--line-2)] px-3 py-2 text-[11.5px] text-[var(--mute)]">{r}</div>)}
              {queue.learned.cvAuc !== null && <div className="mono text-[var(--flow)]">grouped-CV AUC {queue.learned.cvAuc.toFixed(3)}</div>}
              <div className="text-[11px] text-[var(--dim)]">Gate: ≥50 labels per class from ≥5 distinct accounts and a grouped-CV AUC that beats the trivial baseline. Label here; see the label-efficiency curve in the Lab.</div>
            </div>
          )}
        </Section>
      </div>
    </div>
  );
}
