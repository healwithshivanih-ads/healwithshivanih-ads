/**
 * POST /api/app-course-signin — the Calm Gut store app's front door
 * (course-signin.ts). Public: no token, so every answer is careful.
 *
 *   send    { email }        → emails a 6-digit code IF that email has an active
 *                              Calm Gut place. Always answers { ok: true }, so the
 *                              screen never says who bought the course.
 *   verify  { email, code }  → right code: this phone is added (two-phone rule),
 *                              the device + home cookies are set, and
 *                              { ok: true, url: "/app/<token>" } comes back.
 *
 * Runs where buyers are (Fly). On the Mac it is off, like the two-phone limit,
 * unless COURSE_DEVICE_LIMIT=1 turns it on for testing.
 * Covered by the "/api/app-course" prefix in PUBLIC_PATH_PREFIXES.
 */
import { NextRequest, NextResponse } from "next/server";
import { allowDaily } from "@/lib/fmdb/rate-limit";
import {
  COURSE_DEVICE_COOKIE,
  admitReviewDevice,
  courseDeviceLimitActive,
  deviceCookieOptions,
  deviceIdFromCookieHeader,
  issueCourseCode,
  sendCourseCodeEmail,
  verifyCourseCode,
} from "@/lib/fmdb/course-devices";
import {
  COURSE_HOME_COOKIE,
  findCourseBuyerByEmail,
  homeCookieOptions,
  isReviewEmail,
  isReviewLogin,
  normaliseEmail,
} from "@/lib/fmdb/course-signin";
import { getCourse } from "@/lib/fmdb/courses";

export const dynamic = "force-dynamic";

const SLUG = "calm-gut";

function isHttps(req: Request): boolean {
  const proto = req.headers.get("x-forwarded-proto");
  if (proto) return proto.split(",")[0].trim() === "https";
  try {
    return new URL(req.url).protocol === "https:";
  } catch {
    return false;
  }
}

function clientIp(req: NextRequest): string {
  return req.headers.get("fly-client-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
}

function answer(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status });
}

export async function POST(req: NextRequest) {
  if (!courseDeviceLimitActive()) return new NextResponse("Not Found", { status: 404 });
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return answer({ ok: false, error: "invalid" }, 400);
  }
  const action = body.action === "send" || body.action === "verify" ? body.action : "";
  const email = normaliseEmail(body.email);
  if (!action) return answer({ ok: false, error: "invalid" }, 400);
  if (!email) return answer({ ok: false, error: "email" }, 400);

  const ip = clientIp(req);
  const perIp = action === "send" ? 30 : 60;
  const perEmail = action === "send" ? 8 : 20;
  if (
    !(await allowDaily(`course-signin-${action}-ip`, ip, perIp)).ok ||
    !(await allowDaily(`course-signin-${action}-email`, email, perEmail)).ok
  ) {
    return answer({ ok: false, error: "limit" }, 429);
  }

  if (action === "send") {
    // The review address never gets an email: its code is fixed.
    if (isReviewEmail(email)) return answer({ ok: true });
    try {
      const sub = await findCourseBuyerByEmail(email, SLUG);
      if (sub) {
        const issued = await issueCourseCode(sub.subscriber_id);
        if (issued.ok) {
          const title = getCourse(SLUG)?.title ?? "Calm Gut";
          const first = (sub.display_name || "").trim().split(/\s+/)[0] ?? "";
          await sendCourseCodeEmail(sub.email, first, title, issued.code, "sign-in");
        }
      }
    } catch (err) {
      console.error("[app-course-signin] send failed:", err);
    }
    return answer({ ok: true });
  }

  // verify
  const code = typeof body.code === "string" ? body.code : "";
  const deviceId = deviceIdFromCookieHeader(req.headers.get("cookie"));
  try {
    const sub = await findCourseBuyerByEmail(email, SLUG);
    if (!sub) return answer({ ok: false, error: "wrong" }, 400);
    let rawId: string;
    if (isReviewLogin(email, code)) {
      rawId = await admitReviewDevice(sub.subscriber_id, deviceId);
    } else {
      const r = await verifyCourseCode(sub.subscriber_id, code, deviceId);
      if (!r.ok) return answer({ ok: false, error: r.reason, triesLeft: r.triesLeft }, 400);
      rawId = r.rawId;
    }
    const res = answer({ ok: true, url: `/app/${sub.app_token}` });
    const secure = isHttps(req);
    res.cookies.set(COURSE_DEVICE_COOKIE, rawId, deviceCookieOptions(secure));
    res.cookies.set(COURSE_HOME_COOKIE, sub.app_token, homeCookieOptions(secure));
    return res;
  } catch (err) {
    console.error("[app-course-signin] verify failed:", err);
    return answer({ ok: false, error: "failed" }, 500);
  }
}
