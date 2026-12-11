/**
 * /app/calm-gut/delete — how to have your Calm Gut data deleted. The "delete
 * data" link on the Google Play listing's Data safety section. Same promise
 * as the privacy page (within 30 days, confirmed by email).
 */
import type { Metadata } from "next";
import { LegalPage, h2 } from "../legal-page";

export const metadata: Metadata = {
  title: "Calm Gut: delete your data",
  robots: { index: true, follow: true },
};

export default function CalmGutDelete() {
  return (
    <LegalPage title="Delete your Calm Gut data">
      <p>You can ask us to delete your Calm Gut place and everything the app keeps about you, at any time.</p>
      <h2 style={h2}>How</h2>
      <p>
        Write to <strong>hello@theochretree.com</strong> from the email you joined with. Say you&apos;d like your Calm
        Gut data deleted. We do it within 30 days and confirm by email.
      </p>
      <h2 style={h2}>What is deleted</h2>
      <ul style={{ margin: 0, paddingLeft: 20 }}>
        <li>Your name, email address and phone number on your Calm Gut place</li>
        <li>Your daily diary and your 5-question check answers</li>
        <li>Your listening history, reminder settings and the phones signed in to your course</li>
      </ul>
      <p>Once it&apos;s deleted, the course can no longer be opened on any phone.</p>
      <h2 style={h2}>What we may keep</h2>
      <p>A record that a payment was made, where the law requires us to keep it for tax and accounts.</p>
      <p style={{ fontSize: 13, color: "var(--cg-muted)" }}>
        <a href="/app/calm-gut/privacy">Calm Gut privacy</a>
      </p>
    </LegalPage>
  );
}
