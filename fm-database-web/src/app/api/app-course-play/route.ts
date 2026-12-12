/**
 * POST /api/app-course-play — a Calm Gut place bought inside the Android app
 * with Google Play billing (play-billing.ts). Public (covered by the
 * "/api/app-course" prefix), so nothing is trusted until Google says so.
 *
 *   { purchaseToken, name, email, phone?, screen: { passed: true, on } }
 *
 *   1. the safety check passed today or yesterday (calm-gut-screen.ts), else 400
 *   2. Google confirms the purchase is paid (not pending, not cancelled)
 *   3. the place is created, idempotent on "play-<orderId>": a retry, or the
 *      app re-sending an unfinished purchase on its next start, finds it
 *   4. Google is told the purchase is used (consumed), only now
 *   5. ochre-funnel is told (play-sale-notify.ts): welcome email, contact, revenue
 *   6. this phone is signed in, as a right sign-in code would
 *      → { ok: true, url: "/app/<token>" }
 *
 * The same purchase token under a different email is refused: a token is
 * never a way into someone else's course.
 * Off on the Mac (like the sign-in) unless COURSE_DEVICE_LIMIT=1.
 */
import { NextRequest, NextResponse } from "next/server";
import { allowDaily } from "@/lib/fmdb/rate-limit";
import {
  COURSE_DEVICE_COOKIE,
  claimCourseDevice,
  courseDeviceLimitActive,
  deviceCookieOptions,
  deviceIdFromCookieHeader,
} from "@/lib/fmdb/course-devices";
import { COURSE_HOME_COOKIE, homeCookieOptions, normaliseEmail } from "@/lib/fmdb/course-signin";
import { createGuidedSubscriber, findGuidedByPaymentId } from "@/lib/fmdb/guided-tier";
import { istDate, screenIsFresh } from "@/lib/fmdb/calm-gut-screen";
import {
  CALM_GUT_PLAY_PRICE_PAISA,
  CALM_GUT_PLAY_SKU,
  consumeProductPurchase,
  getProductPurchase,
  judgePurchase,
  playBillingConfigured,
  playPaymentId,
} from "@/lib/fmdb/play-billing";
import { notifyPlaySale } from "@/lib/fmdb/play-sale-notify";

export const dynamic = "force-dynamic";

function isHttps(req: Request): boolean {
  const proto = req.headers.get("x-forwarded-proto");
  if (proto) return proto.split(",")[0].trim() === "https";
  try {
    return new URL(req.url).protocol === "https:";
  } catch {
    return false;
  }
}

function answer(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status });
}

function text(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

export async function POST(req: NextRequest) {
  if (!courseDeviceLimitActive()) return new NextResponse("Not Found", { status: 404 });
  if (!playBillingConfigured()) return answer({ ok: false, error: "unavailable" }, 503);

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return answer({ ok: false, error: "invalid" }, 400);
  }
  const purchaseToken = text(body.purchaseToken, 600);
  const email = normaliseEmail(body.email);
  const name = text(body.name, 120);
  const phone = text(body.phone, 20).replace(/[^\d+ ]/g, "");
  const screen = (body.screen ?? {}) as { passed?: unknown; on?: unknown };
  if (!purchaseToken || !/^[\w.\-:]+$/.test(purchaseToken)) return answer({ ok: false, error: "invalid" }, 400);
  if (!email) return answer({ ok: false, error: "email" }, 400);
  if (!name) return answer({ ok: false, error: "name" }, 400);
  // Fresh against today here; against the purchase time once Google answers
  // (a purchase finished a day later, on the next app start, still counts).
  if (screen.passed !== true || typeof screen.on !== "string") return answer({ ok: false, error: "screen" }, 400);

  const ip = req.headers.get("fly-client-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  if (!(await allowDaily("course-play-ip", ip, 30)).ok) return answer({ ok: false, error: "limit" }, 429);

  try {
    const verdict = judgePurchase(await getProductPurchase(purchaseToken, CALM_GUT_PLAY_SKU));
    if (!verdict.ok) return answer({ ok: false, error: verdict.reason }, verdict.reason === "pending" ? 202 : 400);
    if (!screenIsFresh(screen.on, verdict.purchasedAt ?? new Date())) return answer({ ok: false, error: "screen" }, 400);

    const paymentId = playPaymentId(verdict.orderId);
    const existing = await findGuidedByPaymentId(paymentId);
    if (existing && existing.email !== email) return answer({ ok: false, error: "mismatch" }, 409);
    const sub =
      existing ??
      (
        await createGuidedSubscriber({
          product: "course",
          course: "calm-gut",
          started_on: istDate(),
          display_name: name,
          email,
          phone,
          protocol_slug: "",
          payment_id: paymentId,
          // A licence tester's purchase is free: recorded at 0, so it is never a sale or refundable.
          amount_paisa: verdict.test ? 0 : CALM_GUT_PLAY_PRICE_PAISA,
          source: "play",
        })
      ).subscriber;
    if (sub.status !== "active") return answer({ ok: false, error: "ended" }, 409);
    // The funnel sends the welcome email, adds the contact and counts the
    // sale. Only on the first call: the daily sweep covers a failed one.
    if (!existing) await notifyPlaySale("sale", sub);

    // Only now that the place exists. If this fails, the app re-sends any
    // unconsumed purchase when it next opens (play-join.tsx), which lands
    // here again and finds the same place.
    const consumed = await consumeProductPurchase(purchaseToken, CALM_GUT_PLAY_SKU).catch((e) => {
      console.error("[app-course-play] consume failed:", e);
      return false;
    });

    const rawId = await claimCourseDevice(sub.subscriber_id, deviceIdFromCookieHeader(req.headers.get("cookie")));
    const res = answer({ ok: true, url: `/app/${sub.app_token}`, consumed });
    const secure = isHttps(req);
    if (rawId) res.cookies.set(COURSE_DEVICE_COOKIE, rawId, deviceCookieOptions(secure));
    res.cookies.set(COURSE_HOME_COOKIE, sub.app_token, homeCookieOptions(secure));
    return res;
  } catch (err) {
    console.error("[app-course-play] failed:", err);
    return answer({ ok: false, error: "failed" }, 500);
  }
}
