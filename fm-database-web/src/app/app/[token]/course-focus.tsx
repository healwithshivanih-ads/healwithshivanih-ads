"use client";

/**
 * Calm Gut — "What bothers you most?" (course focus, Shivani 12 Dec 2026).
 *
 * One question, four answers. "Acidity and heartburn" opens "Cool, calm
 * chest" in week 2 instead of week 7; every other answer keeps the standard
 * order (courses.ts::focusOrder). Asked on Today until it is answered, and
 * changeable any time on Help. A change never locks a session that is
 * already open: only the sessions still to come move (withCourseFocus).
 *
 * The order is worked out on the server, so after a save the page reloads to
 * pick up the new list of sessions.
 *
 * Wording lives in courses.ts (CALM_GUT_FOCUS) and is a DRAFT awaiting
 * Shivani's approval.
 */

import { useState } from "react";
import type { CourseFocusId } from "@/lib/fmdb/courses";
import { useCourse } from "./ochre-course";

function reloadApp() {
  window.location.reload();
}

export function CourseFocusCard({
  mode,
  onSaved = reloadApp,
}: {
  /** "ask": on Today, only while unanswered. "change": on Help, once answered. */
  mode: "ask" | "change";
  onSaved?: () => void;
}) {
  const { course, token } = useCourse();
  const [busy, setBusy] = useState<CourseFocusId | null>(null);
  const [note, setNote] = useState("");
  const focus = course.focus;
  // Nothing left to reorder once every session is open.
  if (!focus || course.finished) return null;
  if (mode === "ask" && focus.answer) return null;
  if (mode === "change" && !focus.answer) return null;

  const choose = async (answer: CourseFocusId) => {
    if (busy) return;
    if (answer === focus.answer) return;
    setBusy(answer);
    setNote("");
    try {
      const res = await fetch("/api/app-course", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, action: "focus", course: course.slug, answer }),
      });
      const j = (await res.json().catch(() => ({}))) as { ok?: boolean };
      if (res.ok && j.ok === true) {
        setNote("Saved.");
        onSaved();
        return;
      }
      setNote("That didn't save. Try again.");
    } catch {
      setNote("That didn't save. Try again.");
    }
    setBusy(null);
  };

  return (
    <div className="cg-card" data-testid={`course-focus-${mode}`}>
      <h2 className="cg-h2">{focus.question}</h2>
      <p className="cg-p">{mode === "ask" ? focus.askNote : focus.changeNote}</p>
      <div className="cg-lines" role="radiogroup" aria-label={focus.question}>
        {focus.options.map((o) => {
          const on = focus.answer === o.id;
          return (
            <button
              key={o.id}
              className={"cg-track" + (on ? " current" : "")}
              role="radio"
              aria-checked={on}
              disabled={busy !== null}
              onClick={() => void choose(o.id)}
            >
              <span className="cg-track-l">
                <span className="cg-t">{o.label}</span>
              </span>
              <span className="cg-track-r">
                <span className="cg-m">{busy === o.id ? "Saving…" : on ? "✓" : ""}</span>
              </span>
            </button>
          );
        })}
      </div>
      {note && (
        <p className="cg-m" role="status" style={{ margin: 0 }}>
          {note}
        </p>
      )}
    </div>
  );
}
