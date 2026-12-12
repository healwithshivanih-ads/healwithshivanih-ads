"use client";

/**
 * Calm Gut — slow breathing, any time (overlay "course-breathe").
 *
 * A hold-to-breathe circle: press and hold while breathing in (the circle
 * fills over about 4 s), let go and breathe out (it empties over about 6 s).
 * About six breaths a minute, for 3 to 5 breaths. The design is the website
 * check-in Shivani liked on 11 Dec (calm-gut-looks/round2/v3.html).
 *
 * Not a second breathing system: the pace is written in the same phase shape
 * as the plan's guided breathing (AppBreathwork["phases"]) and the circle
 * moves on the same easing and scale range as BreathOverlay (ochre-breath.tsx).
 * What differs is who leads: here the listener holds, unless they choose
 * "let the circle lead", which runs the same pace on its own (for anyone who
 * cannot press and hold).
 *
 * Android (the Play app is a TWA): a short vibration as each in-breath fills
 * and each out-breath ends, where the phone supports it. Reduced motion: the
 * circle keeps its size and deepens in colour instead (CSS, app.css). Space or
 * Enter works like pressing; the cue is announced once per phase.
 *
 * Nothing here is saved, and there is nothing to buy or join. All wording is
 * DRAFT (CALM_GUT_BREATHE in course-readings.ts) until Shivani approves it.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { AppBreathwork } from "@/lib/fmdb/client-app";
import { CALM_GUT_BREATHE as COPY } from "@/lib/fmdb/course-readings";
import { BW_MAX, BW_MIN, bwEase } from "./ochre-breath";

/** About six breaths a minute: 4 s in, 6 s out, no holds. */
export const CALM_GUT_PACE: AppBreathwork["phases"] = [
  { key: "in", label: "Breathe in", cue: "Keep holding as you breathe in", secs: 4, action: "expand" },
  { key: "out", label: "Breathe out", cue: "Out slowly, longer than the in-breath", secs: 6, action: "shrink" },
];
const IN_SECS = CALM_GUT_PACE[0].secs;
const OUT_SECS = CALM_GUT_PACE[1].secs;
/** A press shorter than this is not counted as a breath. */
const MIN_HOLD_SECS = 2;
export const BREATH_COUNTS = [3, 4, 5] as const;
type Count = (typeof BREATH_COUNTS)[number];

type Phase = "ready" | "in" | "full" | "out" | "rest" | "done";

/* DRAFT cue lines, one per phase (announced to screen readers once each). */
const CUE: Record<Phase, string> = {
  ready: "Press and hold the circle as you breathe in.",
  in: "Breathe in, slowly…",
  full: "Let go, and breathe out.",
  out: "And out, longer than the in-breath…",
  rest: "Press and hold again as you breathe in.",
  done: "",
};
const SHORT_CUE = "Hold a little longer as you breathe in.";

function buzz(ms: number | number[]) {
  try {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") navigator.vibrate(ms);
  } catch {
    /* some browsers throw if the page has not been touched yet */
  }
}

