# FraudGraph

Label-free, explainable, self-red-teaming detection of money-mule rings in UPI-style payment streams, with an analyst interface built around the shape of the money flow.

> Not claimed: superiority over deployed supervised systems such as RBI's MuleHunter.AI. FraudGraph is the transparent, auditable, label-free option that improves with analyst feedback and publishes where it fails. The only synthetic component is the simulator.

## Run
```bash
cp .env.example .env            # DATABASE_URL
npx drizzle-kit push --force    # create tables
npm run build && npm run start  # live engine starts with the server
```
Demo logins (disabled with `FG_DEMO_MODE=0`): `analyst / fraudgraph-analyst-2026`, `admin / fraudgraph-admin-2026`. Provision real users: `FG_NEW_PASSWORD=... npx tsx scripts/provision-admin.ts <user> admin`.

## Reproduce every number
```bash
npx tsx --test tests/*.test.ts      # unit tests
npx tsx scripts/eval.ts             # evaluation/results/evaluation.json (10 seeds, ~8 min)
npx tsx scripts/fuzz.ts             # fuzzer, self-play, evasion fixtures
npx tsx scripts/fixtures.ts         # replay evasion regression suite
npx tsx e2e/shots.ts                # Playwright screenshots + axe (server running)
```

## What is here
* Detection: Graph Drift Index (shrinkage Mahalanobis, exact contribution split), Louvain ring scoring, percentile fusion per window scale, peripheral cascade, burst/age/flow-through features, opt-in co-hub scoring, counterfactual explanations.
* Lifecycle: stable ring ids, in-place escalation, 2 h auto-close, cascading ring review, hash-chained audit trail, Paper-Trail case file.
* Learning: analyst labels → self-gating gradient-boosted signal, active-learning queue, calibration loop, operating-point planner.
* Lab: budget-matched baselines with CIs, label-efficiency curve, lead time, adversarial matrix, attack fuzzer, self-play with human-decided fixtures, simulated cross-bank hashed signal sharing.

See `docs/` for ARCHITECTURE, EVALUATION (including negative results), DECISIONS and UI_DESIGN.
