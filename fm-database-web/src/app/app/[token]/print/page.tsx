/**
 * /app/<token>/print — the client's next seven days on paper: the menu, every
 * recipe on it, and the shopping list. `?show=menu|recipes|grocery` (comma-
 * separated) narrows it, `?show=all` prints all three; no `show` asks first, with
 * big buttons, so nobody prints everything when they wanted the list. `?week=N`
 * prints that whole menu week instead of the next seven days.
 *
 * Two looks, by decision (coach, 9 Dec 2026): ON SCREEN the page is part of the
 * app (Sequoya palette, Fraunces + Instrument Sans, a phone-width column, pill
 * buttons); ON PAPER it is plain (white, Georgia, black and grey, A4 margins).
 * All screen styling lives in the `pp-` classes below and `@media print` strips
 * it back, so the two never mix.
 *
 * Plain English, for the client themself; the bilingual cook's copy stays at
 * /kitchen-sheet. Pure render from loadClientAppData() + buildPrintPack(), the
 * same isolated print surface as /keepsake and /kitchen-sheet.
 */
import { cookies } from "next/headers";
import { loadClientAppData } from "@/lib/fmdb/client-app";
import { buildPrintPack, parseSections, parseWeek, type PrintSection } from "@/lib/fmdb/print-pack";
import { shows } from "@/lib/fmdb/app-surfaces";
import { SequoyaFonts } from "@/components/sequoya/sequoya-brand";
import { KitchenSheetPrintButton } from "../kitchen-sheet/kitchen-sheet-controls";
import { PrintFrameRelease } from "../print-frame";

export const dynamic = "force-dynamic";

const TITLES: Record<PrintSection, string> = {
  menu: "Your menu",
  recipes: "Your recipes",
  grocery: "Your shopping list",
};

/** Shopping list first: it is what most people come here for. */
const CHOICES: { label: string; show: PrintSection | "all"; note: string; button: string }[] = [
  { label: "Shopping list", show: "grocery", note: "What to buy, ticked off as you shop", button: "Print the shopping list" },
  { label: "Recipes", show: "recipes", note: "How to cook each dish on your menu", button: "Print the recipes" },
  { label: "Menu", show: "menu", note: "What to eat at each meal, day by day", button: "Print the menu" },
  { label: "Everything", show: "all", note: "Menu, recipes and shopping list together: the longest", button: "Print everything" },
];

