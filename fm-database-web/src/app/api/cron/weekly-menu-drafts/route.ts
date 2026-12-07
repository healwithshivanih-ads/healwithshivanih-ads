/**
 * POST /api/cron/weekly-menu-drafts — auto-draft next week's menu for every
 * client who needs one (weekly cadence, coach decision 2026-06-12).
 *
 * Fired daily by scripts/cron-runner.js at 07:00 IST.
 *
 * Rules:
 *   - published plan, not principles / no_weekly_menu / maintenance / lapsed
 *   - client's NEXT plan week starts within 3 days (or the current week is
 *     missing)
 *   - no approved next week, no pending draft already waiting
 *
 * A plan that went live with NO menu at all (cl-911, 7 Dec 2026: published
 * from chat, never got its first build, so the app showed no meals and no
 * recipes) gets its FIRST two weeks built here, live, by the same engine and
 * action as the coach's "Detailed" switch (ensureDetailedMenuAction). The
 * weekly drafter cannot do it: generate-week-menu.py only adds a week to a
 * menu that exists, and used to fail here every morning with "plan has no
 * app_menu yet". Recipes and the grocery list follow at 07:45
 * (grocery-backfill writes any that are missing).
 *
 * Drafts land on plan.app_menu_pending — NOTHING reaches the client until
 * the coach approves in the Plan-tab studio. Cost ≈ $0.05 (Sonnet) per
 * client per week. Idempotent: a pending draft blocks re-generation.
 *
 * Auth: x-cron-secret must match CRON_SECRET.
 */
import { NextRequest, NextResponse } from "next/server";
import { runShim } from "@/lib/fmdb/shim";
import { ensureDetailedMenuAction, weeklyMenuQueueAction } from "@/lib/server-actions/weekly-menu";
import { DRAFT_WINDOW_DAYS } from "@/lib/fmdb/menu-cadence";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const secret = process.env.CRON_SECRET || "";
  if (!secret || req.headers.get("x-cron-secret") !== secret) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  // Skip clients with a pending draft (idempotent) AND clients whose target
  // week falls in a travel / maintenance window — don't draft a menu the
  // client can't use on holiday.
  // `dormantDays` rows are listed for the dashboard but must never be drafted —
  // that's the whole point of the pause (see DORMANT_DAYS in weekly-menu.ts).
  const due = (await weeklyMenuQueueAction(DRAFT_WINDOW_DAYS)).filter(
    (r) => !r.pending && !r.onTravel && !r.dormantDays,
  );
  const results: { clientId: string; ok: boolean; error?: string; firstMenu?: boolean }[] = [];
  for (const row of due) {
    if (row.firstMenu) {
      try {
        const out = await ensureDetailedMenuAction(row.clientId);
        results.push({ clientId: row.clientId, ok: !!out.ok, error: out.error, firstMenu: true });
      } catch (e) {
        results.push({ clientId: row.clientId, ok: false, firstMenu: true, error: e instanceof Error ? e.message : "first menu failed" });
      }
      continue;
    }
    try {
      const out = (await runShim(
        "generate-week-menu.py",
        { client_id: row.clientId, plan_slug: row.planSlug, target_week: row.targetWeek },
        240_000,
      )) as { ok: boolean; error?: string };
      results.push({ clientId: row.clientId, ok: !!out?.ok, error: out?.error });
    } catch (e) {
      results.push({ clientId: row.clientId, ok: false, error: e instanceof Error ? e.message : "shim failed" });
    }
  }
  return NextResponse.json({
    ok: true,
    drafted: results.filter((r) => r.ok && !r.firstMenu).length,
    firstMenus: results.filter((r) => r.ok && r.firstMenu).map((r) => r.clientId),
    failed: results.filter((r) => !r.ok),
    scanned: due.length,
  });
}
