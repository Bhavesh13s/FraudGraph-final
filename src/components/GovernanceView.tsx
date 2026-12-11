"use client";
import { useCallback, useEffect, useState } from "react";
import { ApiError, api, fmtClock, useStore } from "@/lib/client";
import { Spark } from "./charts";
import { Kpi, Section } from "./ui";

interface Measured {
  co_hub: { f1Delta?: number; adversarial?: { attack: string; trials: number; without: number; with: number } | null } | null;
  burst_features: { vsSpec?: number | null; adversarial?: { attack: string; trials: number; without: number; with: number } | null } | null;
  account_age_features: { f1Delta?: number } | null;
  flow_through_feature: { f1Delta?: number } | null;
}
interface Settings {
  flags: Record<string, boolean>;
  minGdi: number;
  topSharePct: number;
  mode: "auto" | "manual";
  speed: number;
  paused: boolean;
  limits: { auto: number[]; manual: number[] };
  knobs: Record<string, unknown>;
  calibration: { lastRate: number | null; nDecisions: number; history: { t: number; rate: number | null; share: number; note: string; applied: boolean }[] };
  learned: { active: boolean; reasons: string[]; confirmed: number; falsePositive: number; distinctAccounts: number; cvAuc: number | null; weight: number };
  measured: Measured | null;
}
interface Ev { id: number; event: string; fromStatus: string | null; toStatus: string | null; actor: string; t: number; hash: string; ringId: string | null }

const FLAGS: { key: string; title: string; desc: string; cost: (m: Measured | null) => string | null }[] = [
  { key: "burst_features", title: "Burst features (3-minute sub-windows)", desc: "Peak activity, burst ratio and fan-in inside the peak sub-window. Targets the straddle_60 evasion.", cost: (m) => (m?.burst_features?.adversarial ? `straddle_60: ${m.burst_features.adversarial.without}/${m.burst_features.adversarial.trials} → ${m.burst_features.adversarial.with}/${m.burst_features.adversarial.trials} detected · F1(L1+2) ${m.burst_features.vsSpec != null ? (m.burst_features.vsSpec >= 0 ? "+" : "") + m.burst_features.vsSpec.toFixed(3) : "n/a"}` : null) },
  { key: "account_age_features", title: "Account age & dormancy features", desc: "Days since first seen and the dormancy gap before the burst. Targets low-history and dormant-awakening mules.", cost: (m) => (m?.account_age_features?.f1Delta != null ? `F1(L1+2) ${m.account_age_features.f1Delta >= 0 ? "+" : ""}${m.account_age_features.f1Delta.toFixed(3)} vs full set` : null) },
  { key: "flow_through_feature", title: "Flow-through (pass-through ratio)", desc: "Share of inflow value that left the account in the same window. Novel to this project; not in the original spec.", cost: (m) => (m?.flow_through_feature?.f1Delta != null ? `F1(L1+2) ${m.flow_through_feature.f1Delta >= 0 ? "+" : ""}${m.flow_through_feature.f1Delta.toFixed(3)} vs full set` : null) },
  { key: "co_hub", title: "Co-hub scoring (opt-in)", desc: "Treat 2–4 coordinated, similar-degree accounts as one logical hub. Closes diluted_hub at a measured cost elsewhere.", cost: (m) => (m?.co_hub ? `diluted_hub: ${m.co_hub.adversarial?.without ?? "?"}/${m.co_hub.adversarial?.trials ?? "?"} → ${m.co_hub.adversarial?.with ?? "?"}/${m.co_hub.adversarial?.trials ?? "?"} · cost: F1(L1+2) ${m.co_hub.f1Delta != null ? (m.co_hub.f1Delta >= 0 ? "+" : "") + m.co_hub.f1Delta.toFixed(3) : "n/a"}` : null) },
  { key: "learned_signal", title: "Learned signal in fusion", desc: "Blend the analyst-trained gradient-boosted model as a third percentile input (weight capped at 0.3). Self-gating.", cost: () => "see label-efficiency curve in the Lab" },
];

