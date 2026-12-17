"use server";

/**
 * The after-report reminders (credit, retest: scripts/body-age-orders.py, 17 Dec 2026), drafted for her yes. The phone
 * page shows the exact email (`draft`); her tap sends exactly those words (`send --approved <code>`): a code from an
 * older draft is refused by the script, so a changed email needs a new tap.
 */
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { PYTHON, SCRIPTS_DIR } from "@/lib/fmdb/shim";

const run = promisify(execFile);
const KINDS = new Set(["credit", "retest"]);
const ORDER = /^ba-\d{8}-[a-z0-9]{8}$/;

async function orderTool(...args: string[]): Promise<{ ok: boolean; out: string }> {
  try {
    const { stdout } = await run(PYTHON, [path.join(SCRIPTS_DIR, "body-age-orders.py"), ...args], { timeout: 240_000, maxBuffer: 8 << 20 });
    return { ok: true, out: stdout.trim() };
  } catch (e) {
    const out = (e as { stdout?: string }).stdout?.trim();
    return { ok: false, out: out || (e instanceof Error ? e.message : String(e)) };
  }
}

export async function draftBodyAgeFollowup(orderId: string, kind: string): Promise<{ ok: boolean; text: string; code: string | null }> {
  if (!ORDER.test(orderId) || !KINDS.has(kind)) return { ok: false, text: "Not a reminder this app knows.", code: null };
  const r = await orderTool("draft", orderId, kind);
  const code = r.out.match(/Approval code: ([0-9a-f]{8})/)?.[1] ?? null;
  return { ok: r.ok && Boolean(code), text: r.out.replace(/^Not done: /, ""), code };
}

export async function sendBodyAgeFollowup(orderId: string, kind: string, code: string): Promise<{ ok: boolean; said: string }> {
  if (!ORDER.test(orderId) || !KINDS.has(kind) || !/^[0-9a-f]{8}$/.test(code)) return { ok: false, said: "Not a reminder this app knows." };
  const r = await orderTool("send", orderId, kind, "--approved", code);
  return { ok: r.ok && r.out.startsWith("Email sent"), said: r.out.replace(/^Not done: /, "") };
}
