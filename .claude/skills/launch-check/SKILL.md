---
name: launch-check
description: Launch quality check for one client before their app link is shared — runs the $0 launch-check runner, walks every LOOK item in the client's real app, and ends with GO or NO-GO. Activate on "/launch-check <client>", "launch check", "is <client> ready to share", "can I send <client> the app", "check <client>'s app before I share it", when a client moves to maintenance, when a programme reaches its end, and as the FINAL step of author-plan and author-assessment.
---

# Launch check — nothing reaches a client's phone until it passes

Sanjay (cl-911) went live on 5 Dec 2026 and needed three days of fixes after his link
was shared: no menu, an exercise written as prose, a fortnightly vitamin D ticked daily,
a 3-egg recipe on a 2-egg breakfast, a lab order stuck at "paid", results not shared, no
swap, no print. `plan-check` said "clean" throughout. This skill exists so the coach
never finds those things after the client does.

The checklist, item by item: `docs/claude/launch-checklist.md`. Read it when a line
below is unclear.

## When

- Every NEW client or plan launch, **before the app link is shared**.
- Every client moving from programme to **maintenance**.
- Every programme reaching its **end** (expiry / renewal).

**Never** on a lapsed, archived or prospect client: the runner refuses them (exit 3)
and you stop there, without comment. Do not sweep the roster unless she asked; a sweep
starts from `fm-database-web/scripts/in-care.py`.

## Rules

- **$0.** No Anthropic call. The runner is pure Python.
- **Read-only.** Do NOT change client data or plans. Report what fails; the coach decides.
  (Fixing app code that causes a FAIL is fine when she asks; that is a code change with a PR.)
- **Never open the client's app on Fly** (`https://theochretree-coach.fly.dev/app/<token>`):
  every render there is logged as a client open and fakes adoption and dormancy. Look at
  the app on the local coach server (`http://localhost:3002/app/<token>`), and at Fly only
  through `/app/<token>/print`, which logs nothing.

## Steps

### 1. Brief, then run

```bash
fm-database/.venv/bin/python fm-database-web/scripts/client-brief.py <client>
```

```bash
fm-database/.venv/bin/python fm-database-web/scripts/launch-check.py <client>
```

(From a worktree, run them with the main checkout's venv:
`/Users/shivani/code/healwithshivanih-ads/fm-database/.venv/bin/python`.) It takes about a
minute (the catalogue load). Add `--moment maintenance|expiry` only if the lifecycle
picked the wrong moment; `--json` if you want to post-process. If `app.loads` FAILs,
check `pm2 status fm-coach` (the local server on :3002) before anything else: half the
checks read the app.

### 2. Every FAIL is a NO-GO

List each FAIL in plain words with what fixes it. Group them: **client data** (the coach
decides: conditions, results sharing, start dates), **plan** (re-author or quick edit),
**menu** (regenerate or swap a dish), **app code** (a bug for every client: offer a PR).
Do not soften a FAIL into a LOOK.

### 3. Walk every LOOK

For each LOOK line, look, then say PASS or FAIL in your report with one line of why.
Most need the real app, on the local server:

```bash
curl -s http://localhost:3002/app/<app_token> -o /tmp/app.html
```

or open it in the built-in browser at phone width (375 px). Then check, as the client:

- **Today**: bands in the order of THEIR day (work starts at 3 am? breakfast by 7?);
  every practice in a sensible band; nothing one-off or "before your next blood test"
  as a tick; supplements at the right times, weekly/fortnightly ones not daily.
- **Practices tab**: the Movement session is there and opens the exercise player; the
  breathing practice and its resource card teach the same breath.
- **Menu**: today and the next 7 days have dishes and recipes; open three recipes and
  check each matches its dish (counts, ingredients); "Swap this meal" on each meal;
  nothing salty for a high-BP client, nothing they avoid, no herb as a snack.
- **Print**: `http://localhost:3002/app/<token>/print`, `?week=1`, `?show=menu`,
  `?show=recipes`, `?show=grocery`: menu, recipes and shopping list print, and
  "← Back to your app" is there.
- **Fly** (no open logged): `curl -s -o /dev/null -w '%{http_code}' https://theochretree-coach.fly.dev/app/<token>/print?show=menu` → 200.
- **Results and labs**: if labs are in and `results_shared_on` is not set, ASK the coach
  (her decision); if shared, the Results screen shows body age; the labs card does not
  say "we're arranging your home collection" once results are in.
- **Words**: no coach name, no "titrate", no evidence caveat, `status_history` notes still
  true and in client voice.
- **Rituals**: each morning ritual is there for something this client has; none
  contraindicated; a morning drink if the coach expects one.
- **Supplements**: the product at each link sells the prescribed strength and form;
  VitaOne first.
- **Dates and tier**: start dates are what the client agreed; plan weeks match the tier paid.

### 3b. Agent run: rate everything, then test the plan on riskier profiles

The coach asked for this on every launch, maintenance move and programme end (7 Dec 2026).
The full rules are in `docs/claude/launch-checklist.md`, under "Agent run".

- **Real client: 3 agents in parallel.**
  - Areas: food; body (supplements, practices, movement, rituals); words and labs.
  - Each reads the decoded app. Get it with `lc.parse_app_html` on the local `/app/<token>`
    page, GET only.
  - Each walks its LOOKs and rates each finding critical / high / medium / low, with where the
    fix belongs (app code / checklist / catalogue / plan).
  - Critical or high = NO-GO.
- **Synthetic profiles, $0.**
  - Run `launch-sandbox.py build <client> --out <new dir>`.
  - Start a sandbox server on :3013 with `FMDB_PLANS_DIR=<dir>` and without `.env.local`.
  - Run `launch-sandbox.py check --out <dir>`.
  - Any profile the plan does not fit must FAIL. One that passes is a checklist gap: say so
    and add the check.
- **One agent per synthetic profile:** only when `launch_check.py` or `client-app.ts` changed
  since the last run, or when the coach asks.
- Stop the sandbox server and delete the sandbox folder when done.

Fix code and checklist errors yourself (PR, green CI, deploy). Report plan and client-data
findings to the coach; never change them.

### 4. GO / NO-GO

End with exactly one of:

- **GO** — no FAIL, every LOOK looked at and fine. "The link can be shared."
- **NO-GO** — the FAILs (and any LOOK that turned out wrong, and every critical or high
  agent finding), numbered, each with its rating, its fix and whose call it is.

Leave the result (the runner's output and your LOOK verdicts) where the coach can find
it if she asked for a write-up; otherwise the chat reply is the record.

## Maintenance and expiry

The runner switches its checks by moment. For **maintenance**: ≤ 3 supplements, a back
on track plan, `maintenance_paid_through`, a 6-month term, monthly check-in, no menu
expected, exercise exempt. For **expiry**: a renewal decision, the renewal letter queued
2 days before the end with an `offer_kind`, and no paid spend after the lapse date.