/* The app's own values (sq.css, look D): ash, card, charcoal, fireweed. */
const PAGE_CSS = `
  @page { margin: 14mm; }
  @media screen { :root, :root body { background: #f5f0eb !important; } }

  .pp-root {
    min-height: 100vh; background: #f5f0eb; color: #2a292d;
    font-family: 'Instrument Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    font-size: 16px; line-height: 1.5; -webkit-font-smoothing: antialiased;
  }
  .pp-root *, .pp-root *::before, .pp-root *::after { box-sizing: border-box; }
  .pp-col {
    max-width: 480px; margin: 0 auto;
    padding: max(10px, env(safe-area-inset-top, 0px)) max(18px, env(safe-area-inset-right, 0px)) 64px max(18px, env(safe-area-inset-left, 0px));
  }
  .pp-serif { font-family: 'Fraunces', Georgia, 'Times New Roman', serif; font-weight: 500; }
  .pp-muted { color: #5f5953; }
  .pp-back {
    display: inline-flex; align-items: center; gap: 6px; min-height: 44px;
    color: #5f5953; font-weight: 600; font-size: 15px; text-decoration: none;
  }
  .pp-head { margin-bottom: 18px; }
  .pp-h1 { font-size: 28px; line-height: 1.15; margin: 4px 0 0; color: #2a292d; }
  .pp-sub { margin: 4px 0 0; font-size: 15px; }
  .pp-label {
    margin: 18px 0 8px; font-size: 12.5px; font-weight: 600; letter-spacing: 0.06em;
    text-transform: uppercase; color: #5f5953;
  }
  .pp-pills { display: flex; flex-wrap: wrap; gap: 8px; }
  .pp-pill {
    display: inline-flex; align-items: center; min-height: 40px; padding: 8px 15px;
    border-radius: 999px; box-shadow: inset 0 0 0 1.4px rgba(42, 41, 45, 0.22);
    color: #2a292d; font-weight: 600; font-size: 15px; text-decoration: none;
    -webkit-tap-highlight-color: transparent;
  }
  .pp-pill[aria-current="true"] { background: #b53d67; color: #fff; box-shadow: none; }
  .pp-btn {
    display: flex; align-items: center; justify-content: center; width: 100%; min-height: 52px;
    margin-top: 20px; padding: 12px 20px; border: none; border-radius: 999px;
    background: #b53d67; color: #fff; font: 600 16px 'Instrument Sans', -apple-system, sans-serif;
    cursor: pointer; transition: transform 0.12s;
  }
  .pp-btn:active { transform: scale(0.98); }
  .pp-root :focus-visible { outline: 2px solid #c94a77; outline-offset: 2px; }

  .pp-choices { display: grid; gap: 10px; }
  .pp-choice {
    display: flex; align-items: center; gap: 12px; min-height: 76px; padding: 16px 18px;
    border-radius: 20px; background: #fffdfa; color: #2a292d; text-decoration: none;
    box-shadow: 0 1px 2px rgba(42, 41, 45, 0.05), 0 10px 26px rgba(42, 41, 45, 0.07);
    -webkit-tap-highlight-color: transparent; transition: transform 0.12s;
  }
  .pp-choice:active { transform: scale(0.98); }
  .pp-choice-main { background: #f6dce6; }
  .pp-choice-txt { flex: 1; min-width: 0; }
  .pp-choice-t { display: block; font-size: 20px; line-height: 1.2; }
  .pp-choice-n { display: block; margin-top: 3px; font-size: 14.5px; color: #5f5953; }
  .pp-chev { width: 18px; height: 18px; flex: none; fill: none; stroke: #a93860; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }

  .pp-sec { margin-top: 26px; }
  .pp-sec:first-of-type { margin-top: 0; }
  .pp-h2 { font-size: 22px; margin: 0 0 12px; color: #2a292d; }
  .pp-card {
    background: #fffdfa; border-radius: 18px; padding: 14px 16px; margin-bottom: 10px;
    box-shadow: 0 1px 2px rgba(42, 41, 45, 0.05), 0 10px 26px rgba(42, 41, 45, 0.07);
  }
  .pp-h3 { margin: 0 0 6px; font-size: 18px; color: #2a292d; }
  .pp-day-name { font-weight: 600; font-size: 16px; margin-bottom: 6px; }
  .pp-slot { display: grid; grid-template-columns: 104px 1fr; gap: 10px; font-size: 15px; padding: 2px 0; }
  .pp-slot-name { color: #5f5953; }
  .pp-meta { margin: 0 0 8px; font-size: 13.5px; color: #5f5953; }
  .pp-list { margin: 4px 0 8px; padding-left: 20px; font-size: 15px; }
  .pp-list li { margin-bottom: 3px; }
  .pp-item { font-size: 15px; padding: 4px 0; }
  .pp-check {
    display: inline-block; width: 14px; height: 14px; border: 1.5px solid #5f5953; border-radius: 4px;
    margin-right: 10px; vertical-align: -2px;
  }
  .pp-note { margin: 0 0 12px; font-size: 14px; color: #5f5953; }

  /* ── Paper: plain and print-sized. Everything above is stripped back. ── */
  @media print {
    .no-print { display: none !important; }
    .pp-root {
      min-height: 0; background: #fff; color: #222;
      font-family: Georgia, 'Times New Roman', serif; font-size: 14px; line-height: 1.45;
    }
    .pp-col { max-width: none; padding: 0; }
    .pp-serif, .pp-h1, .pp-h2, .pp-h3 { font-family: Georgia, 'Times New Roman', serif; color: #222; }
    .pp-muted, .pp-slot-name, .pp-meta, .pp-note, .pp-sub { color: #555 !important; }
    .pp-head { border-bottom: 1.5px solid #222; padding-bottom: 8px; margin-bottom: 16px; }
    .pp-h1 { font-size: 22px; font-weight: 600; margin: 0; }
    .pp-sub { font-size: 13px; }
    .pp-h2 { font-size: 18px; font-weight: 600; margin: 0 0 8px; }
    .pp-h3 { font-size: 15px; font-weight: 600; margin: 0 0 4px; }
    .pp-card { background: none; box-shadow: none; border-radius: 0; margin: 0; padding: 8px 0; border-bottom: 1px solid #ccc; }
    .pp-sec { margin-top: 20px; }
    .pp-day-name { font-size: 14.5px; margin-bottom: 2px; }
    .pp-slot { grid-template-columns: 120px 1fr; font-size: 13.5px; padding: 0; }
    .pp-item { font-size: 13.5px; padding: 1px 0; }
    .pp-list { font-size: 13.5px; }
    .pp-check { width: 11px; height: 11px; border: 1.2px solid #555; border-radius: 2px; margin-right: 7px; vertical-align: -1px; }

    .pr-day, .pr-recipe, .pr-group { break-inside: avoid; }
    .pr-break { break-before: page; }
    /* Paper is wider than a phone: two columns and tighter type halve
       the recipes (21 pages for a week, Dec 2026) and the list. */
    .pr-cols { column-count: 2; column-gap: 8mm; }
    .pr-group.pp-card { border-bottom: none; padding: 0 0 10px; }
    .pr-recipes { font-size: 12px; line-height: 1.38; }
    .pr-recipes .pp-card { padding: 6px 0; }
    .pr-recipes .pp-h3 { font-size: 14px; }
    .pr-recipes .pp-meta { font-size: 11.5px; margin-bottom: 3px; }
    .pr-recipes ul, .pr-recipes ol { font-size: 12px; margin: 0 0 4px; }
    .pr-recipes li { margin-bottom: 1px; }
    /* Columns drop outside list markers: keep the bullets and step numbers. */
    .pr-recipes ul, .pr-recipes ol { list-style-position: inside; padding-left: 0; }
    .pr-recipes ul { list-style-type: disc; }
    .pr-recipes ol { list-style-type: decimal; margin-top: 3px; }
    .pr-cols .pr-group .pp-item { font-size: 12.5px; padding: 1px 0; }
    .pr-shop-head { break-after: avoid; }
  }
`;

