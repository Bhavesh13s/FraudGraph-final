export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.FG_AUTOSTART !== "0") {
    const { ensureEngine } = await import("@/engine/live");
    ensureEngine().catch((e) => console.error(JSON.stringify({ level: "error", msg: "engine start failed", err: String(e) })));
  }
}
