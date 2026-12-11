# UI design: "Signal Room"

**Concept.** A forensic instrument panel, not a dashboard. Warm-black surfaces, bone-white type, one hot signal colour.

* **Colour semantics (never decorative):** vermilion = risk/hub, mint = money flowing *in*, orange = money flowing *out*, amber = needs a human (watch, reviewing, medium). The Paper-Trail case file reuses the same in/out colours on cream paper.
* **Type:** Fraunces (display, editorial numbers), Inter Tight (UI), JetBrains Mono (data). Self-hosted via Fontsource.
* **Signature graph, the Constellation of Flow Lenses:** each ring is laid out left→right as a money-flow lens (senders · hub · recipients) inside a soft risk hull. Comets travel along edges in the direction of the money; hubs emit sonar; hover isolates a ring; selecting a ring flies the camera to it; peripheral accounts are hollow "ghost" nodes to say *association only*. A time machine replays ring formation.
* **Explainability is first-class:** per-feature waterfall, gauges with the counterfactual threshold marked, and a draggable counterfactual slider that stamps FIRES / WOULD NOT FIRE.
* **Keyboard-first:** `⌘K` palette, `1–5` views, `J/K` ring cycling, `R/C/F` review, `Esc` close, `/` search in the queue.
* **Motion:** spring nav indicator, layout animations in the queue, count-up numbers, staggered reveals; all disabled under `prefers-reduced-motion`.
* **Accessibility:** focus rings, labelled controls and switches, semantic table, AA text on dark; `e2e/shots.ts` runs axe.
