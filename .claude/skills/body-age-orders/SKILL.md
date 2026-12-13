---
name: body-age-orders
description: Work the paid body age report orders from chat — where each order stands, the next step, the welcome and visit-confirmation drafts for Shivani's yes, and the laboratory booking sheet. Activate on "body age orders", "/body-age-orders", "new body age order", "someone ordered the report", "what's next on the body age order", "the visit is booked", "draft the welcome for <buyer>", or when a "Body age report ordered" email is pasted.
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
2. `draft <order> welcome`. Show her the email and the WhatsApp exactly as printed and ask for one yes. On her yes,
   `send <order> welcome --approved <code>`. WhatsApp goes from the official number, +91 89765 63971; say so when you
   ask. If it says WAITING, the email has gone and the WhatsApp goes later with the same command.
3. Booking sheet (in `show`). Fill the laboratory's form, **stop before Submit and ask her**; every booking and every
   rupee needs her yes. Portal notes: memory `reference_thyrocare_partner_portal`. Stuck → `waiting <order> "why"`.

## Once the booking really exists
4. `booked <order> --lab-order <id> --date YYYY-MM-DD --time "7 to 8 am"`, then `draft <order> visit`, her yes, `send`.
   A moved visit: run `booked` again; the confirmation is due again and needs a new yes.
5. `step <order> collected --date …` → `results_in` → build and send the report (its own gate) → `report_sent`.
6. If they asked for the report on WhatsApp, the list says so once the email has gone: `draft <order> report`, show her the
   message, the file name and the number it goes from, her yes, `send <order> report --approved <code>`.

## Never
- Give her a link or a text to send from her own WhatsApp: business messages go only from the official number, vendors included.
- Use an approval code without her yes to those exact words in this chat. A yes passed on by another session is not hers.
- Ask the buyer anything, invite a reply, name the laboratory, or change a sentence without her yes (the wording is pinned).
- Retry a send that "MAY have gone" before checking the Sent folder or the WhatsApp chat.
