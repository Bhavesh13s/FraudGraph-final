# DECISIONS

One line of reasoning per ambiguous choice. Safer, more measurable option wins.

| # | Decision | Why |
|---|----------|-----|
| 1 | **Next.js 16 + TypeScript + Postgres (Drizzle) instead of FastAPI/React/Vite/SQLAlchemy.** | The delivery environment is a Next.js + Postgres sandbox. One language lets the simulator, detector, evaluation harness, API and UI share the exact same code and `shared/detection_knobs.json`. |
| 2 | **Server-Sent Events instead of WebSocket** (`/api/live/stream`). | Next route handlers do not host WebSockets. Same message types, sequence numbers, gap detection and auth function (`verifyToken`). |
| 3 | **scrypt (memory-hard) instead of argon2.** | argon2 needs a native build that is not guaranteed in the sandbox. scrypt N=16384, r=8 is OWASP-acceptable; 12-char minimum enforced. |
| 4 | **Louvain via `graphology-communities-louvain`, seeded (42), `randomWalk:false`.** | Deterministic; python-louvain is unavailable in TS. |
| 5 | **Gradient boosting, Isolation Forest, logistic head, grouped CV implemented in `src/engine/ml.ts`.** | No scikit-learn in the stack; ~200 lines, unit-tested (AUC). Depth-2 boosted trees are enough for the label-efficiency study. |
| 6 | **Optuna replaced by random search → elite-resampling (TPE-lite).** | No Optuna in TS. Objective is a continuous "detection margin", so guided search is meaningful. |
| 7 | **Merchants are excluded from scoring** (`exclude_kinds`). | Verified merchants have legitimately huge fan-in. Without this, ~all top-5% slots are merchants. Limitation stated everywhere: a compromised merchant evades by design. |
| 8 | **Added an absolute evidence floor `fusion.min_gdi = 3.0`.** | Pure percentile fusion always flags 5% even when nothing is anomalous (F1 0.23 on dev seeds). Floor tuned on **dev seeds 1–4 only**: F1 0.23 → 0.84. Test seeds 101+ never used for tuning. It is admin-adjustable and shown in the UI. |
| 9 | **Added `flow_through` (pass-through ratio) as a feature (flag, default on).** | Mules forward ~90% of inflow; merchants/users do not. Not in the original spec, so it is ablated (`spec+flow`). |
| 10 | **Fusion run per scale, union of each scale's own top share; displayed score uses the shortest window that selected the account.** | Percentiles from different windows are not comparable, so no cross-scale max/mean. |
| 11 | **Ring risk = 5×(0.45 hub + 0.30 capped-external + 0.15 recent)**, threshold 2.0. | Spec weights, scaled to 0–4.5 so the 2.0 threshold is meaningful. "External ratio" = boundary edges ÷ all incident edges, capped at 0.5. |
| 12 | **Mahalanobis on z-scored, log1p-transformed features, shrinkage toward identity (α=0.1).** | Heavy-tailed counts; condition number is logged each cycle (median ≈ 40). Contributions use the exact additive split `z_i·(Σ⁻¹z)_i` (sums to d²). |
| 13 | **Peripheral cascade requires a hub with ≥3 senders and ≥3 recipients and a leg whose only counterparty is that hub.** | Keeps cascade structural and conservative; always low confidence, labelled "association only". |
| 14 | **Transactions and accounts are persisted; the rolling 75-minute window is held in memory.** | Keeps detection cycles ~10 ms; forensics fall back to Postgres. |
| 15 | **Simulated clock runs ×15 (one 45 s cycle per 3 s) and is persisted across restarts.** | Makes rings visible in a demo while keeping spec timings (45 s cycle, 15/60 min windows, 2 h auto-close) in simulated time. |
| 16 | **Demo users provisioned when `FG_DEMO_MODE != 0`.** | The preview needs a login. Production sets `FG_DEMO_MODE=0` and uses `scripts/provision-admin.ts`. No secrets in the repo; JWT secret is env or generated into the DB. |
| 17 | **PDF case files via print-first HTML.** | No headless-browser dependency on the server; "Print → Save as PDF" is exact and the HTML is archive-friendly. |
| 18 | **Custom table/chart components instead of TanStack Table, visx, Radix.** | Smaller bundle and full control of the look; `cmdk` and Motion are used as specified. Graph is Canvas2D + d3-force (≤ ~400 nodes) rather than PixiJS/Worker. |
| 19 | **GraphSAGE baseline is "GraphSAGE-lite" (one-hop mean aggregator + logistic head).** | Honest naming. A deep GNN needs a training stack we do not have; listed under future work. |
| 20 | **Templated narratives, not an LLM.** | Roadmap said LLM narratives add polish, not substance. Templates are deterministic, auditable and say so. |
| 21 | **Demo oracle labels use simulator ground truth, tagged `source=demo_oracle`, admin only.** | Lets reviewers watch the learned-signal gate open. Never a detector input. |
