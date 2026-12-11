/**
 * /app/calm-gut/privacy — the Calm Gut app's privacy page, the link on its
 * Google Play listing. Wording approved by Shivani on 11 Dec 2026
 * (docs/CALM_GUT_PLAY_LISTING.md §6). Change the words only with her.
 */
import type { Metadata } from "next";
import { LegalPage, h2 } from "../legal-page";

export const metadata: Metadata = {
  title: "Calm Gut: privacy",
  robots: { index: true, follow: true },
};

export default function CalmGutPrivacy() {
  return (
    <LegalPage title="Calm Gut: privacy">
      <p>
        Calm Gut is run by Conscious Craft Private Limited, Mumbai, India (&ldquo;we&rdquo;). This page covers the Calm
        Gut app and course.
      </p>
      <h2 style={h2}>What we keep</h2>
      <ul style={{ margin: 0, paddingLeft: 20 }}>
        <li>Your name, email address and, if you gave one, your phone number, from when you joined.</li>
        <li>
          What you choose to log in the app: your daily diary (bloating, meals, bowel, stress, sleep and any note you
          write) and your answers to the 5-question check.
        </li>
        <li>Which tracks you&apos;ve listened to and when, so the next week opens and your days listened are right.</li>
        <li>
          A random ID for each phone you use, so your course stays on two phones, and, if you turn reminders on, your
          phone&apos;s notification address and the time you chose.
        </li>
      </ul>
      <h2 style={h2}>What we use it for</h2>
      <p>
        Only to run your course: signing you in, opening each week, showing your own progress back to you, and sending
        the reminders you asked for. Your coach team may read your diary and check-in answers to look after the course
        and to improve it.
      </p>
      <h2 style={h2}>What we don&apos;t do</h2>
      <p>
        We don&apos;t sell your data, show ads, or share your data with anyone for their own use. Services that help us
        run the app (email delivery, phone notifications, secure storage) handle it only on our behalf.
      </p>
      <h2 style={h2}>How long we keep it</h2>
      <p>
        For as long as your course is active, and up to 12 months after it ends, unless you ask us to delete it sooner.
      </p>
      <h2 style={h2}>Deleting your data</h2>
      <p>
        Write to <strong>hello@theochretree.com</strong> from the email you joined with and ask us to delete your Calm
        Gut data. We do it within 30 days and confirm by email. <a href="/app/calm-gut/delete">More on deleting your data</a>.
      </p>
      <h2 style={h2}>Questions</h2>
      <p>hello@theochretree.com</p>
      <p style={{ fontSize: 13, color: "var(--cg-muted)" }}>Last updated 11 December 2026.</p>
    </LegalPage>
  );
}
