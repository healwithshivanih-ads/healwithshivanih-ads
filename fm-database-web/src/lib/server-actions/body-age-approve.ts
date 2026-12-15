"use server";

/**
 * The coach's one tap (her choice, 15 Dec 2026: "Tap a link on my phone"): the report the cron built for an order
 * goes to the buyer by email, then, when the buyer asked for it, as a WhatsApp copy from the official number, and the
 * order is marked report_sent. The page shows her every word and file first; the tap IS her yes to them.
 * Both sends keep their own rules: decideSend / decideSendTwo for the email, scripts/body-age-orders.py for WhatsApp
 * (its approval code is read from the draft made after the email, so it covers exactly the emailed files).
 */
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { loadBodyAgeOrder, patchBodyAgeOrder } from "@/lib/fmdb/body-age-orders";
import { PYTHON, SCRIPTS_DIR } from "@/lib/fmdb/shim";
import { sendBodyAgeReport, sendBodyAgeReportForTwo } from "./body-age-report";

const run = promisify(execFile);

async function orderTool(...args: string[]): Promise<string> {
  try {
    const { stdout } = await run(PYTHON, [path.join(SCRIPTS_DIR, "body-age-orders.py"), ...args], { timeout: 240_000, maxBuffer: 8 << 20 });
    return stdout.trim();
  } catch (e) {
    const out = (e as { stdout?: string }).stdout?.trim();
    return out || (e instanceof Error ? e.message : String(e));
  }
}

export async function approveBodyAgeReport(
  orderId: string,
  reportNo: string,
): Promise<{ ok: true; said: string[] } | { ok: false; error: string }> {
  const o = await loadBodyAgeOrder(orderId);
  if (!o) return { ok: false, error: "That order was not found." };
  const b = o.report_built;
  if (!b || b.report_no !== reportNo) return { ok: false, error: "The report changed since this page opened. Reload it." };
  if (!b.ready) return { ok: false, error: "This report is not ready to send." };
  if (o.status !== "results_in" || b.sent_at) return { ok: false, error: "This report has already gone." };
  const ids = o.client_ids ?? [];
  const sent = ids.length > 1 ? await sendBodyAgeReportForTwo(orderId, reportNo) : await sendBodyAgeReport(ids[0], reportNo);
  if (!sent.ok) return { ok: false, error: sent.error };
  await patchBodyAgeOrder(orderId, { report_built: { ...b, sent_at: new Date().toISOString() } });
  const said = [`Emailed to ${sent.view.sentTo}.`];
  if (o.report_on_whatsapp) {
    const draft = await orderTool("draft", orderId, "report");
    const code = draft.match(/Approval code: ([0-9a-f]{8})/)?.[1];
    said.push(code ? await orderTool("send", orderId, "report", "--approved", code) : `WhatsApp copy NOT sent: ${draft}`);
  }
  said.push(await orderTool("step", orderId, "report_sent"));
  return { ok: true, said };
}
