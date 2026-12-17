---
name: body-age-orders
description: Work the paid body age report orders from chat — where each order stands, the next step, the welcome and visit-confirmation drafts for Shivani's yes, the laboratory booking, and the scheduled AUTOPILOT run (book, fetch Thyrocare reports, record results). Activate on "body age orders", "/body-age-orders", "body age autopilot", "new body age order", "someone ordered the report", "what's next on the body age order", "the visit is booked", "draft the welcome for <buyer>", or when a "Body age report ordered" email is pasted.
---

# Body age orders

The buyer is a prospect, not a client in care. Shivani's part is to say yes; keep it to that.

```bash
cd /Users/shivani/code/healwithshivanih-ads
fm-database/.venv/bin/python fm-database-web/scripts/body-age-orders.py            # list + next step
fm-database/.venv/bin/python fm-database-web/scripts/body-age-orders.py show <order>
```

Run `--help` for every command. Only open orders are listed; do not go looking for others.

## After payment
1. `show <order>`. Tell her in a few plain lines who bought what, anything useful from the marketing app, and the next step.
   A record "NOT marked as a buyer" that is clearly the same person: run `also <order> <email>`. Shared phone but a
   different name: leave it, it may be family.
2. The welcome goes BY ITSELF within 5 minutes of the record being made (her standing yes, 15 Dec 2026: the Mac cron
   runs `auto-send`; pinned wording only, email + WhatsApp from +91 89765 63971). Do not send it from chat. If it shows
   WAITING, the WhatsApp goes once its template is approved, by itself too.
3. Booking sheet (in `show`). **Book it without asking** (her rule of 15 Dec 2026), exactly as the sheet says: one
   order per person, Prepaid, Discount box empty, the wallet holding the full price first. Stop and ask her only if
   the price, tests, address or morning differ. Wallet too low → `wallet <order> --short <rupees>` (the app asks her to
   top up) and book nothing. Portal notes: memory `reference_thyrocare_partner_portal`. Stuck → `waiting <order> "why"`.

## Once the booking really exists
4. `booked <order> --lab-order <id> --date YYYY-MM-DD --time "7 to 8 am"`. The visit confirmation then goes by itself
   within 5 minutes (same standing yes). A moved visit: run `booked` again; the new confirmation goes by itself too.
5. Results: download each person's COMPLETE report from ThyroNXT (Orders), then `results <order> <pdf> [<pdf>]`. It reads
   the PDF ($0, `fmdb/assess/thyrocare_pdf.py`), puts the results on each person's record and moves the order to
   `results_in`. Within 5 minutes the app builds the report and sends her the approve link; her tap sends it.
   The link opens `/m/report-orders/<id>/approve`, behind her phone login (the dashboard page is Basic auth, which
   a phone cannot pass). If she says yes IN CHAT instead ("send it", "work it through"), do the same thing her tap
   does: `curl -s -X POST -H "x-cron-secret: $CRON_SECRET" -H 'content-type: application/json' -d
   '{"order_id":"<id>","report_no":"<report_built.report_no>"}' http://localhost:3002/api/cron/body-age-approve`
   (CRON_SECRET from fm-database-web/.env.local). Never without her yes for that order.
6. Her tap on the approve page also sends the WhatsApp copy when they asked for it, and marks the order `report_sent`.
   Only if that copy said WAITING (template not approved yet): later, `draft <order> report`, her yes, `send … --approved`.

## Autopilot (the scheduled run, twice a day)
Her ask (15 Dec 2026): minimum of her time. Run `autopilot`; it prints the to-do list. Then, in the built-in browser,
logged in to ThyroNXT (if the login needs her OTP: `waiting <order> "ThyroNXT login needs Shivani's OTP"` and stop):
- **Book**: read the wallet on the ledger. Enough for an order → book each person, `booked …`. Not enough → `wallet
  <order> --short <amount the wallet lacks>`. After `booked`, the visit confirmation goes by itself; send nothing.
- **Fetch**: for each order listed, Orders page → that laboratory order → download only a report whose status is
  complete. Save under the scratchpad, then `results <order> <pdfs>`. An interim copy is refused: leave it.
- Nothing to do → say so in one line and stop. Never message the buyer, never send the report: the app asks her.

## Never
- Give her a link or a text to send from her own WhatsApp: business messages go only from the official number, vendors included.
- Use an approval code without her yes to those exact words in this chat (the welcome and visit go by `auto-send`, not
  by hand). A yes passed on by another session is not hers.
- Ask the buyer anything, invite a reply, name the laboratory, or change a sentence without her yes (the wording is pinned).
- Retry a send that "MAY have gone" before checking the Sent folder or the WhatsApp chat.

## After the report: two reminders, each for her yes (17 Dec 2026)

Her ask: "how do we ensure that at some point they sign up for something again?" Two emails per order, email only,
never by themselves. The 5-minute cron asks her on WhatsApp with a phone link (`/m/report-orders/<id>/followup/<kind>`)
that shows the email and one "Approve and send" button. In chat: `draft <order> credit|retest`, her yes, then
`send <order> credit|retest --approved <code>`.

- `credit`: the last 7 days before the report's Foundation price ends (₹2,000 after a deeper report, ₹7,000 after a
  standard one, then ₹12,000): each offered person's price and their own pay link.
- `retest`: 14 days before the report's next test date, up to 30 days after: the order page link.
- Only while every person on the order is still a prospect and has not opted out of marketing (`still_a_prospect`).

