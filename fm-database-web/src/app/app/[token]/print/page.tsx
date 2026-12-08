/**
 * /app/<token>/print — the client's next seven days on paper: the menu, every
 * recipe on it, and the shopping list. `?show=menu|recipes|grocery` (comma-
 * separated) narrows it; no `show` prints all three. `?week=N` prints that whole
 * menu week instead of the next seven days.
 *
 * Plain English, for the client themself; the bilingual cook's copy stays at
 * /kitchen-sheet. Pure render from loadClientAppData() + buildPrintPack(), no
 * app chrome, the same isolated print surface as /keepsake and /kitchen-sheet.
 */
import { cookies } from "next/headers";
import { loadClientAppData } from "@/lib/fmdb/client-app";
import { buildPrintPack, parseSections, parseWeek, type PrintSection } from "@/lib/fmdb/print-pack";
import { shows } from "@/lib/fmdb/app-surfaces";
import { KitchenSheetPrintButton } from "../kitchen-sheet/kitchen-sheet-controls";
import { PrintFrameRelease } from "../print-frame";

export const dynamic = "force-dynamic";

const FOREST = "#2d5a3d";
const INK = "#2c2a24";
const MUTED = "#6f6a5d";
const LINE = "#e6e1d6";

const TITLES: Record<PrintSection, string> = {
  menu: "Your menu",
  recipes: "Your recipes",
  grocery: "Your shopping list",
};

const CHOICES: { label: string; show?: PrintSection }[] = [
  { label: "Everything" },
  { label: "Menu", show: "menu" },
  { label: "Recipes", show: "recipes" },
  { label: "Shopping list", show: "grocery" },
];

