/**
 * Sign-in for the Calm Gut store app (Play Store, 11 Dec 2026).
 *
 * A buyer's course lives at /app/<token>, a private link. The store app has
 * no link to open, so it starts at /app/calm-gut: the buyer types the email
 * they bought with, gets a 6-digit code there, and lands on their own
 * /app/<token>. It reuses the two-phone codes in course-devices.ts, so a
 * sign-in IS "add this phone": the least-used phone drops off past two.
 *
 * - The code goes only to the address on record; the answer to "send" is the
 *   same whether or not that email bought the course, so the screen never
 *   tells a stranger who is on it.
 * - After a right code the phone keeps a home cookie holding its token, so
 *   the app's icon reopens the course straight away next time.
 * - Google's reviewers cannot read a buyer's inbox: COURSE_REVIEW_EMAIL +
 *   COURSE_REVIEW_CODE (Fly secrets) let that ONE demo address in with a fixed
 *   code. Both unset = no demo login at all.
 */

import crypto from "node:crypto";
import { courseAccessEnded, listGuidedSubscribers, type GuidedSubscriber } from "./guided-tier";

export const COURSE_HOME_COOKIE = "ochre_course_home";

export function normaliseEmail(raw: unknown): string {
  const e = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return e.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : "";
}

/** The newest ACTIVE course record on this email that includes `slug`: an
 *  open place first, else one whose year is over. An ended place still signs
 *  in, and lands on its link, which says "Your Calm Gut year has ended": the
 *  same answer the link gives, and only after the right code, so the screen
 *  still never tells a stranger who is on it. */
export async function findCourseBuyerByEmail(
  email: string,
  slug = "calm-gut",
  now: Date = new Date(),
): Promise<GuidedSubscriber | null> {
  const needle = normaliseEmail(email);
  if (!needle) return null;
  const subs = (await listGuidedSubscribers()).filter(
    (s) => s.product === "course" && s.status === "active" && s.email === needle && s.courses.includes(slug),
  );
  const ended = (s: GuidedSubscriber) => (courseAccessEnded(s, now) ? 1 : 0);
  subs.sort((a, b) => ended(a) - ended(b) || (b.created_at || "").localeCompare(a.created_at || ""));
  return subs[0] ?? null;
}

/** Is this the store reviewers' demo login? Constant-time on the code. */
export function isReviewLogin(
  email: string,
  code: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const want = normaliseEmail(env.COURSE_REVIEW_EMAIL);
  const wantCode = (env.COURSE_REVIEW_CODE || "").trim();
  if (!want || !/^\d{6}$/.test(wantCode)) return false;
  if (normaliseEmail(email) !== want) return false;
  const got = String(code).replace(/\D/g, "");
  if (got.length !== 6) return false;
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(wantCode));
}

/** The review address skips the email: no code is sent to it. */
export function isReviewEmail(email: string, env: Record<string, string | undefined> = process.env): boolean {
  const want = normaliseEmail(env.COURSE_REVIEW_EMAIL);
  return !!want && normaliseEmail(email) === want && /^\d{6}$/.test((env.COURSE_REVIEW_CODE || "").trim());
}

/** Home cookie: long-lived, httpOnly, holds the buyer's own app token. */
export function homeCookieOptions(secure: boolean) {
  return { httpOnly: true, secure, sameSite: "lax" as const, path: "/app", maxAge: 400 * 86_400 };
}
