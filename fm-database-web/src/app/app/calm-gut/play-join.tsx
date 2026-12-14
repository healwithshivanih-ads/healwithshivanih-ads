"use client";

/**
 * Join Calm Gut inside the Android app, paid with Google Play (play-billing.ts).
 *
 * Shown only where Google's Digital Goods API exists, which is the Play app
 * with billing switched on. A browser, an iPhone or the website never sees it.
 *
 *   about → safety check (calm-gut-screen.ts, same questions as the website)
 *         → a yes: a card per answer + the "has checked" tick
 *           (the self-harm answer ends the visit: Tele-MANAS, no way on)
 *         → name + email → Google's pay sheet → /api/app-course-play
 *         → the course opens, signed in.
 *
 * Answers stay on the phone; only { passed: true, on } goes to the server.
 * Before paying, the details are kept on the phone (localStorage) so a
 * purchase that didn't finish (app closed, no signal) completes on the next
 * open (resumePlayPurchases).
 */

import { useEffect, useMemo, useState } from "react";
import {
  CALM_GUT_SAFETY_TEXT,
  CALM_GUT_SCREEN,
  SCREEN_OUTCOME_TEXT,
  evaluateScreen,
  istDate,
} from "@/lib/fmdb/calm-gut-screen";
import { CALM_GUT_PLAY_SKU, PLAY_BILLING_METHOD } from "@/lib/fmdb/play-billing-shared";

interface ItemDetails {
  itemId: string;
  price: { currency: string; value: string };
}
interface PurchaseDetails {
  itemId: string;
  purchaseToken: string;
}
interface DigitalGoodsService {
  getDetails(ids: string[]): Promise<ItemDetails[]>;
  listPurchases(): Promise<PurchaseDetails[]>;
}

/** Google's billing service, or null outside the Play app. */
export async function playService(): Promise<DigitalGoodsService | null> {
  const w = window as unknown as { getDigitalGoodsService?: (m: string) => Promise<DigitalGoodsService> };
  if (typeof w.getDigitalGoodsService !== "function") return null;
  try {
    return await w.getDigitalGoodsService(PLAY_BILLING_METHOD);
  } catch {
    return null;
  }
}

/** Google's own price for the product, formatted for the phone, or "" if the product isn't there. */
export async function playPrice(svc: DigitalGoodsService): Promise<string> {
  try {
    const [item] = await svc.getDetails([CALM_GUT_PLAY_SKU]);
    if (!item) return "";
    return new Intl.NumberFormat(undefined, { style: "currency", currency: item.price.currency }).format(
      Number(item.price.value),
    );
  } catch {
    return "";
  }
}

const PENDING_KEY = "calmGutPlayPending";
const CRISIS_KEY = "calmGutScreenCrisis";

interface Pending {
  purchaseToken: string;
  name: string;
  email: string;
  phone: string;
  screen: { passed: true; on: string };
}

type Finish = { ok: true; url: string } | { ok: false; error: string };

async function finish(p: Pending): Promise<Finish> {
  try {
    const res = await fetch("/api/app-course-play", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(p),
    });
    const j = (await res.json().catch(() => ({}))) as { ok?: boolean; url?: string; error?: string };
    if (res.ok && j.ok && j.url?.startsWith("/app/")) return { ok: true, url: j.url };
    return { ok: false, error: j.error ?? "failed" };
  } catch {
    return { ok: false, error: "offline" };
  }
}

