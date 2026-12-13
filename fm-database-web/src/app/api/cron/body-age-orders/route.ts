/**
 * POST /api/cron/body-age-orders — every 5 minutes (scripts/cron-runner.js, on the Mac).
 *
 * Emails the coach about any paid body age order whose "ordered" email never reached her
 * (body-age-payment.ts::tellCoachAboutMissedOrders), once per order. Then gives each paid order its people's
 * records, and passes on any extra address of a buyer so the mailing list leaves it out. Never contacts a buyer.
 *
 * Auth: x-cron-secret header matching CRON_SECRET env.
 */
import { NextRequest, NextResponse } from "next/server";
import { placeWaitingOrders } from "@/lib/fmdb/body-age-order-intake";
import { sendOtherEmails, tellCoachAboutMissedOrders } from "@/lib/fmdb/body-age-payment";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const secret = req.headers.get("x-cron-secret") ?? "";
  const expected = process.env.CRON_SECRET ?? "";
  if (!expected || secret !== expected) {
    return NextResponse.json({ ok: false, error: "unauthorised" }, { status: 401 });
  }
  const { told, failed } = await tellCoachAboutMissedOrders();
  const placed = await placeWaitingOrders();
  await sendOtherEmails();
  return NextResponse.json({ ok: failed.length === 0, told, failed, placed }, { status: failed.length ? 502 : 200 });
}
