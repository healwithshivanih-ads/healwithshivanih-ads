/**
 * POST /api/cron/body-age-orders — every 5 minutes (scripts/cron-runner.js, on the Mac).
 *
 * Emails the coach about any paid body age order whose "ordered" email never reached her
 * (body-age-payment.ts::tellCoachAboutMissedOrders). Once per order. Never contacts a buyer.
 *
 * Auth: x-cron-secret header matching CRON_SECRET env.
 */
import { NextRequest, NextResponse } from "next/server";
import { tellCoachAboutMissedOrders } from "@/lib/fmdb/body-age-payment";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const secret = req.headers.get("x-cron-secret") ?? "";
  const expected = process.env.CRON_SECRET ?? "";
  if (!expected || secret !== expected) {
    return NextResponse.json({ ok: false, error: "unauthorised" }, { status: 401 });
  }
  const { told, failed } = await tellCoachAboutMissedOrders();
  return NextResponse.json({ ok: failed.length === 0, told, failed }, { status: failed.length ? 502 : 200 });
}
