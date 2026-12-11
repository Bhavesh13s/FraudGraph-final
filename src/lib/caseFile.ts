// "Paper Trail" case file: light, print-first HTML (use Print → Save as PDF). Built from persisted state only.
import { asc, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { alertEvents, alerts, rings } from "@/db/schema";

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const when = (t: number) => new Date(t * 1000).toISOString().replace("T", " ").slice(0, 19) + " UTC (simulated clock)";
const inr = (x: number) => "₹" + Math.round(x).toLocaleString("en-IN");

interface Feat { key: string; label: string; raw: number; contribution: number }

export async function renderCase(ringId: string, actor: string, autoprint: boolean): Promise<string | null> {
  const r = (await db.select().from(rings).where(eq(rings.ringId, ringId)))[0];
  if (!r) return null;
  const al = await db.select().from(alerts).where(eq(alerts.ringId, ringId)).orderBy(desc(alerts.score));
  const ev = await db.select().from(alertEvents).where(eq(alertEvents.ringId, ringId)).orderBy(asc(alertEvents.id));
  const snap = (r.snapshot ?? { edges: [], txs: [] }) as { edges: { s: string; r: string; n: number; amt: number }[]; txs: { t: number; s: string; r: string; amt: number }[] };
  const txs = snap.txs.slice().sort((a, b) => a.t - b.t);
  const t0 = txs[0]?.t ?? r.firstT;
  const t1 = txs[txs.length - 1]?.t ?? r.lastT;
  const span = Math.max(1, t1 - t0);
  const hubIn = txs.filter((x) => x.r === r.hub).reduce((a, x) => a + x.amt, 0);
  const hubOut = txs.filter((x) => x.s === r.hub).reduce((a, x) => a + x.amt, 0);
  const W = 720;
  const dots = txs
    .map((x) => {
      const cx = 10 + ((x.t - t0) / span) * (W - 20);
      const kind = x.r === r.hub ? "in" : x.s === r.hub ? "out" : "mid";
      const cy = kind === "in" ? 30 : kind === "out" ? 90 : 60;
      const rad = Math.max(2.5, Math.min(7, Math.sqrt(x.amt) / 40));
      const col = kind === "in" ? "#1f6f5c" : kind === "out" ? "#b3402a" : "#6b6b6b";
      return `<circle cx="${cx.toFixed(1)}" cy="${cy}" r="${rad.toFixed(1)}" fill="${col}" fill-opacity=".75"/>`;
    })
    .join("");
  const timeline = `<svg viewBox="0 0 ${W} 120" width="100%" role="img" aria-label="Money-flow timeline"><line x1="10" x2="${W - 10}" y1="60" y2="60" stroke="#ccc"/><text x="10" y="14" font-size="9" fill="#1f6f5c">INFLOW to hub</text><text x="10" y="112" font-size="9" fill="#b3402a">OUTFLOW from hub</text>${dots}<text x="10" y="76" font-size="8" fill="#888">${esc(when(t0))}</text><text x="${W - 10}" y="76" font-size="8" fill="#888" text-anchor="end">${esc(when(t1))}</text></svg>`;
  const rows = al
    .map((a) => {
      const ex = (a.explanation ?? {}) as { features?: Feat[]; narrative?: string; counterfactual?: { sentence?: string } };
      const top = (ex.features ?? []).slice(0, 4).map((f) => `<li>${esc(f.label)}: <b>${esc(Number(f.raw).toFixed(2))}</b> <span class="mut">(contribution ${f.contribution.toFixed(1)})</span></li>`).join("");
      return `<section class="acct"><h4>${esc(a.account)} <span class="pill ${esc(a.confidence)}">${esc(a.confidence)}</span> <span class="pill st">${esc(a.status)}</span>${a.kind !== "primary" ? ' <span class="pill st">peripheral · association only</span>' : ""}</h4>
      <p class="mut">Alert #${a.id} · score ${a.score.toFixed(2)}/5${a.gdi ? ` · GDI ${a.gdi.toFixed(2)}` : ""}${a.reviewer ? ` · reviewer ${esc(a.reviewer)}` : ""}</p>
      <p>${esc(ex.narrative ?? "")}</p>${top ? `<ul>${top}</ul>` : ""}<p class="cf"><b>Counterfactual.</b> ${esc(ex.counterfactual?.sentence ?? "")}</p></section>`;
    })
    .join("");
  const audit = ev.map((e) => `<tr><td>${esc(when(e.t))}</td><td>${esc(e.event)}</td><td>${esc(e.fromStatus ?? "")} → ${esc(e.toStatus ?? "")}</td><td>${esc(e.actor)}</td><td class="mono">${esc(e.hash.slice(0, 12))}</td></tr>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Case ${esc(ringId)} — FraudGraph Paper Trail</title>
<style>
@page{size:A4;margin:16mm}
body{font:13px/1.55 "Iowan Old Style",Georgia,serif;color:#1b1a17;background:#f6f2e9;max-width:820px;margin:0 auto;padding:36px 28px}
h1{font-size:30px;margin:0 0 4px;letter-spacing:-.01em} h2{font-size:15px;text-transform:uppercase;letter-spacing:.12em;border-bottom:1px solid #1b1a17;padding-bottom:4px;margin-top:30px} h4{margin:0 0 2px;font-size:14px}
.mut{color:#7a766b}.mono{font-family:ui-monospace,Menlo,monospace;font-size:11px}
table{width:100%;border-collapse:collapse;font-size:12px} td,th{border-bottom:1px solid #d9d3c3;padding:5px 6px;text-align:left}
.kpi{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}.kpi div{border:1px solid #1b1a17;padding:8px 10px;background:#fffdf7}.kpi b{display:block;font-size:20px}
.pill{font:600 10px/1 system-ui;padding:3px 7px;border-radius:99px;border:1px solid #1b1a17;text-transform:uppercase;letter-spacing:.06em}.pill.high{background:#b3402a;color:#fff;border-color:#b3402a}.pill.medium{background:#e9b44c}.pill.st{background:#fffdf7}
.acct{border-left:3px solid #1b1a17;padding:4px 0 4px 12px;margin:14px 0;break-inside:avoid}.cf{background:#fffdf7;border:1px dashed #9a937f;padding:6px 8px}
.lim{background:#fffdf7;border:1px solid #1b1a17;padding:10px 14px}
.bar{display:flex;justify-content:space-between;font:11px system-ui;color:#7a766b;border-bottom:2px solid #1b1a17;padding-bottom:8px;margin-bottom:18px}
button{font:600 12px system-ui;padding:8px 14px;border:1px solid #1b1a17;background:#1b1a17;color:#f6f2e9;cursor:pointer}@media print{button{display:none}body{background:#fff}}
</style></head><body>
<div class="bar"><span>FRAUDGRAPH · PAPER TRAIL</span><span>Prepared for: suspicious-transaction report attachment</span><span>Exported by ${esc(actor)}</span></div>
<button onclick="window.print()">Print / Save as PDF</button>
<h1>Case file ${esc(ringId)}</h1><p class="mut">Hub account <b class="mono">${esc(r.hub)}</b> · first observed ${esc(when(r.firstT))} · last update ${esc(when(r.lastT))}</p>
<h2>Summary</h2>
<div class="kpi"><div><b>${r.size}</b>accounts in ring</div><div><b>${r.risk.toFixed(2)}</b>ring risk (0–4.5)</div><div><b>${inr(hubIn)}</b>received by hub</div><div><b>${hubIn ? Math.round((hubOut / hubIn) * 100) : 0}%</b>forwarded onward</div></div>
<p>The structure shows funds collected from many senders into one intermediary and dispersed to recipient accounts within minutes. Hub concentration is ${r.hubConc.toFixed(2)}. ${al.length} alert(s) are linked to this ring; statuses are recorded in the audit trail below. This document is a decision-support summary generated from measured features. It is <b>not</b> a determination of fraud.</p>
<h2>Money-flow timeline</h2>${timeline}
<h2>Participating accounts &amp; explanations</h2>${rows || "<p class='mut'>No alerts recorded.</p>"}
<h2>Audit trail (tamper-evident hash chain)</h2><table><tr><th>When</th><th>Event</th><th>Transition</th><th>Actor</th><th>Hash</th></tr>${audit}</table>
<h2>Statement of limitations</h2>
<div class="lim"><ul><li>Scores are population-relative percentiles within a rolling window; a high score means “unusual compared with its peers right now”, not proof of wrongdoing.</li><li>Peripheral accounts are flagged by association with a hub and carry no independent evidence.</li><li>Verified merchants are excluded from scoring by design.</li><li>Analysts, not the system, decide whether to freeze accounts or file a report. The system never takes enforcement action.</li><li>Transaction data in this deployment comes from a labelled simulator.</li></ul></div>
${autoprint ? "<script>setTimeout(()=>window.print(),400)</script>" : ""}
</body></html>`;
}
