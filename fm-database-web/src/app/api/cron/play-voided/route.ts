/**
 * POST /api/cron/play-voided — daily (06:40 IST via scripts/cron-runner.js).
 *
 * Ends access for every Calm Gut place bought through Google Play that Google
 * has since voided: a refund the buyer got from Play, one done by hand in Play
 * Console, or a chargeback (play-billing.ts::syncVoidedPlayPurchases).
 * Idempotent. Without GOOGLE_PLAY_SERVICE_ACCOUNT it ends nothing.
 *
 * Then re-sends the last 7 days of Play sales and 30 days of Play refunds to
 * ochre-funnel (play-sale-notify.ts), so one that failed at the time lands.
 *
 * Auth: x-cron-secret header matching CRON_SECRET env.
 */
import { NextRequest, NextResponse } from "next/server";
import { syncVoidedPlayPurchases } from "@/lib/fmdb/play-billing";
import { listGuidedSubscribers } from "@/lib/fmdb/guided-tier";
import { resendRecentPlaySales } from "@/lib/fmdb/play-sale-notify";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const secret = req.headers.get("x-cron-secret") ?? "";
  const expected = process.env.CRON_SECRET ?? "";
  if (!expected || secret !== expected) {
    return NextResponse.json({ ok: false, error: "unauthorised" }, { status: 401 });
  }
  try {
    const r = await syncVoidedPlayPurchases();
    const funnel = await resendRecentPlaySales(await listGuidedSubscribers());
    return NextResponse.json({ ok: true, ...r, funnel });
  } catch (e) {
    console.error("[play-voided] failed:", e);
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : "failed" }, { status: 502 });
  }
}
