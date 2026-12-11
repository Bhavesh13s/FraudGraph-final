import { guard, HttpError, requireAuth } from "@/lib/auth";
import { renderCase } from "@/lib/caseFile";

export const dynamic = "force-dynamic";

// format=html (default) or format=pdf. PDF is produced by the browser's print pipeline from a print-first stylesheet.
export async function GET(req: Request, ctx: { params: Promise<{ ringId: string }> }) {
  return guard(async () => {
    const s = await requireAuth(req);
    const u = new URL(req.url);
    const html = await renderCase((await ctx.params).ringId, s.username, u.searchParams.get("format") === "pdf");
    if (!html) throw new HttpError(404, "not_found", "Ring not found");
    return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
  });
}