export default function GovernanceView() {
  const user = useStore((s) => s.user)!;
  const tick = useStore((s) => s.alertsTick);
  const isAdmin = user.role === "admin";
  const [s, setS] = useState<Settings | null>(null);
  const [ev, setEv] = useState<Ev[]>([]);
  const [verify, setVerify] = useState<{ ok: boolean; checked: number; brokenAtId: number | null } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [kill, setKill] = useState("analyst");

  const load = useCallback(async () => {
    setS(await api<Settings>("/api/settings"));
    setEv((await api<{ events: Ev[] }>("/api/audit?limit=14")).events);
  }, []);
  useEffect(() => {
    void load();
  }, [load, tick]);

  const put = async (patch: Record<string, unknown>) => {
    try {
      setS(await api<Settings>("/api/settings", { method: "PUT", body: JSON.stringify(patch) }));
      setNote(null);
    } catch (e) {
      setNote(e instanceof ApiError ? e.message : "failed");
    }
  };

  if (!s) return <div className="p-6"><div className="shimmer h-40 rounded-xl bg-[var(--ink-2)]" /></div>;
  const lim = s.mode === "manual" ? s.limits.manual : s.limits.auto;
  return (
    <div className="h-full overflow-y-auto p-5">
      <div className="mx-auto grid max-w-[1280px] grid-cols-[1.4fr_1fr] gap-4">
        <div className="space-y-4">
          <Section title="Detection switches" kicker="Every option shows its measured cost" right={!isAdmin && <span className="pill pill-medium">admin only</span>}>
            <div className="divide-y divide-[var(--line)]">
              {FLAGS.map((f) => (
                <div key={f.key} className="flex items-start justify-between gap-6 py-3.5">
                  <div className="min-w-0">
                    <div className="text-[14px] font-medium">{f.title}</div>
                    <div className="mt-0.5 text-[12px] leading-relaxed text-[var(--mute)]">{f.desc}</div>
                    {f.cost(s.measured) && <div className="mono mt-1.5 text-[11px] text-[var(--flow)]">measured · {f.cost(s.measured)}</div>}
                  </div>
                  <button role="switch" aria-label={f.title} aria-checked={s.flags[f.key]} disabled={!isAdmin} onClick={() => put({ flags: { [f.key]: !s.flags[f.key] } })} className={`focusable relative mt-1 h-6 w-11 shrink-0 rounded-full border transition ${s.flags[f.key] ? "border-[var(--flow)] bg-[var(--flow-soft)]" : "border-[var(--line-2)] bg-[var(--ink-2)]"} ${!isAdmin ? "opacity-50" : ""}`}>
                    <span className="absolute top-[2px] h-[18px] w-[18px] rounded-full bg-[var(--bone)] transition-all" style={{ left: s.flags[f.key] ? 22 : 2 }} />
                  </button>
                </div>
              ))}
            </div>
          </Section>

          <Section title="Alert budget & calibration" kicker="The system recommends · you set the pace">
            <div className="grid grid-cols-2 gap-8">
              <div>
                <div className="mb-2 flex items-center justify-between"><div className="eyebrow">Top share (per window, per cycle)</div><span className="mono text-[13px]">{s.topSharePct.toFixed(1)}%</span></div>
                <input type="range" min={lim[0]} max={lim[1]} step={0.5} value={s.topSharePct} disabled={!isAdmin} onChange={(e) => setS({ ...s, topSharePct: Number(e.target.value) })} onPointerUp={() => put({ topSharePct: s.topSharePct })} onKeyUp={() => put({ topSharePct: s.topSharePct })} aria-label="Top share percent" />
                <div className="mono mt-1 flex justify-between text-[10px] text-[var(--dim)]"><span>{lim[0]}%</span><span>{s.mode === "auto" ? "auto clamp" : "manual clamp"}</span><span>{lim[1]}%</span></div>
                <div className="mt-3 flex gap-2">
                  {(["auto", "manual"] as const).map((m) => <button key={m} disabled={!isAdmin} onClick={() => put({ mode: m })} className={`pill cursor-pointer ${s.mode === m ? "pill-flow" : ""}`}>{m}</button>)}
                </div>
              </div>
              <div>
                <div className="mb-2 flex items-center justify-between"><div className="eyebrow">Evidence floor (min GDI)</div><span className="mono text-[13px]">{s.minGdi.toFixed(2)}</span></div>
                <input type="range" min={0} max={4.5} step={0.05} value={s.minGdi} disabled={!isAdmin} onChange={(e) => setS({ ...s, minGdi: Number(e.target.value) })} onPointerUp={() => put({ minGdi: s.minGdi })} onKeyUp={() => put({ minGdi: s.minGdi })} aria-label="Minimum GDI" />
                <div className="mt-1 text-[11px] leading-relaxed text-[var(--dim)]">No alert fires below this absolute anomaly level, even if the account ranks in the top share. Tuned on dev seeds only.</div>
              </div>
            </div>
            <div className="mt-6 grid grid-cols-2 gap-8">
              <div>
                <div className="mb-2 flex items-center justify-between"><div className="eyebrow">Simulation speed</div><span className="mono text-[13px]">×{s.speed}</span></div>
                <input type="range" min={1} max={60} value={s.speed} disabled={!isAdmin} onChange={(e) => setS({ ...s, speed: Number(e.target.value) })} onPointerUp={() => put({ speed: s.speed })} aria-label="Simulation speed" />
              </div>
              <div className="flex items-end"><button className="btn" disabled={!isAdmin} onClick={() => put({ paused: !s.paused })}>{s.paused ? "▶ Resume stream" : "❚❚ Pause stream"}</button></div>
            </div>
            <div className="mt-6">
              <div className="eyebrow mb-2">Calibration ticks · every 10th cycle</div>
              <div className="flex items-center gap-4">
                <Spark data={s.calibration.history.map((h) => h.share)} w={220} h={34} />
                <div className="text-[12px] text-[var(--mute)]">confirmed-rate {s.calibration.lastRate === null ? "—" : `${(s.calibration.lastRate * 100).toFixed(0)}%`} over {s.calibration.nDecisions} recent decisions · target band 60–85%</div>
              </div>
              <div className="mono mt-2 max-h-24 space-y-0.5 overflow-y-auto text-[10.5px] text-[var(--dim)]">{s.calibration.history.slice(-5).reverse().map((h) => <div key={h.t}>{fmtClock(h.t)} · {h.note}</div>)}</div>
            </div>
            {note && <div className="mono mt-3 text-[11px] text-[var(--hot)]">{note}</div>}
          </Section>
        </div>

        <div className="space-y-4">
          <Section title="Learned signal" kicker="Analyst feedback loop">
            <div className="mb-3 flex items-center gap-2">
              <span className={`pill ${s.learned.active ? "pill-flow" : "pill-medium"}`}>{s.learned.active ? "active" : "inactive"}</span>
              <span className="mono text-[11.5px] text-[var(--mute)]">{s.learned.confirmed} confirmed · {s.learned.falsePositive} false-pos · {s.learned.distinctAccounts} accounts</span>
            </div>
            {s.learned.reasons.map((r) => <div key={r} className="mb-1.5 rounded-md border border-dashed border-[var(--line-2)] px-3 py-2 text-[11.5px] text-[var(--mute)]">{r}</div>)}
            {isAdmin && (
              <div className="mt-4 rounded-lg border border-[var(--line)] bg-[var(--ink-2)] p-3">
                <div className="eyebrow mb-1 !text-[var(--warn)]">Demo oracle</div>
                <div className="mb-2 text-[11.5px] leading-relaxed text-[var(--mute)]">Labels the top open alerts using <b>simulator ground truth</b> (tagged <span className="mono">demo_oracle</span>) so you can watch the gate open. Never available with real data.</div>
                <button className="btn" onClick={async () => { const r = await api<{ labelled: number }>("/api/feedback/oracle", { method: "POST", body: JSON.stringify({ n: 40 }) }); setNote(`${r.labelled} demo labels written`); void load(); }}>Simulate oracle analyst · 40 labels</button>
              </div>
            )}
          </Section>

          <Section title="Audit chain" kicker="Tamper-evident">
            <div className="mb-3 flex items-center gap-3">
              <button className="btn btn-flow" onClick={async () => setVerify((await api<{ verify: typeof verify }>("/api/audit?verify=1&limit=1")).verify)}>Verify hash chain</button>
              {verify && <span className={`mono text-[12px] ${verify.ok ? "text-[var(--flow)]" : "text-[var(--hot)]"}`}>{verify.ok ? `✓ intact · ${verify.checked} events` : `✗ broken at event #${verify.brokenAtId}`}</span>}
            </div>
            <div className="space-y-1">
              {ev.map((e) => (
                <div key={e.id} className="mono grid grid-cols-[58px_1fr_auto] gap-2 text-[10.5px]"><span className="text-[var(--dim)]">{fmtClock(e.t)}</span><span className="truncate text-[var(--mute)]">{e.ringId ?? "—"} · {e.event}{e.toStatus ? ` → ${e.toStatus}` : ""} · {e.actor}</span><span className="text-[var(--dim)]">{e.hash.slice(0, 8)}</span></div>
              ))}
            </div>
            <div className="mt-3 text-[11px] leading-relaxed text-[var(--dim)]">Each event stores sha256(previous hash + canonical event). Editing any past row breaks every later hash.</div>
          </Section>

          {isAdmin && (
            <Section title="Sessions" kicker="Admin">
              <div className="flex gap-2">
                <input type="text" value={kill} onChange={(e) => setKill(e.target.value)} aria-label="Username" />
                <button className="btn" onClick={async () => { try { await api("/api/admin/sessions", { method: "POST", body: JSON.stringify({ username: kill }) }); setNote(`sessions for ${kill} terminated`); } catch (e) { setNote(e instanceof ApiError ? e.message : "failed"); } }}>Terminate</button>
              </div>
              <div className="mt-2 text-[11px] text-[var(--dim)]">Invalidates every token issued to that user before now. Logout revokes only the current token id.</div>
            </Section>
          )}

          <Section title="Constants in force" kicker="shared/detection_knobs.json">
            <div className="mono grid grid-cols-2 gap-x-4 gap-y-1 text-[11px]">
              <Kpi2 k="windows" v={`${(s.knobs.windows_min as number[]).join(" / ")} min`} />
              <Kpi2 k="cycle" v={`${s.knobs.detection_interval_s as number}s`} />
              <Kpi2 k="shrinkage α" v={String((s.knobs.gdi as { shrinkage_alpha: number }).shrinkage_alpha)} />
              <Kpi2 k="Mahalanobis clip" v={String((s.knobs.gdi as { mahalanobis_clip: number }).mahalanobis_clip)} />
              <Kpi2 k="Louvain res." v={String((s.knobs.ring as { louvain_resolution: number }).louvain_resolution)} />
              <Kpi2 k="ring threshold" v={String((s.knobs.ring as { alert_threshold: number }).alert_threshold)} />
              <Kpi2 k="auto-close" v={`${(s.knobs.lifecycle as { auto_close_minutes: number }).auto_close_minutes} min`} />
              <Kpi2 k="escalate" v={`+${(s.knobs.lifecycle as { escalate_score_rise: number }).escalate_score_rise * 100}%`} />
            </div>
          </Section>
        </div>
      </div>
    </div>
  );
}
function Kpi2({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between border-b border-[var(--line)] py-1"><span className="text-[var(--dim)]">{k}</span><span className="text-[var(--bone)]">{v}</span></div>
  );
}