function dayName(d: { dow: string; dateLabel?: string }) {
  return d.dateLabel ? `${d.dow} ${d.dateLabel}` : d.dow;
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="pp-root">
      <SequoyaFonts />
      <PrintFrameRelease />
      <style>{PAGE_CSS}</style>
      <div className="pp-col">{children}</div>
    </main>
  );
}

function BackLink({ token }: { token: string }) {
  return (
    <a className="pp-back no-print" href={`/app/${token}`}>
      <span aria-hidden="true">←</span> Back to your app
    </a>
  );
}

export default async function PrintPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ show?: string; week?: string }>;
}) {
  const { token } = await params;
  const { show, week: weekRaw } = await searchParams;
  const deviceTz = (await cookies()).get("ochre_tz")?.value ?? null;
  // A whole week needs recipes on every day, not just the next seven.
  const data = await loadClientAppData(token, { deviceTz, allRecipes: !!weekRaw }).catch((err) => {
    console.error("[print] app data failed:", err);
    return null;
  });

  // The stage decides whether there is a week to print (app-surfaces.ts):
  // maintenance has no menu and no shopping list (coach, 8 Dec 2026).
  if (!data || !shows(data.mode, "printWeek") || data.weekMenus.length === 0) {
    return (
      <Shell>
        <BackLink token={token} />
        <p className="pp-card" style={{ marginTop: 16 }}>
          {!data || shows(data.mode, "printWeek")
            ? "There is no menu to print yet. It will be here as soon as your coach has set it up."
            : "Your plan has no weekly menu to print. Your plate guide and your recipes are in your app."}
        </p>
      </Shell>
    );
  }

  const week = parseWeek(weekRaw, data.weekMenus);
  const pack = buildPrintPack(data.weekMenus, data.grocery, week, data.menuDays, data.menuCalendar);
  const sections = parseSections(show);
  // No `show` yet: ask what to print before showing any of it, so nobody
  // prints all ~15 pages when they wanted the 2-page shopping list (8 Dec 2026).
  const chosen = !!show;
  const href = (o: { show?: PrintSection | "all" | null; week?: number | null }) => {
    const q = new URLSearchParams();
    if (o.show) q.set("show", o.show);
    if (o.week != null) q.set("week", String(o.week));
    const qs = q.toString();
    return `/app/${token}/print${qs ? `?${qs}` : ""}`;
  };
  const current = CHOICES.find((c) => (c.show === "all" ? sections.length === 3 : sections.length === 1 && sections[0] === c.show)) ?? CHOICES[3];
  const weekChoices: { label: string; week: number | null }[] = [
    { label: "Next 7 days", week: null },
    ...data.weekMenus.map((w) => ({ label: `Week ${w.week}`, week: w.week })),
  ];
  const first = pack.days[0];
  const last = pack.days[pack.days.length - 1];
  const span = first && last ? `${dayName(first)} to ${dayName(last)}` : "";
  const heading = !chosen
    ? "What would you like to print?"
    : sections.length === 1
      ? TITLES[sections[0]]
      : "Your week: menu, recipes and shopping list";

  const daysNav = weekChoices.length > 2 && (
    <div className="no-print">
      <div className="pp-label">Which days</div>
      <nav aria-label="Which days" className="pp-pills">
        {weekChoices.map((c) => (
          <a key={c.label} className="pp-pill" href={href({ show: chosen ? current.show : null, week: c.week })} aria-current={c.week === week ? "true" : undefined}>
            {c.label}
          </a>
        ))}
      </nav>
    </div>
  );

  return (
    <Shell>
      <header className="pp-head">
        <BackLink token={token} />
        <h1 className="pp-h1 pp-serif">{heading}</h1>
        <p className="pp-sub pp-muted">
          {data.client.firstName}
          {week != null ? ` · Week ${week}` : ""}
          {span ? ` · ${span}` : ""}
        </p>
        {chosen && (
          <div className="no-print">
            <div className="pp-label">What to print</div>
            <nav aria-label="What to print" className="pp-pills">
              {CHOICES.map((c) => (
                <a key={c.label} className="pp-pill" href={href({ show: c.show, week })} aria-current={c === current ? "true" : undefined}>
                  {c.label}
                </a>
              ))}
            </nav>
          </div>
        )}
        {daysNav}
        {chosen && <KitchenSheetPrintButton label={current.button} className="pp-btn" />}
      </header>

      {!chosen && (
        <nav aria-label="What to print" className="pp-choices">
          {CHOICES.map((c) => (
            <a key={c.label} href={href({ show: c.show, week })} className={`pp-choice${c.show === "grocery" ? " pp-choice-main" : ""}`}>
              <span className="pp-choice-txt">
                <span className="pp-choice-t pp-serif">{c.label}</span>
                <span className="pp-choice-n">{c.note}</span>
              </span>
              <svg className="pp-chev" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M9 6l6 6-6 6" />
              </svg>
            </a>
          ))}
        </nav>
      )}

      {chosen && sections.includes("menu") && (
        <section className="pp-sec">
          {sections.length > 1 && <h2 className="pp-h2 pp-serif">Menu</h2>}
          {pack.days.map((d) => (
            <div key={`${d.week}-${d.dow}`} className="pr-day pp-card">
              <div className="pp-day-name">{dayName(d)}</div>
              {d.slots.map((s) => (
                <div key={s.slot} className="pp-slot">
                  <span className="pp-slot-name">{s.slot}</span>
                  <span>{s.dish}</span>
                </div>
              ))}
            </div>
          ))}
        </section>
      )}

      {chosen && sections.includes("recipes") && (
        <section className={`pp-sec${sections[0] !== "recipes" ? " pr-break" : ""}`}>
          {sections.length > 1 && <h2 className="pp-h2 pp-serif">Recipes</h2>}
          <div className="pr-cols pr-recipes">
            {pack.recipes.length === 0 && (
              <p className="pp-note">No recipes are needed for these days: every meal is simple to put together.</p>
            )}
            {pack.recipes.map((r) => (
              <article key={r.title} className="pr-recipe pp-card">
                <h3 className="pp-h3 pp-serif">{r.title}</h3>
                {(r.mins || r.serves) && (
                  <p className="pp-meta">{[r.mins, r.serves ? `serves ${r.serves}` : ""].filter(Boolean).join(" · ")}</p>
                )}
                {r.omits && r.omits.length > 0 && <p className="pp-meta">Made without {r.omits.join(", ")} for you.</p>}
                {r.ingredients.length > 0 && (
                  <ul className="pp-list">
                    {r.ingredients.map((x, i) => (
                      <li key={i}>{x}</li>
                    ))}
                  </ul>
                )}
                {r.method.length > 0 && (
                  <ol className="pp-list" style={{ marginBottom: 0 }}>
                    {r.method.map((x, i) => (
                      <li key={i}>{x}</li>
                    ))}
                  </ol>
                )}
              </article>
            ))}
          </div>
        </section>
      )}

      {chosen && sections.includes("grocery") && (
        <section className={`pp-sec${sections[0] !== "grocery" ? " pr-break" : ""}`}>
          {sections.length > 1 && <h2 className="pp-h2 pp-serif">Shopping list</h2>}
          <p className="pp-note">Quantities are for one person: multiply for the family pot.</p>
          {pack.shops.length === 0 && <p className="pp-note">Your shopping list for these days is not ready yet.</p>}
          {pack.swaps.length > 0 && (
            <div className="pr-group pp-card">
              <h3 className="pp-h3 pp-serif">For the meals you swapped</h3>
              <p className="pp-note">
                The list below was made for your plan&rsquo;s meals. Add these for your swaps, and check before buying anything only the meals you swapped away needed.
              </p>
              {pack.swaps.map((m) => (
                <div key={`${m.week}-${m.dow}-${m.slot}`} style={{ marginBottom: 10 }}>
                  <div style={{ fontWeight: 600 }}>
                    {m.dow} {m.slot}: {m.dish}
                  </div>
                  <div className="pp-meta" style={{ margin: 0 }}>instead of {m.planDish}</div>
                  {m.items.length > 0 ? (
                    m.items.map((x, i) => (
                      <div key={i} className="pp-item">
                        <span className="pp-check" />
                        {x}
                      </div>
                    ))
                  ) : (
                    <div className="pp-meta">No written recipe: see the meal for what goes in it.</div>
                  )}
                </div>
              ))}
            </div>
          )}
          {pack.shops.map((shop, si) => (
            <div key={shop.week} className={si > 0 ? "pr-break" : undefined} style={si > 0 ? { marginTop: 26 } : undefined}>
              {pack.shops.length > 1 && (
                <h3 className="pr-shop-head pp-h2 pp-serif" style={{ marginBottom: 2 }}>
                  Week {shop.week} shop{shop.span ? ` · ${shop.span}` : ""}
                </h3>
              )}
              {pack.shops.length > 1 && (
                <p className="pp-note">
                  {si === 0 ? "A whole week's food. Your days run on into the next menu week, which has its own list below." : "The next menu week's food, for when that week starts."}
                </p>
              )}
              <div className="pr-cols">
                {shop.grocery.map((g) => (
                  <div key={g.category} className="pr-group pp-card">
                    <h3 className="pp-h3 pp-serif">{g.category}</h3>
                    {g.items.map((it) => (
                      <div key={it.item} className="pp-item">
                        <span className="pp-check" />
                        {it.item}
                        {it.qty ? <span className="pp-muted"> · {it.qty}</span> : null}
                      </div>
                    ))}
                  </div>
                ))}
                {shop.staples.length > 0 && (
                  <div className="pr-group pp-card">
                    <h3 className="pp-h3 pp-serif">Check you have</h3>
                    {shop.staples.map((it) => (
                      <div key={it.item} className="pp-item">
                        <span className="pp-check" />
                        {it.item}
                        {it.qty ? <span className="pp-muted"> · {it.qty}</span> : null}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
        </section>
      )}
    </Shell>
  );
}
