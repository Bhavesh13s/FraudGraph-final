import { tokenFrom, verifyToken } from "@/lib/auth";
import { ensureEngine, type Msg } from "@/engine/live";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Server-sent events carry the live-feed message types (tx_batch, graph_delta, alert_new, alert_update, metrics,
// calibration_tick, fuzz_progress). Each message has a monotonically increasing `seq`; clients resync on a gap.
export async function GET(req: Request) {
  const s = await verifyToken(tokenFrom(req));
  if (!s) return Response.json({ v: 1, error: { code: "unauthenticated", message: "Authentication required" } }, { status: 401 });
  const e = await ensureEngine();
  const enc = new TextEncoder();
  let unsub: (() => void) | null = null;
  let hb: ReturnType<typeof setInterval> | null = null;
  const cleanup = () => {
    unsub?.();
    if (hb) clearInterval(hb);
    unsub = null;
    hb = null;
  };
  const stream = new ReadableStream({
    start(controller) {
      const send = (m: Msg) => {
        try {
          controller.enqueue(enc.encode(`event: ${m.type}\ndata: ${JSON.stringify(m)}\n\n`));
        } catch {
          cleanup();
        }
      };
      send({ seq: e.seq, type: "hello", t: e.sim.t, payload: { user: s.username } });
      unsub = e.subscribe(send);
      hb = setInterval(() => {
        try {
          controller.enqueue(enc.encode(": hb\n\n"));
        } catch {
          cleanup();
        }
      }, 15000);
      req.signal.addEventListener("abort", () => {
        cleanup();
        try {
          controller.close();
        } catch {
          /* closed */
        }
      });
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" } });
}