function dayName(d: { dow: string; dateLabel?: string }) {
  return d.dateLabel ? `${d.dow} ${d.dateLabel}` : d.dow;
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

  if (!data) {
    return (
      <main style={{ fontFamily: "Georgia, serif", maxWidth: 640, margin: "60px auto", padding: 24, color: INK, textAlign: "center" }}>
        <p>There is no menu to print yet. It will be here as soon as your coach has set it up.</p>
      </main>
    );
  }
  // The stage decides whether there is a week to print (app-surfaces.ts):
  // maintenance has no menu and no shopping list (coach, 8 Dec 2026).
  if (!shows(data.mode, "printWeek") || data.weekMenus.length === 0) {
    return (
      <main style={{ fontFamily: "Georgia, serif", maxWidth: 640, margin: "60px auto", padding: 24, color: INK, textAlign: "center" }}>
        <p>
          {shows(data.mode, "printWeek")
            ? "There is no menu to print yet. It will be here as soon as your coach has set it up."
            : "Your plan has no weekly menu to print. Your plate guide and your recipes are in your app."}
        </p>
        <a href={`/app/${token}`} style={{ color: FOREST, fontSize: 15, textDecoration: "none" }}>
          ← Back to your app
        </a>
      </main>
    );
  }

  const week = parseWeek(weekRaw, data.weekMenus);
  const pack = buildPrintPack(data.weekMenus, data.grocery, week);
  const sections = parseSections(show);
  const href = (o: { show?: PrintSection | null; week?: number | null }) => {
    const q = new URLSearchParams();
    if (o.show) q.set("show", o.show);
    if (o.week != null) q.set("week", String(o.week));
    const qs = q.toString();
    return `/app/${token}/print${qs ? `?${qs}` : ""}`;
  };
  const oneShow = sections.length === 1 ? sections[0] : null;
  const weekChoices: { label: string; week: number | null }[] = [
    { label: "Next 7 days", week: null },
    ...data.weekMenus.map((w) => ({ label: `Week ${w.week}`, week: w.week })),
  ];
  const first = pack.days[0];
  const last = pack.days[pack.days.length - 1];
  const span = first && last ? `${dayName(first)} to ${dayName(last)}` : "";
  const heading =
    sections.length === 1 ? TITLES[sections[0]] : "Your week: menu, recipes and shopping list";

  return (
    <main
      style={{
        fontFamily: "Georgia, 'Times New Roman', serif",
        background: "#fff",
        color: INK,
        maxWidth: 820,
        margin: "0 auto",
        padding: "32px 26px 64px",
        lineHeight: 1.5,
      }}
    >
      <PrintFrameRelease />
      <style>{`
        @page { margin: 14mm; }
        @media print {
          .no-print { display: none !important; }
          .pr-day, .pr-recipe, .pr-group { break-inside: avoid; }
          .pr-break { break-before: page; }
          /* Paper is wider than a phone: two columns and tighter type halve
             the recipes (21 pages for a week, Dec 2026) and the list. */
          .pr-cols { column-count: 2; column-gap: 8mm; }
          .pr-recipes { font-size: 12px; line-height: 1.38; }
          .pr-recipes article { padding: 6px 0 !important; }
          .pr-recipes h3 { font-size: 14px !important; }
          .pr-recipes ul, .pr-recipes ol { font-size: 12px !important; margin-bottom: 4px !important; }
          .pr-recipes li { margin-bottom: 1px !important; }
          /* Columns drop outside list markers: keep the bullets and step numbers. */
          .pr-recipes ul, .pr-recipes ol { list-style-position: inside; padding-left: 0 !important; }
          .pr-recipes ul { list-style-type: disc; }
          .pr-recipes ol { list-style-type: decimal; margin-top: 3px !important; }
          .pr-cols .pr-group div { font-size: 12.5px !important; padding: 1px 0 !important; }
          .pr-shop-head { break-after: avoid; }
          body { background: #fff !important; }
        }
        .pr-check { display: inline-block; width: 12px; height: 12px; border: 1.5px solid ${MUTED}; border-radius: 2px; margin-right: 8px; vertical-align: -1px; }
      `}</style>

      <header style={{ borderBottom: `2px solid ${FOREST}`, paddingBottom: 12, marginBottom: 22 }}>
        <a className="no-print" href={`/app/${token}`} style={{ display: "inline-block", marginBottom: 14, color: FOREST, fontSize: 15, textDecoration: "none" }}>
          ← Back to your app
        </a>
        <h1 style={{ margin: 0, fontSize: 26, color: FOREST, fontWeight: 600 }}>{heading}</h1>
        <p style={{ margin: "6px 0 0", color: MUTED, fontSize: 14 }}>
          {data.client.firstName}
          {week != null ? ` · Week ${week}` : ""}
          {span ? ` · ${span}` : ""}
        </p>
        <div className="no-print" style={{ marginTop: 16, display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
          <KitchenSheetPrintButton label="Print or save as PDF" />
        </div>
        <nav className="no-print" aria-label="What to print" style={{ marginTop: 12, fontSize: 14, color: MUTED }}>
          Print:{" "}
          {CHOICES.map((c, i) => {
            const on = c.show ? sections.length === 1 && sections[0] === c.show : sections.length === 3;
            return (
              <span key={c.label}>
                {i > 0 ? " · " : ""}
                {on ? (
                  <b style={{ color: INK }}>{c.label}</b>
                ) : (
                  <a href={href({ show: c.show, week })} style={{ color: FOREST }}>
                    {c.label}
                  </a>
                )}
              </span>
            );
          })}
        </nav>
        {weekChoices.length > 2 && (
          <nav className="no-print" aria-label="Which days" style={{ marginTop: 8, fontSize: 14, color: MUTED }}>
            Days:{" "}
            {weekChoices.map((c, i) => (
              <span key={c.label}>
                {i > 0 ? " · " : ""}
                {c.week === week ? (
                  <b style={{ color: INK }}>{c.label}</b>
                ) : (
                  <a href={href({ show: oneShow, week: c.week })} style={{ color: FOREST }}>
                    {c.label}
                  </a>
                )}
              </span>
            ))}
          </nav>
        )}
      </header>

      {sections.includes("menu") && (
        <section>
          {sections.length > 1 && <h2 style={{ fontSize: 20, color: FOREST, margin: "0 0 12px" }}>Menu</h2>}
          {pack.days.map((d) => (
            <div key={`${d.week}-${d.dow}`} className="pr-day" style={{ borderBottom: `1px solid ${LINE}`, padding: "10px 0" }}>
              <div style={{ fontWeight: 600, fontSize: 16, marginBottom: 4 }}>{dayName(d)}</div>
              {d.slots.map((s) => (
                <div key={s.slot} style={{ display: "flex", gap: 12, fontSize: 14.5 }}>
                  <span style={{ minWidth: 130, color: MUTED }}>{s.slot}</span>
                  <span style={{ flex: 1 }}>{s.dish}</span>
                </div>
              ))}
            </div>
          ))}
        </section>
      )}

      {sections.includes("recipes") && (
        <section className={sections[0] !== "recipes" ? "pr-break" : undefined} style={{ marginTop: 28 }}>
          {sections.length > 1 && <h2 style={{ fontSize: 20, color: FOREST, margin: "0 0 12px" }}>Recipes</h2>}
          <div className="pr-cols pr-recipes">
          {pack.recipes.length === 0 && (
            <p style={{ color: MUTED }}>No recipes are needed for these days: every meal is simple to put together.</p>
          )}
          {pack.recipes.map((r) => (
            <article key={r.title} className="pr-recipe" style={{ borderBottom: `1px solid ${LINE}`, padding: "12px 0" }}>
              <h3 style={{ margin: "0 0 4px", fontSize: 17 }}>{r.title}</h3>
              {(r.mins || r.serves) && (
                <p style={{ margin: "0 0 6px", color: MUTED, fontSize: 13 }}>
                  {[r.mins, r.serves ? `serves ${r.serves}` : ""].filter(Boolean).join(" · ")}
                </p>
              )}
              {r.omits && r.omits.length > 0 && (
                <p style={{ margin: "0 0 6px", color: MUTED, fontSize: 13 }}>Made without {r.omits.join(", ")} for you.</p>
              )}
              {r.ingredients.length > 0 && (
                <ul style={{ margin: "4px 0 8px", paddingLeft: 20, fontSize: 14 }}>
                  {r.ingredients.map((x, i) => (
                    <li key={i}>{x}</li>
                  ))}
                </ul>
              )}
              {r.method.length > 0 && (
                <ol style={{ margin: 0, paddingLeft: 20, fontSize: 14 }}>
                  {r.method.map((x, i) => (
                    <li key={i} style={{ marginBottom: 3 }}>
                      {x}
                    </li>
                  ))}
                </ol>
              )}
            </article>
          ))}
          </div>
        </section>
      )}

      {sections.includes("grocery") && (
        <section className={sections[0] !== "grocery" ? "pr-break" : undefined} style={{ marginTop: 28 }}>
          {sections.length > 1 && <h2 style={{ fontSize: 20, color: FOREST, margin: "0 0 12px" }}>Shopping list</h2>}
          <p style={{ color: MUTED, fontSize: 13, margin: "0 0 12px" }}>Quantities are for one person: multiply for the family pot.</p>
          {pack.shops.length === 0 && (
            <p style={{ color: MUTED }}>Your shopping list for these days is not ready yet.</p>
          )}
          {pack.swaps.length > 0 && (
            <div className="pr-group" style={{ marginBottom: 18 }}>
              <h3 style={{ margin: "0 0 4px", fontSize: 15, color: FOREST }}>For the meals you swapped</h3>
              <p style={{ color: MUTED, fontSize: 13, margin: "0 0 8px" }}>
                The list below was made for your plan&rsquo;s meals. Add these for your swaps, and check before buying anything only the meals you swapped away needed.
              </p>
              {pack.swaps.map((m) => (
                <div key={`${m.week}-${m.dow}-${m.slot}`} style={{ marginBottom: 10 }}>
                  <div style={{ fontSize: 14, fontWeight: 600 }}>
                    {m.dow} {m.slot}: {m.dish}
                  </div>
                  <div style={{ fontSize: 12.5, color: MUTED }}>instead of {m.planDish}</div>
                  {m.items.length > 0 ? (
                    m.items.map((x, i) => (
                      <div key={i} style={{ fontSize: 14, padding: "2px 0" }}>
                        <span className="pr-check" />
                        {x}
                      </div>
                    ))
                  ) : (
                    <div style={{ fontSize: 13, color: MUTED }}>No written recipe: see the meal for what goes in it.</div>
                  )}
                </div>
              ))}
            </div>
          )}
          {pack.shops.map((shop, si) => (
            <div key={shop.week} className={si > 0 ? "pr-break" : undefined} style={si > 0 ? { marginTop: 28 } : undefined}>
              {pack.shops.length > 1 && (
                <h3 className="pr-shop-head" style={{ margin: "0 0 2px", fontSize: 17, color: INK }}>
                  Week {shop.week} shop{shop.span ? ` · ${shop.span}` : ""}
                </h3>
              )}
              {pack.shops.length > 1 && (
                <p style={{ color: MUTED, fontSize: 13, margin: "0 0 12px" }}>
                  {si === 0 ? "A whole week's food. Your days run on into the next menu week, which has its own list below." : "The next menu week's food, for when that week starts."}
                </p>
              )}
              <div className="pr-cols">
                {shop.grocery.map((g) => (
                  <div key={g.category} className="pr-group" style={{ marginBottom: 14 }}>
                    <h3 style={{ margin: "0 0 6px", fontSize: 15, color: FOREST }}>{g.category}</h3>
                    {g.items.map((it) => (
                      <div key={it.item} style={{ fontSize: 14, padding: "2px 0" }}>
                        <span className="pr-check" />
                        {it.item}
                        {it.qty ? <span style={{ color: MUTED }}> · {it.qty}</span> : null}
                      </div>
                    ))}
                  </div>
                ))}
                {shop.staples.length > 0 && (
                  <div className="pr-group" style={{ marginBottom: 14 }}>
                    <h3 style={{ margin: "0 0 6px", fontSize: 15, color: FOREST }}>Check you have</h3>
                    {shop.staples.map((it) => (
                      <div key={it.item} style={{ fontSize: 14, padding: "2px 0" }}>
                        <span className="pr-check" />
                        {it.item}
                        {it.qty ? <span style={{ color: MUTED }}> · {it.qty}</span> : null}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
        </section>
      )}
    </main>
  );
}
