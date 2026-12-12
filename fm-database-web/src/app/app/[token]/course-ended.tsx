/**
 * Shown on a course link that is closed: refunded, its year is over
 * (guided-tier.ts::COURSE_ACCESS_MONTHS), or its 8 free pilot weeks are over
 * (guided-tier.ts::PILOT_ACCESS_WEEKS). Polite and final: no price, no buy
 * link, no website and no sales line (Google Play's reader-app rule), no
 * "link broken", nothing to tap. Nothing is sent to the person either: they
 * see this only when they open the app.
 */
import { SequoyaFonts, SequoyaRingMark } from "@/components/sequoya/sequoya-brand";

export type CourseEndReason = "refunded" | "year" | "pilot";

/** "11 December 2027" from YYYY-MM-DD; "" when unreadable. */
export function courseEndDateLabel(ymd: string | null | undefined): string {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return "";
  const t = Date.parse(`${ymd}T00:00:00Z`);
  if (!Number.isFinite(t)) return "";
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(t),
  );
}

export function CourseEndedScreen({
  reason = "refunded",
  lastDay,
}: {
  reason?: CourseEndReason;
  /** The last open day (YYYY-MM-DD), for reason "year" or "pilot". */
  lastDay?: string | null;
}) {
  const until = reason === "year" || reason === "pilot" ? courseEndDateLabel(lastDay) : "";
  return (
    <div className="ochre-app sequoya">
      <SequoyaFonts />
      <div className="app">
        <div className="token-screen cg-gate" style={{ position: "relative", height: "100dvh" }}>
          <span className="big-mark">
            <SequoyaRingMark size={56} />
          </span>
          <div className="cg-gate-body">
            {reason === "pilot" ? (
              <>
                <h1 className="cg-gate-h">Your Calm Gut pilot has ended</h1>
                <p>
                  {until ? <>Your 8 free weeks ran until {until}. </> : null}
                  Thank you for trying it first, and for telling us how it went.
                </p>
                <p>
                  The breathing, the pauses and the habits you practised are yours to keep. No more reminders will come
                  from this app.
                </p>
              </>
            ) : reason === "year" ? (
              <>
                <h1 className="cg-gate-h">Your Calm Gut year has ended</h1>
                <p>
                  {until ? <>Your place in the course ran until {until}. </> : null}
                  Thank you for spending the year with it.
                </p>
                <p>
                  The breathing, the pauses and the habits you practised are yours to keep. No more reminders will come
                  from this app.
                </p>
              </>
            ) : (
              <>
                <h1 className="cg-gate-h">This course has ended</h1>
                <p>Your access to Calm Gut has been closed, and no more reminders will come from this app.</p>
              </>
            )}
            <p>
              If you think this is a mistake, write to <b>hello@theochretree.com</b>.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
