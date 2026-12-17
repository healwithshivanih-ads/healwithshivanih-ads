/**
 * POST /api/cron/body-age-approve {"order_id", "report_no"}: the coach's approve tap, from chat.
 *
 * Her yes given in a Claude chat ("work this report through to the end", 17 Dec 2026) does what the phone page's
 * "Approve and send" does: approveBodyAgeReport, which emails the built report, sends the WhatsApp copy when asked
 * for, and marks report_sent. Only a yes she gave in chat for that one order may call it. Same checks as the tap:
 * the report number must be the one built, ready, and not sent before.
 *
 * Auth: x-cron-secret header matching CRON_SECRET env (local only; the Mac's cron and chat hold it).
 */
import { NextRequest, NextResponse } from "next/server";
import { approveBodyAgeReport } from "@/lib/server-actions/body-age-approve";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const secret = req.headers.get("x-cron-secret") ?? "";
  const expected = process.env.CRON_SECRET ?? "";
  if (!expected || secret !== expected) {
    return NextResponse.json({ ok: false, error: "unauthorised" }, { status: 401 });
  }
  const body = (await req.json().catch(() => ({}))) as { order_id?: unknown; report_no?: unknown };
  const orderId = typeof body.order_id === "string" ? body.order_id : "";
  const reportNo = typeof body.report_no === "string" ? body.report_no : "";
  if (!/^ba-\d{8}-[0-9a-f]{8}$/.test(orderId) || !reportNo) {
    return NextResponse.json({ ok: false, error: "order_id and report_no are needed" }, { status: 400 });
  }
  const out = await approveBodyAgeReport(orderId, reportNo);
  return NextResponse.json(out, { status: out.ok ? 200 : 409 });
}
