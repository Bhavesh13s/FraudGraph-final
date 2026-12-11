import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const read = (name: string) => {
  const f = path.join(/*turbopackIgnore: true*/ process.cwd(), "evaluation", "results", name);
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null;
};
export const loadEval = () => read("evaluation.json");
export const loadFuzz = () => read("fuzz.json");

interface CI {
  mean: number;
  lo: number;
  hi: number;
}
interface Ablation {
  method: string;
  metrics: { f1: CI; precision: CI; recall: CI; attackRecall: CI };
  vsFullF1?: { diff: number; p: number };
}
interface Adv {
  type: string;
  trials: number;
  detected: Record<string, number>;
}

/** Measured cost/benefit of each optional flag, straight from the evaluation artifact. */
export function measuredCosts(ev: { ablation?: Ablation[]; adversarial?: Adv[] } | null) {
  if (!ev?.ablation) return null;
  const get = (n: string) => ev.ablation!.find((a) => a.method === n);
  const full = get("full");
  const adv = (type: string) => ev.adversarial?.find((a) => a.type === type);
  const d = (n: string) => {
    const a = get(n);
    return a && full ? { f1Delta: a.metrics.f1.mean - full.metrics.f1.mean, p: a.vsFullF1?.p ?? null } : null;
  };
  const a60 = adv("straddle_60");
  const dil = adv("diluted_hub");
  return {
    co_hub: { ...d("full+cohub"), adversarial: dil ? { attack: "diluted_hub", trials: dil.trials, without: dil.detected["full"], with: dil.detected["full+cohub"] } : null },
    burst_features: { ...d("spec+burst"), vsSpec: get("spec") && get("spec+burst") ? get("spec+burst")!.metrics.f1.mean - get("spec")!.metrics.f1.mean : null, adversarial: a60 ? { attack: "straddle_60", trials: a60.trials, without: a60.detected["spec"], with: a60.detected["spec+burst"] } : null },
    account_age_features: d("spec+age"),
    flow_through_feature: d("spec+flow"),
    learned_signal: null,
  };
}
