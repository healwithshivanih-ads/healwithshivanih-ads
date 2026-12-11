/**
 * /app/calm-gut — where the Calm Gut store app opens (course-signin.ts).
 * A phone that has signed in before carries a home cookie with its token and
 * goes straight to its course; anyone else gets the email-and-code sign-in,
 * and inside the Play app also "Join Calm Gut" (Google Play payment).
 * A static segment, so it wins over /app/[token].
 */
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { resolveCourseToken } from "@/lib/fmdb/course-store";
import { COURSE_HOME_COOKIE } from "@/lib/fmdb/course-signin";
import { playBillingConfigured } from "@/lib/fmdb/play-billing";
import { CourseSignIn } from "./course-sign-in";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Calm Gut — The Ochre Tree",
  description: "Your Calm Gut course.",
  manifest: "/ochre-app/calm-gut-play.webmanifest",
  icons: {
    icon: [
      { url: "/ochre-app/calm-gut/favicon-32.png", sizes: "32x32", type: "image/png" },
      { url: "/ochre-app/calm-gut/icon-192.png", sizes: "192x192", type: "image/png" },
    ],
    apple: "/ochre-app/calm-gut/apple-touch-icon.png",
  },
  appleWebApp: { capable: true, statusBarStyle: "default", title: "Calm Gut" },
};

export default async function CalmGutFrontDoor() {
  const home = (await cookies()).get(COURSE_HOME_COOKIE)?.value ?? "";
  if (/^[a-f0-9]{16,64}$/i.test(home)) {
    const listener = await resolveCourseToken(home, "calm-gut").catch(() => null);
    if (listener?.kind === "buyer") redirect(`/app/${home}`);
  }
  // The in-app join shows only when the server can check Google purchases
  // AND the phone is the Play app with billing (play-join.tsx).
  return <CourseSignIn playReady={playBillingConfigured()} />;
}