export function CourseBreatheOverlay({ onClose }: { onClose: () => void }) {
  const [target, setTarget] = useState<Count>(3);
  const [lead, setLead] = useState(false);
  const [phase, setPhase] = useState<Phase>("ready");
  const [cue, setCue] = useState(CUE.ready);
  const [breaths, setBreaths] = useState(0);
  const [secsLeft, setSecsLeft] = useState<number | null>(null);

  const circleRef = useRef<HTMLButtonElement>(null);
  const headRef = useRef<HTMLHeadingElement>(null);
  const tick = useRef(0);
  // engine state in refs so the timer never reads a stale render
  const ph = useRef<Phase>("ready");
  const level = useRef(0); // lungs: 0 empty → 1 full
  const from = useRef(0); // level when the current phase began
  const t0 = useRef(0); // when the current phase began
  const pressAt = useRef(0);
  const count = useRef(0);
  const targetRef = useRef<Count>(3);
  const leadRef = useRef(false);

  const paint = useCallback((lvl: number) => {
    level.current = lvl;
    const el = circleRef.current;
    if (!el) return;
    el.style.setProperty("--lvl", lvl.toFixed(3));
    el.style.setProperty("--scale", (BW_MIN + (BW_MAX - BW_MIN) * lvl).toFixed(3));
  }, []);

  const go = useCallback((next: Phase, text?: string) => {
    ph.current = next;
    from.current = level.current;
    t0.current = performance.now();
    setPhase(next);
    setCue(text ?? CUE[next]);
  }, []);

  const stopTimer = useCallback(() => {
    if (tick.current) window.clearInterval(tick.current);
    tick.current = 0;
  }, []);

  // press = start (or restart) the in-breath from wherever the circle is
  const press = useCallback(() => {
    const p = ph.current;
    if (p === "in" || p === "full" || p === "done") return;
    pressAt.current = performance.now();
    buzz(12);
    go("in");
  }, [go]);

  // release = start the out-breath; count it if the in-breath was long enough
  const release = useCallback(() => {
    const p = ph.current;
    if (p !== "in" && p !== "full") return;
    const held = (performance.now() - pressAt.current) / 1000;
    if (held >= MIN_HOLD_SECS) {
      count.current += 1;
      setBreaths(count.current);
      go("out");
    } else {
      go("out", SHORT_CUE);
    }
  }, [go]);

  const loop = useCallback(() => {
    const p = ph.current;
    const secs = (performance.now() - t0.current) / 1000;
    if (p === "in" || p === "full") {
      // fill the rest of the way in what is left of 4 s
      const span = Math.max(IN_SECS * (1 - from.current), 0.001);
      const prog = Math.min(secs / span, 1);
      paint(from.current + (1 - from.current) * bwEase(prog));
      setSecsLeft(p === "in" ? Math.max(1, Math.ceil(span - secs)) : null);
      if (p === "in" && prog >= 1) {
        buzz(30);
        if (leadRef.current) {
          pressAt.current = performance.now() - IN_SECS * 1000;
          release();
        } else go("full");
      }
    } else if (p === "out") {
      const span = Math.max(OUT_SECS * from.current, 0.001);
      const prog = Math.min(secs / span, 1);
      paint(from.current * (1 - bwEase(prog)));
      setSecsLeft(Math.max(1, Math.ceil(span - secs)));
      if (prog >= 1) {
        setSecsLeft(null);
        if (count.current >= targetRef.current) {
          buzz([20, 80, 20]);
          stopTimer();
          go("done");
          return;
        }
        buzz(15);
        if (leadRef.current) {
          pressAt.current = performance.now();
          go("in");
        } else go("rest");
      }
    }
  }, [go, paint, release, stopTimer]);

  const startTimer = useCallback(() => {
    if (!tick.current) tick.current = window.setInterval(loop, 50);
  }, [loop]);

  const reset = () => {
    stopTimer();
    count.current = 0;
    setBreaths(0);
    setSecsLeft(null);
    level.current = 0;
    paint(0);
    go("ready");
    startTimer();
  };

  useEffect(() => {
    paint(0);
    headRef.current?.focus();
    startTimer();
    return stopTimer;
  }, [paint, startTimer, stopTimer]);

  const chooseTarget = (n: Count) => {
    targetRef.current = n;
    setTarget(n);
  };
  const toggleLead = () => {
    const next = !leadRef.current;
    leadRef.current = next;
    setLead(next);
    if (next && (ph.current === "ready" || ph.current === "rest")) {
      pressAt.current = performance.now();
      go("in");
    }
    // handing the pace back mid in-breath: nobody is pressing, so breathe out
    if (!next && (ph.current === "in" || ph.current === "full")) release();
  };

  const done = phase === "done";
  const started = phase !== "ready";

  return (
    <div className="overlay-scroll cg-overlay">
      <button className="cg-back" onClick={onClose}>
        ‹ Back
      </button>
      <div className="cg-screen cg-br">
        <h1 className="cg-br-title" ref={headRef} tabIndex={-1}>
          {COPY.title}
        </h1>
        <p className="cg-sub">{COPY.intro}</p>

        {done ? (
          <div className="cg-br-stage" role="status">
            <p className="cg-br-done">
              {breaths} slow {breaths === 1 ? "breath" : "breaths"}.
            </p>
            <p className="cg-p">{COPY.done}</p>
            <div className="cg-btns">
              <button className="cg-btn" onClick={reset}>
                Again
              </button>
              <button className="cg-btn ghost" onClick={onClose}>
                Done
              </button>
            </div>
          </div>
        ) : (
          <div className="cg-br-stage">
            <button
              ref={circleRef}
              type="button"
              className={"cg-br-circle is-" + phase}
              aria-label={lead ? "Breathing circle, leading the pace" : "Hold to breathe in, let go to breathe out"}
              aria-describedby="cg-br-cue cg-br-count"
              disabled={lead}
              onPointerDown={(e) => {
                e.preventDefault();
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch {
                  /* older WebViews */
                }
                press();
              }}
              onPointerUp={release}
              onPointerCancel={release}
              onContextMenu={(e) => e.preventDefault()}
              onKeyDown={(e) => {
                if (e.key === " " || e.key === "Enter") {
                  e.preventDefault();
                  if (!e.repeat) press();
                }
              }}
              onKeyUp={(e) => {
                if (e.key === " " || e.key === "Enter") {
                  e.preventDefault();
                  release();
                }
              }}
            >
              <span className="cg-br-ring" aria-hidden />
              <span className="cg-br-core" aria-hidden />
              <span className="cg-br-n" aria-hidden>
                {secsLeft ?? ""}
              </span>
            </button>
            <p id="cg-br-cue" className="cg-br-cue" aria-live="polite">
              {cue}
            </p>
            <p id="cg-br-count" className="cg-br-count">
              {breaths} of {target} breaths
            </p>
          </div>
        )}

        {!done && (
          <div className="cg-card">
            <div className="cg-seg-row">
              <span className="cg-seg-label" id="cg-br-how-many">
                How many breaths
              </span>
              <div className="cg-seg" role="radiogroup" aria-labelledby="cg-br-how-many">
                {BREATH_COUNTS.map((n) => (
                  <button
                    key={n}
                    type="button"
                    role="radio"
                    aria-checked={target === n}
                    className={target === n ? "on" : ""}
                    disabled={started && n <= breaths}
                    onClick={() => chooseTarget(n)}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </div>
            <div className="cg-seg-row">
              <span className="cg-seg-label" id="cg-br-lead">
                Let the circle lead
              </span>
              <button
                type="button"
                className={"cg-br-switch" + (lead ? " on" : "")}
                role="switch"
                aria-checked={lead}
                aria-labelledby="cg-br-lead"
                onClick={toggleLead}
              >
                <span aria-hidden />
              </button>
            </div>
            <p className="cg-br-small">If pressing and holding is hard, the circle can set the pace on its own. Just follow it.</p>
          </div>
        )}

        <div className="cg-card">
          <h2 className="cg-br-h2">{COPY.whyTitle}</h2>
          {COPY.why.map((line) => (
            <p key={line} className="cg-p">
              {line}
            </p>
          ))}
          <p className="cg-p">{COPY.honest}</p>
          <p className="cg-br-small">{COPY.sources}</p>
        </div>
      </div>
    </div>
  );
}
