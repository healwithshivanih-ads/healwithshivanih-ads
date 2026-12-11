/**
 * Plain reading page for the Calm Gut store app's public texts (privacy,
 * deleting your data). Linked from the Play listing, so it must load with no
 * sign-in. Same look as the sign-in screen.
 */
import { SequoyaFonts } from "@/components/sequoya/sequoya-brand";

export function LegalPage({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="ochre-app sequoya">
      <SequoyaFonts />
      <div className="app">
        <main
          className="cg-gate-body"
          style={{ maxWidth: 560, margin: "0 auto", padding: "40px 22px 64px", textAlign: "left" }}
        >
          <p style={{ fontSize: 13, color: "var(--cg-muted)" }}>
            <a href="/app/calm-gut" style={{ color: "inherit" }}>
              Calm Gut
            </a>
          </p>
          <h1 className="cg-gate-h">{title}</h1>
          {children}
        </main>
      </div>
    </div>
  );
}

export const h2: React.CSSProperties = {
  fontFamily: "'Fraunces', Georgia, serif",
  fontSize: 19,
  fontWeight: 500,
  margin: "14px 0 0",
  color: "var(--cg-ink)",
};
