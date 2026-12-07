"use client";

/**
 * The first-day start card and "How this app works".
 *
 * Replaces the old first-run tour for the new front: nothing opens by itself.
 * The card sits on Home before the plan starts and on its first day; the same
 * one-minute explainer is always under Everything.
 *
 * Only what is built is described: Today, the ask box, Practices, the Coach
 * tab and Everything. A screen that is added later gets its line here then.
 */

import { SqCard, SqNavRow } from "./sq-ui";

export function SqStartCard({ onOpen }: { onOpen: () => void }) {
  return (
    <section className="sq-card sq-welcome">
      <h3>Your plan is ready</h3>
      <p>One small thing before your first day. It takes about a minute.</p>
      <div className="sq-list">
        <SqNavRow title="See how the app works" note="One minute" onOpen={onOpen} />
      </div>
    </section>
  );
}

const POINTS: [string, string][] = [
  ["Today shows one thing: what is next", "Tap Done when you have had it. The next thing takes its place."],
  ["Supplements have their own tap", "When one goes with a meal, it sits on that meal's card. Tap it when you have taken it."],
  ["Your whole day is one tap away", "Every meal and supplement with its own tick. Tap a tick again to clear it."],
  ["Ask about your plan", "Type a question in the box on Today. It answers from your own plan. Anything it can't answer goes to your coach."],
  ["Practices", "Tapping, breathing and the sleep wind-down, in your coach's voice. Pause any time; it keeps your place."],
  ["Coach", "Message your coach. Your coach reads every message and replies within 24 hours."],
  ["Everything", "Your menu, shopping list, supplements, weekly check-in, tests, your record and trips, all in one place."],
  ["The ring at the top", "It grows as the weeks of your programme pass."],
];

export function SqStartSheet() {
  return (
    <>
      <SqCard>
        <div className="sq-list">
          {POINTS.map(([title, note]) => (
            <div key={title} className="sq-li">
              <span className="sq-li-body">
                <b>{title}</b>
                <small>{note}</small>
              </span>
            </div>
          ))}
        </div>
      </SqCard>
      {/* Round 7 (21 Nov 2026): losing the link was the problem 7 of 8 testers
          named. The icon keeps the app one tap away; the coach resends it. */}
      <SqCard title="Keep the app on your phone">
        <ol className="sq-steps">
          <li>iPhone: open this app in Safari, tap Share, then Add to Home Screen.</li>
          <li>Android: tap ⋮ next to the web address, then Add to Home screen or Install app.</li>
          <li>Lost it, or got a new phone? Message your coach on WhatsApp and you will get your link again.</li>
        </ol>
      </SqCard>
      <SqCard title="Do I have to do all of it?">
        <p className="sq-sub">
          Start with the meals. Add the supplements as they arrive. The practices are there when you are ready for them.
        </p>
      </SqCard>
    </>
  );
}

/**
 * Before the start date, Today does not run a day: there is nothing to tick
 * yet, and the menu stays on Day 1 until the plan begins. What it offers is
 * getting ready: the days ahead (with their recipes and swaps), the shopping
 * list and the printed pack (coach, 7 Dec 2026).
 */
export function SqReadyCard({
  startLabel,
  inDays,
  onShop,
  onPrint,
  onHow,
}: {
  startLabel: string;
  inDays: number;
  onShop?: () => void;
  onPrint: () => void;
  onHow: () => void;
}) {
  const when = inDays === 1 ? "tomorrow" : inDays > 1 ? `in ${inDays} days` : "";
  return (
    <section className="sq-card sq-welcome">
      <h3>Your plan starts {startLabel ? startLabel.replace(/\s\d{4}$/, "") : "soon"}</h3>
      <p>
        {when ? `That is ${when}. ` : ""}Until then, get ready: look through your first days, swap any meal for
        another on your plan, and shop for what you need.
      </p>
      <div className="sq-list">
        {onShop && <SqNavRow title="Shopping list" note="What to buy for your first week" onOpen={onShop} />}
        <SqNavRow title="Print your menu" note="Menu, recipes and shopping list" onOpen={onPrint} />
        <SqNavRow title="See how the app works" note="One minute" onOpen={onHow} />
      </div>
    </section>
  );
}
