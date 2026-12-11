"use client";
import { api, useStore } from "./client";

export type ReviewStatus = "reviewing" | "confirmed" | "false_positive";

export async function reviewRing(ringId: string, status: ReviewStatus) {
  const r = await api<{ changed: number; skipped: number }>(`/api/rings/${ringId}`, { method: "PATCH", body: JSON.stringify({ status }) });
  useStore.setState((s) => ({ alertsTick: s.alertsTick + 1 }));
  return r;
}
export async function reviewAlert(id: number, status: ReviewStatus) {
  const r = await api(`/api/alerts/${id}`, { method: "PATCH", body: JSON.stringify({ status }) });
  useStore.setState((s) => ({ alertsTick: s.alertsTick + 1 }));
  return r;
}
export function openCase(ringId: string, pdf = false) {
  window.open(`/api/cases/${ringId}/export${pdf ? "?format=pdf" : ""}`, "_blank", "noopener");
}
