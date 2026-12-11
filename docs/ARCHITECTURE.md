# Architecture

```
shared/detection_knobs.json   single source of truth for every detection constant (backend, UI, eval)
src/engine/
  core.ts      PRNG, Jacobi eigen, percentile ranks, bootstrap CI, permutation test
  sim.ts       seeded UPI simulator + 9 parameterised attacks (ground-truth tags never read by detectors)
  detect.ts    window features · Layer 1 GDI · Layer 2 Louvain rings · fusion · cascade · co-hub ·
               counterfactuals · templated narratives
  pipeline.ts  TxLog + detectCycle (both scales, union, cascade)
  harness.ts   multi-seed evaluation, baselines, LOSO supervised refs, label-efficiency, adversarial trials
  consortium.ts two-bank hashed-signal-sharing experiment
  lab.ts       fuzzer + self-play (never modifies the detector)
  live.ts      live engine: stream → cycle → alerts → audit chain → calibration → learned signal → SSE
  audit.ts     canonical JSON + hash-chain payload
src/app/api/**  REST (JWT on every route) + /api/live/stream (SSE)
src/components/ UI (Radar, Queue, Lab, Planner, Governance, GraphCanvas, Inspector)
scripts/        eval.ts · fuzz.ts · fixtures.ts · provision-admin.ts
tests/          node:test unit tests · e2e/ Playwright + axe smoke
```

## Detection cycle (every 45 s simulated)
1. For each window (15, 60 min, recomputed each cycle): per-account features → peer-population baseline (merchants excluded) → Mahalanobis (shrinkage 0.1, clip 12) → GDI 0.5–5.
2. Directed graph → undirected → Louvain (res 2.0, seed 42) → community ring risk.
3. Percentile-rank GDI and ring risk inside the window; `fused = 5·(0.5·gdi_pct + 0.5·ring_pct)` (optional capped third learned input).
4. Select each scale's own top share **and** require GDI ≥ evidence floor; union both scales.
5. Peripheral cascade from selected hubs.
6. Alert lifecycle: stable `ring_id`, in-place escalation (>10% score rise or tier up), 2 h auto-close, every transition hash-chained.

## Realtime contract
Messages: `tx_batch, graph_delta, alert_new, alert_update, metrics, calibration_tick, fuzz_progress`; each carries a monotonically increasing `seq`. The client discards `seq ≤ last`, resyncs from `/api/graph/current` on a gap. Graph updates are deltas.

## Security
JWT HS256 12 h on every route including SSE (one `verifyToken`), roles analyst/admin, scrypt hashing, 12-char minimum, no registration route, revoked-token table + admin session termination, login rate limit (`FORWARDED_ALLOW_IPS` must never be `*`), CSP/HSTS/frame headers, CSV formula-injection guard, structured JSON logs without PII beyond account handles. Calibration, settings, labels and the learned model live in Postgres.

## Roadmap status
| Item | Status |
|------|--------|
| Cross-bank signal sharing | **Built as a simulation**: HMAC-hashed hub sets, measured in the Lab. Needs real multi-institution data before any production claim. |
| Kafka + incremental Louvain | Not built. Cycle median ≈ 10 ms at 800 users; scaling work needs a real volume target. |
| GCN as third scoring layer | Not built. GraphSAGE-lite baseline does not beat the fused system, so the gating condition in the roadmap is not met. |
| LLM narratives | Replaced by deterministic templates (labelled). |
| Production hardening | Partly: tamper-evident hash-chained audit, print-ready regulator-style case file, session termination. Multi-tenancy not built. |