function readPending(): Pending[] {
  try {
    const v = JSON.parse(localStorage.getItem(PENDING_KEY) || "[]") as Pending[];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
function writePending(list: Pending[]) {
  try {
    if (list.length) localStorage.setItem(PENDING_KEY, JSON.stringify(list));
    else localStorage.removeItem(PENDING_KEY);
  } catch {
    /* private mode: nothing to keep */
  }
}

/**
 * On opening: finish any Calm Gut purchase Google has that this phone never
 * finished. "done" → the url to open; "stuck" → paid, but the details were
 * lost, so a person has to sort it (Google refunds it after 3 days if not).
 */
export async function resumePlayPurchases(
  svc: DigitalGoodsService,
): Promise<{ kind: "none" } | { kind: "done"; url: string } | { kind: "stuck" }> {
  let open: PurchaseDetails[] = [];
  try {
    open = (await svc.listPurchases()).filter((p) => p.itemId === CALM_GUT_PLAY_SKU);
  } catch {
    return { kind: "none" };
  }
  if (open.length === 0) return { kind: "none" };
  const pending = readPending();
  for (const p of open) {
    const mine = pending.find((x) => x.purchaseToken === p.purchaseToken);
    if (!mine) return { kind: "stuck" };
    const r = await finish(mine);
    if (r.ok) {
      writePending(pending.filter((x) => x.purchaseToken !== p.purchaseToken));
      return { kind: "done", url: r.url };
    }
  }
  return { kind: "none" };
}

const ERRORS: Record<string, string> = {
  pending:
    "Google is still processing your payment. Once it clears, open Calm Gut again and your course will be ready.",
  offline: "Your payment went through, but we couldn't reach our server. Open Calm Gut again with a signal and your course will be ready.",
  mismatch: "That purchase belongs to a different email. Write to hello@theochretree.com and we'll sort it today.",
};
const STUCK =
  "Your payment went through, but we couldn't finish setting up your place. Write to hello@theochretree.com and we'll sort it today. If it isn't sorted within 3 days, Google refunds you automatically.";

function CrisisCard() {
  const card = CALM_GUT_SCREEN.find((q) => q.crisis)?.card ?? "";
  const [a, rest] = card.split("14416");
  const [b, c] = (rest ?? "").split("112");
  return (
    <div className="cg-card">
      <p className="cg-p">
        {a}
        <a className="cg-link" href="tel:14416">
          14416
        </a>
        {b}
        <a className="cg-link" href="tel:112">
          112
        </a>
        {c}
      </p>
    </div>
  );
}

export function PlayJoin({
  price,
  onSignIn,
}: {
  price: string;
  onSignIn: () => void;
}) {
  type Step = "about" | "screen" | "result" | "details" | "paying";
  const [step, setStep] = useState<Step>("about");
  const [answers, setAnswers] = useState<Record<number, boolean>>({});
  const [ticks, setTicks] = useState<{ A?: boolean; B?: boolean }>({});
  const [crisisLocked, setCrisisLocked] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [msg, setMsg] = useState("");
  const result = useMemo(() => evaluateScreen(answers, ticks), [answers, ticks]);

  // Once the crisis card has shown, this visit stays on it (as on the website).
  useEffect(() => {
    try {
      if (sessionStorage.getItem(CRISIS_KEY) === "1") setCrisisLocked(true);
    } catch {
      /* ignore */
    }
  }, []);
  const lockCrisis = () => {
    setCrisisLocked(true);
    try {
      sessionStorage.setItem(CRISIS_KEY, "1");
    } catch {
      /* ignore */
    }
  };

  const pay = async () => {
    setMsg("");
    setStep("paying");
    let response: PaymentResponse;
    try {
      const req = new PaymentRequest(
        [{ supportedMethods: PLAY_BILLING_METHOD, data: { sku: CALM_GUT_PLAY_SKU } }],
        { total: { label: "Calm Gut", amount: { currency: "INR", value: "0" } } },
      );
      response = await req.show();
    } catch {
      // Closed the pay sheet, or Google refused: nothing was charged.
      setStep("details");
      setMsg("Nothing was charged. You can try again when you're ready.");
      return;
    }
    const purchaseToken = (response.details as { purchaseToken?: string }).purchaseToken ?? "";
    await response.complete("success").catch(() => undefined);
    if (!purchaseToken) {
      setStep("details");
      setMsg(STUCK);
      return;
    }
    const p: Pending = { purchaseToken, name, email, phone, screen: { passed: true, on: istDate() } };
    writePending([...readPending().filter((x) => x.purchaseToken !== purchaseToken), p]);
    const r = await finish(p);
    if (r.ok) {
      writePending(readPending().filter((x) => x.purchaseToken !== purchaseToken));
      window.location.replace(r.url);
      return;
    }
    setStep("details");
    setMsg(ERRORS[r.error] ?? STUCK);
  };

  if (crisisLocked) {
    return (
      <div className="cg-screen">
        <p className="cg-date">Before you start</p>
        <h1 className="cg-h1">First, look after yourself.</h1>
        <CrisisCard />
        <button type="button" className="cg-link-btn" onClick={onSignIn}>
          Close
        </button>
      </div>
    );
  }

  if (step === "about") {
    return (
      <div className="cg-screen">
        <p className="cg-date">Join Calm Gut</p>
        <h1 className="cg-h1">8 weeks of gut-directed hypnotherapy, at home.</h1>
        <div className="cg-card">
          <p className="cg-p">A new session opens each week, for 8 weeks, from the day you start. Each is 17 to 25 minutes: lie down, close your eyes and listen.</p>
          <p className="cg-p">On the other days, one practice, your choice: 7 minutes, 16 minutes, or a 19-minute one for bed that ends in sleep. And a 4-minute flare-up track for a bad moment.</p>
          <p className="cg-p">A one-tap daily diary and a short check at the start, halfway and the end, so you can see what has changed.</p>
        </div>
        {price && (
          <p className="cg-p">
            <strong>{price}</strong> · one payment, no subscription
          </p>
        )}
        <p className="cg-m">
          7-day money-back: if Calm Gut isn&apos;t for you, tap Refund in the app (or email) within 7 days for a full refund. No questions asked.
        </p>
        <div className="cg-card">
          <p className="cg-m">{CALM_GUT_SAFETY_TEXT}</p>
        </div>
        <button className="cg-btn wide" type="button" onClick={() => setStep("screen")}>
          Start with the safety check
        </button>
        <p className="cg-m">Twelve yes/no questions, about a minute. Your answers stay on your phone.</p>
        <button type="button" className="cg-link-btn" onClick={onSignIn}>
          Already have a place? Sign in
        </button>
      </div>
    );
  }

  if (step === "screen") {
    return (
      <div className="cg-screen">
        <p className="cg-date">Safety check</p>
        <h1 className="cg-h1">Twelve quick questions before you start.</h1>
        <p className="cg-sub">
          Calm Gut is for gut symptoms a doctor has already looked at. These questions find the ones that need a doctor first.
        </p>
        {(["A", "B"] as const).map((part) => (
          <div key={part} className="cg-card">
            <p className="cg-k">{part === "A" ? "About your symptoms" : "About your health more widely"}</p>
            {CALM_GUT_SCREEN.map((q, i) =>
              q.part !== part ? null : (
                <div className="cg-seg-row" key={q.id}>
                  <span className="cg-p" style={{ flex: "1 1 200px" }}>
                    {q.q}
                  </span>
                  <span className="cg-seg">
                    <button
                      type="button"
                      className={answers[i] === true ? "on" : ""}
                      aria-pressed={answers[i] === true}
                      onClick={() => setAnswers((a) => ({ ...a, [i]: true }))}
                    >
                      Yes
                    </button>
                    <button
                      type="button"
                      className={answers[i] === false ? "on" : ""}
                      aria-pressed={answers[i] === false}
                      onClick={() => setAnswers((a) => ({ ...a, [i]: false }))}
                    >
                      No
                    </button>
                  </span>
                </div>
              ),
            )}
            {part === "B" && <p className="cg-m">{SCREEN_OUTCOME_TEXT.partBNote}</p>}
          </div>
        ))}
        <p className="cg-m">
          Your answers stay on this phone. They are never sent to us. We keep only that the check was done, and the date.
        </p>
        <button
          className="cg-btn wide"
          type="button"
          disabled={!result.complete}
          onClick={() => {
            setTicks({});
            if (result.crisis) {
              lockCrisis();
              return;
            }
            setStep(result.flagged.length ? "result" : "details");
          }}
        >
          Continue
        </button>
        <button type="button" className="cg-link-btn" onClick={() => setStep("about")}>
          Back
        </button>
      </div>
    );
  }

  if (step === "result") {
    return (
      <div className="cg-screen">
        <p className="cg-date">Before you start</p>
        <h1 className="cg-h1">A doctor first, then Calm Gut.</h1>
        {result.flagged.map((q) => (
          <div className="cg-card" key={q.id}>
            <p className="cg-q">{q.q}</p>
            <p className="cg-p">{q.card}</p>
          </div>
        ))}
        {result.partA && (
          <label className="cg-check">
            <input type="checkbox" checked={ticks.A === true} onChange={(e) => setTicks((t) => ({ ...t, A: e.target.checked }))} />
            <span>{SCREEN_OUTCOME_TEXT.A.tick}</span>
          </label>
        )}
        {result.partB && (
          <label className="cg-check">
            <input type="checkbox" checked={ticks.B === true} onChange={(e) => setTicks((t) => ({ ...t, B: e.target.checked }))} />
            <span>{SCREEN_OUTCOME_TEXT.B.tick}</span>
          </label>
        )}
        <button className="cg-btn wide" type="button" disabled={!result.mayContinue} onClick={() => setStep("details")}>
          Continue
        </button>
        <button type="button" className="cg-link-btn" onClick={() => setStep("screen")}>
          Back to the questions
        </button>
        <p className="cg-m">Nothing has been charged.</p>
      </div>
    );
  }

  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  return (
    <div className="cg-screen">
      <p className="cg-date">Last step</p>
      <h1 className="cg-h1">Your details</h1>
      <p className="cg-sub">You&apos;ll sign in with this email on any phone, so use one you check.</p>
      <form
        className="cg-card"
        onSubmit={(e) => {
          e.preventDefault();
          if (step !== "paying" && result.mayContinue && name.trim() && emailOk) void pay();
        }}
      >
        <label className="cg-field">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={120} />
        </label>
        <label className="cg-field">
          Email
          <input
            type="email"
            inputMode="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value.trim().toLowerCase())}
            maxLength={200}
          />
        </label>
        <label className="cg-field">
          Phone <span className="cg-m">(optional)</span>
          <input type="tel" inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={20} />
        </label>
        <button className="cg-btn wide" type="submit" disabled={step === "paying" || !name.trim() || !emailOk || !result.mayContinue}>
          {step === "paying" ? "Setting up your course…" : price ? `Pay ${price} with Google Play` : "Pay with Google Play"}
        </button>
      </form>
      {msg && <p className="cg-error">{msg}</p>}
      <p className="cg-m">Week 1 opens as soon as you&apos;ve paid.</p>
      <button type="button" className="cg-link-btn" disabled={step === "paying"} onClick={() => setStep("screen")}>
        Back
      </button>
    </div>
  );
}

export const PLAY_STUCK_TEXT = STUCK;
