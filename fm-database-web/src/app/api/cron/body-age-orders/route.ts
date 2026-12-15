/**
 * POST /api/cron/body-age-orders — every 5 minutes (scripts/cron-runner.js, on the Mac).
 *
 * Emails the coach about any paid body age order whose "ordered" email never reached her
 * (body-age-payment.ts::tellCoachAboutMissedOrders), once per order. Then gives each paid order its people's
 * records, and passes on any extra address of a buyer so the mailing list leaves it out. Then the autopilot
 * (body-age-autopilot.ts): watches the mailbox for Thyrocare's report email, builds the report once the results are
 * on the records, and asks the coach for her steps (wallet top-up, approval). The only buyer messages are the welcome and the visit
 * confirmation, in their pinned wording, on her standing yes of 15 Dec 2026 (body-age-orders.py auto-send).
 *
 * Auth: x-cron-secret header matching CRON_SECRET env.
 */
import { NextRequest, NextResponse } from "next/server";
import { placeWaitingOrders } from "@/lib/fmdb/body-age-order-intake";
import { sendOtherEmails, tellCoachAboutMissedOrders } from "@/lib/fmdb/body-age-payment";
import { runBodyAgeAutopilot } from "@/lib/fmdb/body-age-autopilot";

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
  const auto = await runBodyAgeAutopilot();
  const bad = [...failed, ...auto.failed];
  return NextResponse.json({ ok: bad.length === 0, told, failed: bad, placed, mail: auto.mail, built: auto.built, asked: auto.asked, sent: auto.sent }, { status: bad.length ? 502 : 200 });
}
