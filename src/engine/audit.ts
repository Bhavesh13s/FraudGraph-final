// Tamper-evident audit chain helpers (pure, no I/O) so the server, the verifier and the tests share one definition.
export function canon(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canon(o[k])}`).join(",")}}`;
}

export const auditPayload = (e: { alertId: number | null; ringId: string | null; event: string; from: string | null; to: string | null; actor: string; detail: unknown; t: number }) =>
  canon([e.alertId, e.ringId, e.event, e.from, e.to, e.actor, e.detail ?? null, Math.round(e.t * 1000) / 1000]);
