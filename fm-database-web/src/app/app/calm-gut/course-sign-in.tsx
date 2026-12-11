"use client";

/**
 * The Calm Gut store app's sign-in (course-signin.ts): email → 6-digit code →
 * the buyer's own course. Same look as the third-phone gate.
 */

import { useEffect, useState } from "react";
import { SequoyaFonts } from "@/components/sequoya/sequoya-brand";
import { PLAY_STUCK_TEXT, PlayJoin, playPrice, playService, resumePlayPurchases } from "./play-join";

async function post(extra: Record<string, unknown>) {
  const res = await fetch("/api/app-course-signin", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(extra),
  });
  const j = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; triesLeft?: number; url?: string };
  return { ok: res.ok && j.ok === true, error: j.error ?? "", triesLeft: j.triesLeft, url: j.url ?? "" };
}

const ERRORS: Record<string, string> = {
  email: "That doesn't look like an email address.",
  limit: "That's the most tries for one day. Try again tomorrow, or write to hello@theochretree.com.",
  wrong: "That code isn't right.",
  expired: "That code has expired. Ask for a new one.",
  used_up: "Too many wrong tries. Ask for a new code.",
  none: "Ask for a code first.",
};

export function CourseSignIn({ playReady = false }: { playReady?: boolean }) {
  const [step, setStep] = useState<"email" | "code">("email");
  const [svc, setSvc] = useState<Awaited<ReturnType<typeof playService>>>(null);
  const [price, setPrice] = useState("");
  const [joining, setJoining] = useState(false);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  // Inside the Play app (billing on): finish any purchase this phone left
  // unfinished, then offer "Join Calm Gut" if Google has the product.
  useEffect(() => {
    if (!playReady) return;
    let live = true;
    void (async () => {
      const s = await playService();
      if (!s || !live) return;
      const resumed = await resumePlayPurchases(s);
      if (!live) return;
      if (resumed.kind === "done") {
        window.location.replace(resumed.url);
        return;
      }
      if (resumed.kind === "stuck") setMsg(PLAY_STUCK_TEXT);
      const p = await playPrice(s);
      if (live && p) {
        setSvc(s);
        setPrice(p);
      }
    })();
    return () => {
      live = false;
    };
  }, [playReady]);

  const send = async () => {
    setBusy(true);
    setMsg("");
    const r = await post({ action: "send", email });
    setBusy(false);
    if (r.ok) {
      setStep("code");
      setCode("");
    } else setMsg(ERRORS[r.error] ?? "The code couldn't be sent just now. Try again in a minute.");
  };

  const verify = async () => {
    setBusy(true);
    setMsg("");
    const r = await post({ action: "verify", email, code });
    if (r.ok && r.url.startsWith("/app/")) {
      window.location.replace(r.url);
      return;
    }
    setBusy(false);
    setMsg(
      r.error === "wrong" && r.triesLeft
        ? `${ERRORS.wrong} ${r.triesLeft} ${r.triesLeft === 1 ? "try" : "tries"} left.`
        : (ERRORS[r.error] ?? "That didn't work. Try again."),
    );
  };

  if (joining && svc) {
    return (
      <div className="ochre-app sequoya">
        <SequoyaFonts />
        <div className="app">
          <PlayJoin price={price} onSignIn={() => setJoining(false)} />
        </div>
      </div>
    );
  }

  return (
    <div className="ochre-app sequoya">
      <SequoyaFonts />
      <div className="app">
        <div className="token-screen cg-gate" style={{ position: "relative", height: "100dvh" }}>
          {/* eslint-disable-next-line @next/next/no-img-element -- a fixed 64px app icon; next/image adds nothing here */}
          <img src="/ochre-app/calm-gut/icon-192.png" alt="" width={64} height={64} style={{ borderRadius: 15 }} />
          <div className="t">Calm Gut</div>
          <div className="cg-gate-body">
            {step === "email" ? (
              <form
                style={{ display: "flex", flexDirection: "column", gap: 12 }}
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!busy && email) void send();
                }}
              >
                <h1 className="cg-gate-h">Sign in to your course</h1>
                <p>Enter the email you used when you joined. We&apos;ll send a 6-digit code there.</p>
                <input
                  className="cg-code"
                  style={{ letterSpacing: "normal", fontSize: 17, fontWeight: 400, textAlign: "left" }}
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value.trim())}
                  aria-label="Email"
                />
                <button className="cg-btn wide" type="submit" disabled={busy || !email}>
                  {busy ? "Sending…" : "Email me a code"}
                </button>
              </form>
            ) : (
              <form
                style={{ display: "flex", flexDirection: "column", gap: 12 }}
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!busy && code.length === 6) void verify();
                }}
              >
                <h1 className="cg-gate-h">Check your email</h1>
                <p>
                  If <strong>{email}</strong> has a Calm Gut place, a code is on its way. It works for 15 minutes.
                </p>
                <input
                  className="cg-code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="6-digit code"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  aria-label="6-digit code"
                />
                <button className="cg-btn wide" type="submit" disabled={busy || code.length !== 6}>
                  {busy ? "Checking…" : "Open my course"}
                </button>
                <button
                  type="button"
                  className="cg-link-btn"
                  disabled={busy}
                  onClick={() => {
                    setStep("email");
                    setMsg("");
                  }}
                >
                  Use a different email
                </button>
                <button type="button" className="cg-link-btn" disabled={busy} onClick={() => void send()}>
                  Send a new code
                </button>
              </form>
            )}
            {msg && <div className="cg-error">{msg}</div>}
            {svc && price && step === "email" && (
              <button type="button" className="cg-btn ghost wide" onClick={() => setJoining(true)}>
                New to Calm Gut? Join here
              </button>
            )}
            <p style={{ fontSize: 13, color: "var(--cg-muted)" }}>
              <a href="/app/calm-gut/privacy" style={{ color: "inherit" }}>
                Privacy
              </a>
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
