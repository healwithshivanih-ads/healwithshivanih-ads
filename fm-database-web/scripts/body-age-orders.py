#!/usr/bin/env python3
"""Body age report orders, worked from a chat: where each one stands, the next step, the drafts and the booking sheet.

    body-age-orders.py                                  # every open order and its next step
    body-age-orders.py show    <order>                  # who they are, marketing history, booking sheet, drafts
    body-age-orders.py draft   <order> welcome|visit|report   # the exact message and its approval code
    body-age-orders.py send    <order> welcome|visit|report --approved <code>
    body-age-orders.py auto-send          (cron: welcome + visit on her standing yes of 15 Dec 2026)
    body-age-orders.py waiting <order> "why the booking is stuck"
    body-age-orders.py booked  <order> --lab-order <id> --date YYYY-MM-DD --time "7 to 8 am"
    body-age-orders.py step    <order> collected --date YYYY-MM-DD | results_in | report_sent
    body-age-orders.py also    <order> other@address    # another address of the same buyer: no emails selling the report
    body-age-orders.py autopilot                        # what the scheduled run must do now: book, top up, fetch reports
    body-age-orders.py wallet  <order> --short <rupees> # the wallet cannot pay for this booking: Shivani is asked to top up
    body-age-orders.py followups                        # JSON: the after-report reminders due now (credit, retest)
    body-age-orders.py results <order> <pdf> [<pdf>]    # Thyrocare's complete report(s): results onto each person's record

What it will not do: book with the laboratory, spend, refund, or send a message Shivani has not said yes to. The
approval code is worked out from the words and the address, so changed words need a new yes. `visit` exists only
once a real booking is on the order. `report` is the WhatsApp copy of a report that has already been emailed, only for a
buyer who ticked the box for it: the same PDFs, as one file. $0: the messages are fixed wording, no model call.

WhatsApp goes ONLY from the official business number, through the WhatsApp server. Never print a link that opens a chat
for the coach: it opens her personal WhatsApp (her rule, 13 Dec 2026). Until WhatsApp approves the template the message
waits and the email carries it.

The wording is pinned by test_body_age_orders_chat.py (13 Dec 2026; a change needs her yes). It asks the buyer nothing and invites no reply (her rule, the same day): "the questions mean i have to get involved".
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import hmac
import importlib.util
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import yaml

HERE = Path(__file__).resolve().parent
FMDB_ROOT = HERE.parent.parent / "fm-database"
sys.path.insert(0, str(FMDB_ROOT))
sys.path.insert(0, str(HERE))

from atomic_write import write_text_atomic  # noqa: E402

IST = timezone(timedelta(hours=5, minutes=30))
from fmdb.report.decide import FOUNDATION_AFTER_INR as FOUNDATION_AFTER_INR_BY_KIND, FOUNDATION_LIST_INR as FOUNDATION_LIST  # noqa: E402
ORDER_ID = re.compile(r"^ba-\d{8}-[a-z0-9]{8}$")
SLOT = {"morning": "early morning, 7 to 9", "late_morning": "late morning, 9 to 11"}
# The steps after "booked", as in body-age-orders.ts NEXT (a test compares them).
STEP_FROM = {"collected": "booked", "results_in": "collected", "report_sent": "results_in"}
LAB_WINDOW_DAYS = 7  # the laboratory's form offers today + 7 days


class Refused(Exception):
    """Said to the chat in plain words; nothing was changed or sent."""


# ── the approved wording ─────────────────────────────────────────────────────

OFFICIAL_NUMBER = "+91 89765 63971"
VISIT = (
    "Hi {first}, your home visit is booked for {day}, {time}.\n\n"
    "Fast for 10 to 12 hours before. Plain water is fine. Keep taking everything your doctor has prescribed, and leave "
    "your own supplements until after the sample. If you take insulin or diabetes tablets, follow your doctor's advice "
    "for fasting tests. Have your breakfast as soon as the sample is taken.\n\n"
    "Your report comes by email within 5 days of the sample.\n\n"
    "The Ochre Tree"
)
EMAIL = {
    "welcome": (
        "Your body age report: what happens next",
        "Hi {first},\n\n"
        "Thank you for ordering your body age report{for_two}.\n\n"
        "What happens next\n"
        "- The laboratory will confirm the day and time of your home visit with you directly.\n"
        "- Someone comes to your home in the morning to take a blood and urine sample.\n"
        "- Your report comes by email within 5 days of the sample.\n\n"
        "Before the sample\n"
        "- Fast for 10 to 12 hours. Plain water is fine.\n"
        "- Please pause any vitamins and supplements you take on your own for 3 days before the sample, as some can "
        "affect the results. If your visit is sooner, stop today. You can start them again straight after the sample.\n"
        "- Keep taking everything your doctor has prescribed.\n"
        "- If you take insulin or diabetes tablets, follow your doctor's advice for fasting tests.\n"
        "- No hard workouts for 3 days, and no alcohol for 2 days.\n"
        "- Have your breakfast as soon as the sample is taken.\n\n"
        "The Ochre Tree",
    ),
    "visit": ("Your home visit is booked", VISIT),
}
# The WhatsApp words ARE the templates WhatsApp approves ({{n}} = the blanks), so what she reads is what goes.
WHATSAPP = {
    "welcome": (
        "body_age_welcome_v1",
        "Hi {{1}}, thank you for ordering your {{2}}.\n\n"
        "The laboratory will confirm the day and time of your home visit with you directly.\n\n"
        "Please pause any vitamins and supplements you take on your own for 3 days before the sample. If your visit is "
        "sooner, stop today. Keep taking everything your doctor has prescribed.\n\n"
        "Fast for 10 to 12 hours before the sample. Plain water is fine. If you take insulin or diabetes tablets, follow "
        "your doctor's advice for fasting tests. Have your breakfast as soon as the sample is taken.\n\n"
        "Your report comes by email within 5 days of the sample.\n\n"
        "The Ochre Tree",
    ),
    "visit": ("body_age_visit_v1", VISIT.replace("{first}", "{{1}}").replace("{day}", "{{2}}").replace("{time}", "{{3}}")),
}

# The WhatsApp copy of the report: the PDF is the template's document header.
REPORT = (
    "body_age_report_v1",
    "Hi {{1}}, your {{2}} is attached. We have also emailed it to you.\n\nThe Ochre Tree",
)


def first_name(order: dict) -> str:
    return order["people"][0]["full_name"].split()[0]


def day_words(ymd: str) -> str:
    d = date.fromisoformat(ymd)
    return f"{d:%A} {d.day} {d:%B}"


def render(order: dict, kind: str) -> dict:
    """The exact messages for this order, who they go to, and the code that stands for a yes to exactly these."""
    two = len(order["people"]) == 2
    blanks = {"first": first_name(order), "for_two": " for two" if two else "", "day": "", "time": ""}
    params = [blanks["first"], f"body age report{blanks['for_two']}"]
    if kind == "visit":
        blanks |= {"day": day_words(order["booked_for"]), "time": order["visit_time"]}
        params = [blanks["first"], blanks["day"], blanks["time"]]
    subject, body = EMAIL[kind]
    template, wa = WHATSAPP[kind]
    for i, p in enumerate(params, 1):
        wa = wa.replace("{{%d}}" % i, p)
    buyer = order["people"][0]
    digits = re.sub(r"\D", "", buyer["phone"])
    out = {
        "email_to": buyer["email"],
        "subject": subject,
        "body": body.format(**blanks),
        "phone": f"91{digits}" if len(digits) == 10 else digits,
        "whatsapp": wa,
        "template": template,
        "params": params,
    }
    said = "\x1f".join([order["order_id"], kind, out["email_to"], subject, out["body"], out["phone"], wa])
    out["code"] = hashlib.sha256(said.encode()).hexdigest()[:8]
    return out


# ── the report on WhatsApp ───────────────────────────────────────────────────

def emailed_report(order: dict) -> dict | None:
    """The report that was really emailed for this order, from the app's own send log. None = not emailed yet."""
    ids, two = order.get("client_ids") or [], len(order["people"]) == 2
    if len(ids) != len(order["people"]):
        return None
    found = []
    for f in plans_root().glob(f"*/{ids[0]}/files/body-age/*/report.json"):
        try:
            r, log = json.loads(f.read_text()), json.loads((f.parent / "sent.json").read_text())
        except (OSError, ValueError):
            continue
        if r.get("kind") != order["report_kind"] or bool(r.get("two")) != two or (two and r.get("client_ids") != ids):
            continue
        went = [e["sent_at"] for e in log if not e.get("test") and e["sent_at"] > (order.get("paid_at") or order["created_at"])]
        if went:
            found.append({"dir": f.parent, "sent_at": went[-1], "pdfs": r["attachments"] if two else [r["attachment"]]})
    return max(found, key=lambda r: r["sent_at"]) if found else None


def report_owed(order: dict) -> bool:
    return bool(order.get("report_on_whatsapp")) and not order.get("test") and not sent(order, "report", "whatsapp")


def render_report(order: dict) -> dict:
    """The exact message and file. The code covers the file too: a report built again needs a new yes."""
    if order.get("test"):
        raise Refused("This is a test order: nothing is sent for it.")
    if not order.get("report_on_whatsapp"):
        raise Refused("This buyer did not ask for the report on WhatsApp, so it never goes there.")
    rep = emailed_report(order)
    if not rep:
        raise Refused("The report has not been emailed yet. The email goes first.")
    paths = [rep["dir"] / Path(n).name for n in rep["pdfs"]]
    emailed = datetime.fromisoformat(rep["sent_at"].replace("Z", "+00:00")).timestamp()
    if any(not p.exists() for p in paths):
        raise Refused("A file of the report is missing on this Mac.")
    if any(p.stat().st_mtime > emailed for p in paths):
        raise Refused("The report was built again after it was emailed, so the two copies would differ. Email the new one first.")
    two = len(paths) > 1
    params = [first_name(order), f"body age report{' for two' if two else ''}"]
    template, wa = REPORT
    for i, x in enumerate(params, 1):
        wa = wa.replace("{{%d}}" % i, x)
    digits = re.sub(r"\D", "", order["people"][0]["phone"])
    phone = f"91{digits}" if len(digits) == 10 else digits
    files = [p.read_bytes() for p in paths]
    said = "\x1f".join([order["order_id"], "report", phone, wa, *(hashlib.sha256(b).hexdigest() for b in files)])
    return {"phone": phone, "whatsapp": wa, "template": template, "params": params, "paths": paths, "files": files,
            "filename": "Body age report for two.pdf" if two else paths[0].name,
            "code": hashlib.sha256(said.encode()).hexdigest()[:8]}


def one_pdf(files: list[bytes]) -> bytes:
    """The emailed PDFs as one file, page for page."""
    if len(files) == 1:
        return files[0]
    from pypdf import PdfReader, PdfWriter
    out, buf = PdfWriter(), io.BytesIO()
    for b in files:
        out.append(PdfReader(io.BytesIO(b)))
    out.write(buf)
    return buf.getvalue()


def render_report_draft(order: dict) -> str:
    m = render_report(order)
    gone = sent(order, "report", "whatsapp", m["code"])
    return "\n".join([
        f"**WhatsApp** to +{m['phone']}, from the official number {OFFICIAL_NUMBER}{' (ALREADY SENT)' if gone else ''}",
        f"Attached: {m['filename']} ({len(one_pdf(m['files'])) / 1e6:.1f} MB), made of what was emailed: {', '.join(p.name for p in m['paths'])}",
        "", m["whatsapp"], "",
        f"Approval code: {m['code']} (use it only after Shivani says yes to this message and this report)",
    ])


def do_send_report(order: dict, code: str) -> str:
    m = render_report(order)
    if code != m["code"]:
        raise Refused("That approval is not for this message and this report. Show Shivani the current draft and ask again.")
    if sent(order, "report", "whatsapp", code):
        raise Refused("This has already gone. Nothing was sent again.")
    if not template_approved(m["template"]):
        return f"WhatsApp is WAITING: its template is not approved yet, so nothing went from {OFFICIAL_NUMBER}. They have the email."
    return send_whatsapp(order, "report", m, documentBase64=base64.b64encode(one_pdf(m["files"])).decode(), documentFilename=m["filename"])


# ── orders on disk ───────────────────────────────────────────────────────────

class _Loader(yaml.SafeLoader):
    """Dates stay the strings the app wrote: dumped back as dates, js-yaml would hand the app Date objects."""


_Loader.yaml_implicit_resolvers = {
    k: [(tag, rx) for tag, rx in v if tag != "tag:yaml.org,2002:timestamp"]
    for k, v in yaml.SafeLoader.yaml_implicit_resolvers.items()
}


def plans_root() -> Path:
    env = os.environ.get("FMDB_PLANS_DIR")
    return Path(env).expanduser() if env else Path.home() / "fm-plans"


def today() -> date:
    return datetime.now(IST).date()


def load_orders(root: Path) -> list[dict]:
    out = []
    for f in sorted((root / "body-age-orders").glob("ba-*.yaml")):
        o = yaml.load(f.read_text(), Loader=_Loader)
        if isinstance(o, dict) and o.get("kind") == "body_age_report":
            out.append(o)
    return out


def load_order(order_id: str) -> dict:
    f = plans_root() / "body-age-orders" / f"{order_id}.yaml"
    if not ORDER_ID.match(order_id) or not f.exists():
        raise Refused(f"No order {order_id} on this Mac.")
    return yaml.load(f.read_text(), Loader=_Loader)


def patch_order(order_id: str, **fields) -> dict:
    """Read again, change, write: None removes a field. The app may have moved the order on since we read it."""
    o = load_order(order_id)
    for k, v in fields.items():
        if v is None:
            o.pop(k, None)
        else:
            o[k] = v
    f = plans_root() / "body-age-orders" / f"{order_id}.yaml"
    write_text_atomic(f, yaml.safe_dump(o, sort_keys=False, allow_unicode=True))
    return o


def _email_tool():
    spec = importlib.util.spec_from_file_location("send_client_email", HERE / "send-client-email.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def setting(name: str) -> str:
    return (os.environ.get(name) or _email_tool().load_env_file().get(name) or "").strip()


# ── where an order stands ────────────────────────────────────────────────────

def sent(order: dict, kind: str, channel: str, code: str | None = None) -> dict | None:
    """The latest record of this message on this channel. With `code`, only of exactly these words."""
    hits = [m for m in order.get("messages") or []
            if m["kind"] == kind and m["channel"] == channel and (code is None or m["approved"] == code)]
    return hits[-1] if hits else None


def unsent(order: dict, kind: str) -> list[str]:
    # A moved booking changes the words, so the confirmation is due again. The welcome goes once, whatever changes.
    code = render(order, kind)["code"] if kind == "visit" else None
    return [c for c in ("email", "whatsapp") if not sent(order, kind, c, code)]


def message_step(order: dict, kind: str, name: str) -> list[str]:
    left = unsent(order, kind)
    if left == ["whatsapp"]:
        return [f"{name}: the email has gone. WhatsApp is waiting for its template, then goes from {OFFICIAL_NUMBER}."]
    return [f"{name} ({' and '.join(left)}): goes by itself within 5 minutes (her standing yes)."] if left else []


# Her standing yes (15 Dec 2026, "Yes" to: may the welcome and visit messages go without your yes each time?).
# It covers only those two messages in the wording pinned by test_the_wording_is_what_shivani_approved; the report
# keeps its own tap. The Mac cron runs `auto-send` every 5 minutes.
STANDING_YES = ("welcome", "visit")


def auto_send(orders: list[dict], on: date) -> list[str]:
    said = []
    for o in orders:
        for kind in STANDING_YES:
            try:
                check_sendable(o, kind, on)
                if not o.get("client_ids"):
                    continue
                left = unsent(o, kind)
                if not left or (left == ["whatsapp"] and not template_approved(render(o, kind)["template"])):
                    continue
                out = do_send(o, kind, render(o, kind)["code"])
            except Refused:
                continue
            said.append(f"{o['order_id']} {kind}: {out}")
            o = load_order(o["order_id"])
    return said


def has_booking(order: dict) -> bool:
    return all(order.get(k) for k in ("lab_order_id", "booked_for", "visit_time"))


def next_steps(order: dict, on: date) -> list[str]:
    st = order["status"]
    if order.get("test"):
        return ["Test order: nothing to book or send."]
    steps = []
    if st == "paid" and not order.get("client_ids"):
        why = order.get("place_problem")
        steps.append(f"No record made: {why}. Sort it out on the Report orders page." if why
                     else "Their records are made within about 5 minutes; nothing can be sent before that.")
    if st == "paid":
        steps += message_step(order, "welcome", "Welcome")
        w = order.get("waiting")
        steps.append(f"Booking is WAITING since {w['since'][:10]}: {w['why']}" if w
                     else "Book the home visit from the booking sheet. Shivani says yes before it is submitted.")
    elif st == "booked":
        if not has_booking(order):
            steps.append("Marked booked without its details: add the laboratory's order number, date and time.")
        elif order["booked_for"] < on.isoformat():
            steps.append(f"The visit was {day_words(order['booked_for'])}: was the sample taken?")
        else:
            steps += message_step(order, "visit", "Visit confirmation")
            steps.append(f"Visit on {day_words(order['booked_for'])}, {order['visit_time']}.")
    elif st == "collected":
        due = date.fromisoformat(order["collected_on"]) + timedelta(days=5)
        steps.append(f"Waiting for results. The report is promised by {day_words(due.isoformat())}.")
    elif st == "results_in":
        due = date.fromisoformat(order["collected_on"]) + timedelta(days=5) if order.get("collected_on") else None
        steps.append("The report has been emailed: mark it (`step <order> report_sent`)." if emailed_report(order)
                     else "Build and send the report" + (f", promised by {day_words(due.isoformat())}." if due else "."))
    if st == "report_sent":
        for kind in due_followups(order, on):
            steps.append(f"The {kind} reminder is due: show the draft (`draft <order> {kind}`), Shivani says yes "
                         "(or taps the link the app sent her).")
    if st in ("results_in", "report_sent") and report_owed(order) and emailed_report(order):
        steps.append("The report on WhatsApp, as they asked: show the draft (`draft <order> report`), Shivani says yes.")
    return steps


def title(order: dict) -> str:
    who = " and ".join(p["full_name"] for p in order["people"])
    what = "deeper" if order["report_kind"] == "deeper" else "standard"
    return (f"{'TEST · ' if order.get('test') else ''}{who} · {what}{', for two' if len(order['people']) == 2 else ''}"
            f" · ₹{order['amount_inr']:,} · {order['status']} · {order['order_id']}")


def render_list(orders: list[dict], on: date) -> str:
    rows = [o for o in orders if o["status"] not in ("pending", "cancelled") and not o.get("test")
            and (o["status"] != "report_sent" or next_steps(o, on))]
    if not rows:
        return "No open body age orders."
    return "\n\n".join("\n".join([f"**{title(o)}**", *(f"- {s}" for s in next_steps(o, on))]) for o in rows)


# ── the booking sheet ────────────────────────────────────────────────────────

def panel_for(order: dict) -> dict:
    f = FMDB_ROOT / "data" / "lab_providers" / "thyrocare.yaml"
    key = "body-age-deeper" if order["report_kind"] == "deeper" else "body-age"
    return next(p for p in yaml.safe_load(f.read_text())["longevity_panels"] if p["key"] == key)


def booking_sheet(order: dict, on: date) -> str:
    v, panel = order["visit"], panel_for(order)
    want = date.fromisoformat(v["preferred_date"])
    if want <= on:
        when = "that day is no longer possible; take the next free morning"
    elif (want - on).days > LAB_WINDOW_DAYS:
        when = f"too far ahead to book today; it opens on {day_words((want - timedelta(days=LAB_WINDOW_DAYS)).isoformat())}"
    else:
        when = "can be booked today"
    lines = [f"- {p['full_name']} · {p['sex']} · born {p['date_of_birth']}" for p in order["people"]]
    lines += [
        f"- Mobile for the booking: {order['people'][0]['phone']}",
        f"- Address: {v['address']}, {v['pincode']}",
        f"- Morning asked for: {day_words(v['preferred_date'])} ({SLOT.get(v['preferred_slot'], v['preferred_slot'])}): {when}",
        *([f"- Their note: {v['notes']}"] if v.get("notes") else []),
        f"- Tests{', for each person' if len(order['people']) == 2 else ''}: {' + '.join(panel['thyrocare_items'])}",
        f"- Price on the form: ₹{panel['list_inr']:,} a person. One order per person (a two-person form is refused).",
        "- Payment: Prepaid, from the wallet, the Discount box EMPTY. The wallet must hold the full price of the order "
        "before Submit; it then takes the price less our commission.",
        "- Book it without asking (Shivani, 15 Dec 2026). Stop and ask her only if the price, the tests, the address or "
        "the morning differ from this sheet.",
    ]
    return "\n".join(lines)


# ── what the marketing app knows ─────────────────────────────────────────────

def marketing_history(order: dict, opener=urllib.request.urlopen) -> tuple[list[dict], str]:
    """(contacts, problem). Read-only and best effort: an order never waits for it."""
    url, secret = setting("OCHRE_FUNNEL_REVENUE_URL"), setting("FM_REVENUE_EXPORT_SECRET")
    if not url.rstrip("/").endswith("/fm-coach-revenue") or not secret:
        return [], "the link to the marketing app is not set up here"
    emails = [p.get("email") for p in order["people"]] + list(order.get("other_emails") or [])
    body = json.dumps({
        "emails": [e for e in emails if e],
        "phones": [p["phone"] for p in order["people"]],
        "asked_at": datetime.now(timezone.utc).isoformat(),
    }).encode()
    req = urllib.request.Request(
        url.rstrip("/").removesuffix("fm-coach-revenue") + "fm-coach-buyer", data=body, method="POST",
        headers={"Content-Type": "application/json",
                 "x-fm-coach-signature": hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()},
    )
    try:
        with opener(req, timeout=20) as res:
            return json.loads(res.read())["contacts"], ""
    except (urllib.error.URLError, TimeoutError, ValueError, KeyError) as e:
        return [], f"the marketing app did not answer ({e})"


def render_history(contacts: list[dict], problem: str) -> str:
    if problem:
        return f"- Not available: {problem}."
    if not contacts:
        return "- Not in the marketing app."
    lines = []
    for c in contacts:
        m = c["emails"]
        lines.append(
            f"- {c['name']} · {c['email'] or 'no email'} · came from {c['source']} on {c['since'][:10]}"
            f" · {m['sent']} emails sent, {m['opened']} opened (some mail apps open every email by themselves)"
            f"{' · interests: ' + ', '.join(c['interests']) if c['interests'] else ''}"
            f"{' · workshops: ' + str(c['workshops']) if c['workshops'] else ''}"
            f"{' · unsubscribed' if c['opted_out'] else ''}"
        )
        lines += [f"  - {k}" for k in m["clicked"]]
        if not c["marked_as_buyer"] and not c["opted_out"]:
            lines.append("  - NOT marked as a buyer: can still get emails selling the report."
                         + (f" If this is the same person: `also <order> {c['email']}`" if c["email"] else ""))
    return "\n".join(lines)


# ── messages ─────────────────────────────────────────────────────────────────

def check_sendable(order: dict, kind: str, on: date) -> None:
    if order.get("test"):
        raise Refused("This is a test order: nothing is sent for it.")
    if order["status"] not in ("paid", "booked"):
        raise Refused(f"The order is {order['status']}: no {kind} message goes out now.")
    if kind == "welcome" and any(m["kind"] == "visit" for m in order.get("messages") or []):
        raise Refused("The visit confirmation has already gone; the welcome would be out of date.")
    if kind == "visit":
        if order["status"] != "booked" or not has_booking(order):
            raise Refused("There is no booking on this order yet, so there is nothing to confirm.")
        if order["booked_for"] < on.isoformat():
            raise Refused("That visit date has passed.")


def render_draft(order: dict, kind: str) -> str:
    m = render(order, kind)
    left = unsent(order, kind)
    return "\n".join([
        f"**Email** to {m['email_to']}, from the practice mailbox, shown as The Ochre Tree{'' if 'email' in left else ' (ALREADY SENT)'}",
        f"Subject: {m['subject']}", "", m["body"], "",
        f"**WhatsApp** to +{m['phone']}, from the official number {OFFICIAL_NUMBER}{'' if 'whatsapp' in left else ' (ALREADY SENT)'}", "", m["whatsapp"], "",
        f"Approval code: {m['code']} (use it only after Shivani says yes to these exact words)",
    ])


def approved(order: dict, kind: str, code: str) -> dict:
    check_sendable(order, kind, today())
    m = render(order, kind)
    if code != m["code"]:
        raise Refused("That approval is not for these words. Show Shivani the current draft and ask again.")
    if not order.get("client_ids"):
        raise Refused("This buyer has no record yet, so the message could not be recorded. Nothing was sent.")
    return m


def stamp(order: dict, kind: str, channel: str, m: dict, sent_at: str) -> None:
    to = m["email_to"] if channel == "email" else m["phone"]
    have = load_order(order["order_id"]).get("messages") or []
    patch_order(order["order_id"], messages=[
        *have, {"kind": kind, "channel": channel, "to": to, "sent_at": sent_at, "approved": m["code"]},
    ])


def send_email(order: dict, m: dict) -> dict:
    with tempfile.TemporaryDirectory() as d:
        f = Path(d) / "body.txt"
        f.write_text(m["body"])
        try:
            r = subprocess.run(
                [sys.executable, str(HERE / "send-client-email.py"), order["client_ids"][0], "--subject", m["subject"],
                 "--body-file", str(f), "--to", m["email_to"], "--from-name", "The Ochre Tree", "--send"],
                capture_output=True, text=True, timeout=180,
            )
        except subprocess.TimeoutExpired:
            return {"ok": False, "error": "no answer in time. It MAY have gone: check the Sent folder before trying again"}
    try:
        return json.loads(r.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError):
        return {"ok": False, "error": f"the email tool gave no answer: {r.stderr.strip()[-200:]}"}


def wa_call(path: str, body: dict | None = None, timeout: int = 25) -> dict:
    url, key = setting("WHATSAPP_SERVER_URL").rstrip("/"), setting("WHATSAPP_SERVER_API_KEY")
    if not url or not key:
        raise OSError("WhatsApp is not set up here")
    req = urllib.request.Request(
        url + path, data=json.dumps(body).encode() if body else None,
        headers={"Content-Type": "application/json", "x-api-key": key}, method="POST" if body else "GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return json.loads(res.read())
    except urllib.error.HTTPError as e:
        if e.code >= 500:  # it may have passed the message on before it failed
            raise
        try:
            return {"ok": False, "error": json.loads(e.read()).get("error") or f"HTTP {e.code}"}
        except ValueError:
            return {"ok": False, "error": f"HTTP {e.code}"}


def template_approved(name: str) -> bool:
    try:
        return any(t.get("name") == name and t.get("status") == "APPROVED" for t in wa_call("/api/templates").get("items") or [])
    except (OSError, ValueError):
        return False


def record_whatsapp(order: dict, kind: str, m: dict, sent_at: str) -> str:
    tags = f"[source: whatsapp_outbound] [template: {m['template']}] [sent_at: {sent_at}]"
    rec = _email_tool().record_segment(order["client_ids"][0], tags, m["whatsapp"], plans_root())
    stamp(order, kind, "whatsapp", m, sent_at)
    return "" if rec.get("ok") else f" It is NOT on their record: {rec.get('error')}."


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def send_whatsapp(order: dict, kind: str, m: dict, **document) -> str:
    try:
        out = wa_call("/api/send", {
            "phone": f"+{m['phone']}", "name": first_name(order), "type": "template", "templateName": m["template"],
            "templateLanguage": "en", "templateParams": m["params"], "origin": "api", "originRef": "fm-coach", **document,
        }, timeout=180 if document else 25)
    except (OSError, ValueError) as e:
        return f"WhatsApp: no clear answer ({e}). It MAY have gone: check the WhatsApp chat before trying again."
    if not out.get("ok"):
        return f"WhatsApp NOT sent: {out.get('error') or 'refused'}"
    return f"WhatsApp sent to +{m['phone']} from {OFFICIAL_NUMBER}.{record_whatsapp(order, kind, m, now_iso())}"


def do_send(order: dict, kind: str, code: str) -> str:
    m = approved(order, kind, code)
    left, said = unsent(order, kind), []
    if not left:
        raise Refused("Both have already gone. Nothing was sent again.")
    if "email" in left:
        out = send_email(order, m)
        if out.get("ok"):
            stamp(order, kind, "email", m, out.get("sent_at") or now_iso())
            rec = out.get("recorded") or {}
            said.append(f"Email sent to {m['email_to']}." + ("" if rec.get("ok") else " It is NOT on their record: fix with send-client-email.py --record-only."))
        else:
            said.append(f"Email NOT sent: {out.get('error')}")
    if "whatsapp" in left:
        if template_approved(m["template"]):
            said.append(send_whatsapp(order, kind, m))
        else:
            said.append(f"WhatsApp is WAITING: its template is not approved yet, so nothing went from {OFFICIAL_NUMBER}. "
                        "Once it is approved, run the same command again; the email will not go twice.")
    return "\n".join(said)


# ── after the report: two reminders, each drafted for her yes (17 Dec 2026) ─────
# Her ask: "how do we ensure that at some point they sign up for something again with us?" → "yes build it".
# Email only (no WhatsApp template), drafted for her yes one by one, never by themselves: the approve link on her
# phone, or her yes in chat. Only to a buyer who is still a prospect (a Foundation booked or a programme makes them a
# client, and then the programme speaks), and never after they opted out of marketing.
#   credit  — from 7 days before the report's price for a Foundation session ends, up to that day.
#   retest  — from 14 days before the next test the report gave, up to 30 days after it.
ORDER_URL = "https://intake.theochretree.com/order/body-age"
FOLLOWUPS = ("credit", "retest")
CREDIT_LEAD_DAYS, RETEST_LEAD_DAYS, RETEST_LATE_DAYS = 7, 14, 30


def built_report(order: dict) -> dict | None:
    b = order.get("report_built") or {}
    if not b.get("report_no") or not order.get("client_ids"):
        return None
    try:
        f = person_dir(order["client_ids"][0]) / "files" / "body-age" / b["report_no"] / "report.json"
        return json.loads(f.read_text())
    except (Refused, OSError, ValueError):
        return None


def still_a_prospect(client_id: str, on: date) -> bool:
    """Not a client in care, not archived, not opted out of marketing."""
    from fmdb.plan.lifecycle import load_all_plans, load_decisions, resolve_lifecycle
    try:
        d = person_dir(client_id)
    except Refused:
        return False
    c = yaml.load((d / "client.yaml").read_text(), Loader=_Loader) or {}
    if c.get("marketing_opt_out"):
        return False
    c.setdefault("client_id", client_id)
    root = plans_root()
    plans = [p for p in load_all_plans(root) if str(p.get("client_id")) == client_id]
    return resolve_lifecycle(c, plans, on, load_decisions(root))["state"] == "prospect"


def _long_day(ymd: str) -> str:
    d = date.fromisoformat(ymd)
    return f"{d.day} {d:%B %Y}"


def followup_window(kind: str, rep: dict, on: date) -> bool:
    if kind == "credit":
        end = date.fromisoformat(rep["people"][0]["credit_until"])
        return bool(rep.get("session_offered_to")) and end - timedelta(days=CREDIT_LEAD_DAYS) <= on <= end
    due = date.fromisoformat(rep["next_test"])
    return due - timedelta(days=RETEST_LEAD_DAYS) <= on <= due + timedelta(days=RETEST_LATE_DAYS)


def render_followup(order: dict, kind: str, on: date) -> dict:
    """The one email for this order and the code that stands for her yes to exactly it. Refused when not due."""
    if order.get("test"):
        raise Refused("This is a test order: nothing is sent for it.")
    if order["status"] != "report_sent":
        raise Refused(f"The order is {order['status']}: the reminders start once the report has gone.")
    rep = built_report(order)
    if not rep:
        raise Refused("The built report for this order was not found.")
    if not followup_window(kind, rep, on):
        raise Refused(f"The {kind} reminder is not due now.")
    if not all(still_a_prospect(c, on) for c in dict.fromkeys(order["client_ids"])):
        raise Refused("One of them is no longer a prospect (booked, in care, archived or opted out): no reminder goes.")
    buyer = order["people"][0]
    first = first_name(order)
    # A buyer who signs as a doctor is greeted "Dear Dr <first name>" (her answer, 17 Dec 2026: "Use Dear Dr").
    title = (order["people"][0].get("title") or "").strip()
    greet = f"Dear {title} {first}" if title else f"Hi {first}"
    two = len(order["people"]) == 2
    if kind == "credit":
        names = rep["session_offered_to"]
        price = FOUNDATION_AFTER_INR_BY_KIND[rep["kind"]]
        until = _long_day(rep["people"][0]["credit_until"])
        others = [n for n in names if n != first]
        who = " and ".join((["you"] if first in names else []) + others)
        lines = [f"- {n}: ₹{price:,}, then ₹{FOUNDATION_LIST:,}. Book here: {u}" for n, u in zip(names, rep["book_urls"])]
        subject = "Your Foundation session" + ("s" if len(names) > 1 else "") + f": the report price holds until {until}"
        body = (f"{greet},\n\n"
                f"Your body age report{' for two' if two else ''} offered {who} a Foundation session, online. "
                f"The price that came with your report holds until {until}:\n\n" + "\n".join(lines) + "\n\n"
                "Before the session you fill in your full history in your own time. In the session we read it against "
                "your report and set out the order to work in.\n\n"
                "The Ochre Tree")
    else:
        subject = "Time for your second body age reading"
        body = (f"{greet},\n\n"
                f"Your body age report{' for two' if two else ''} gave {_long_day(rep['next_test'])} for the next test. "
                f"A second reading shows what has changed since {_long_day(rep['sample_date'])}, side by side with the first.\n\n"
                f"Order it here: {ORDER_URL}{'?two=1' if two else ''}\n\n"
                "The Ochre Tree")
    out = {"email_to": buyer["email"], "subject": subject, "body": body}
    said = "\x1f".join([order["order_id"], kind, out["email_to"], subject, body])
    out["code"] = hashlib.sha256(said.encode()).hexdigest()[:8]
    return out


def due_followups(order: dict, on: date) -> list[str]:
    out = []
    for kind in FOLLOWUPS:
        try:
            render_followup(order, kind, on)
        except Refused:
            continue
        if not sent(order, kind, "email"):
            out.append(kind)
    return out


def render_followup_draft(order: dict, kind: str) -> str:
    m = render_followup(order, kind, today())
    gone = sent(order, kind, "email")
    return "\n".join([
        f"**Email** to {m['email_to']}, from the practice mailbox, shown as The Ochre Tree{' (ALREADY SENT)' if gone else ''}",
        f"Subject: {m['subject']}", "", m["body"], "",
        f"Approval code: {m['code']} (use it only after Shivani says yes to these exact words)",
    ])


def do_send_followup(order: dict, kind: str, code: str) -> str:
    m = render_followup(order, kind, today())
    if code != m["code"]:
        raise Refused("That approval is not for these words. Show Shivani the current draft and ask again.")
    if sent(order, kind, "email"):
        raise Refused("This reminder has already gone. Nothing was sent again.")
    out = send_email(order, m)
    if not out.get("ok"):
        return f"Email NOT sent: {out.get('error')}"
    stamp(order, kind, "email", m, out.get("sent_at") or now_iso())
    rec = out.get("recorded") or {}
    return f"Email sent to {m['email_to']}." + ("" if rec.get("ok") else " It is NOT on their record: fix with send-client-email.py --record-only.")


def followups_json(orders: list[dict], on: date) -> list[dict]:
    out = []
    for o in orders:
        if o.get("status") != "report_sent" or o.get("test"):
            continue
        for kind in due_followups(o, on):
            out.append({"order_id": o["order_id"], "kind": kind, "code": render_followup(o, kind, on)["code"]})
    return out


# ── steps ────────────────────────────────────────────────────────────────────

def real_day(s: str) -> str:
    try:
        return date.fromisoformat(s).isoformat()
    except ValueError:
        raise Refused(f"{s} is not a date (YYYY-MM-DD).") from None


def do_booked(order: dict, lab_order: str, day: str, time: str) -> str:
    if order.get("test"):
        raise Refused("A test order is never booked with the laboratory.")
    if order["status"] not in ("paid", "booked"):
        raise Refused(f"The order is {order['status']}: it cannot be marked booked.")
    if not order.get("client_ids"):
        raise Refused("This order has no records yet. Give it its records first.")
    if not lab_order.strip():
        raise Refused("A booking needs the laboratory's own order number.")
    day = real_day(day)
    if day < today().isoformat():
        raise Refused("That visit date has passed.")
    if not re.fullmatch(r"\d{1,2}(:\d{2})?( [ap]m)? to \d{1,2}(:\d{2})? [ap]m", time):
        raise Refused('Write the time as the buyer will read it, e.g. "7 to 8 am".')
    patch_order(order["order_id"], status="booked", lab_order_id=lab_order.strip(), booked_for=day, visit_time=time, waiting=None)
    return f"Booked for {day_words(day)}, {time}. The visit confirmation can now be drafted."


def do_waiting(order: dict, why: str) -> str:
    if order["status"] != "paid":
        raise Refused(f"The order is {order['status']}: only an unbooked order can wait for its booking.")
    if not why.strip():
        raise Refused("Say why it is waiting.")
    since = (order.get("waiting") or {}).get("since") or now_iso()
    patch_order(order["order_id"], waiting={"why": why.strip(), "since": since})
    return "Noted: the booking is waiting."


def do_step(order: dict, to: str, day: str | None) -> str:
    if order["status"] != STEP_FROM[to]:
        raise Refused(f"The order is {order['status']}: it cannot move to {to}.")
    fields = {"status": to}
    if to == "collected":
        if not day:
            raise Refused("Give the day the sample was taken (--date).")
        fields["collected_on"] = real_day(day)
        if fields["collected_on"] > today().isoformat():
            raise Refused("That day has not come yet.")
    patch_order(order["order_id"], **fields)
    return f"Moved to {to}."


def do_also(order: dict, email: str) -> str:
    e = email.strip().lower()
    if not re.fullmatch(r"[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+", e):
        raise Refused("That is not an email address.")
    known = [p.get("email") or "" for p in order["people"]] + list(order.get("other_emails") or [])
    if e in known:
        return "Already known for this order."
    patch_order(order["order_id"], other_emails=[*(order.get("other_emails") or []), e])
    return "Added. Within a few minutes the mailing list leaves that address out of emails selling the report."


# ── the autopilot: what the scheduled run does, and the results coming back ──

def wallet_needed(order: dict) -> int:
    """What the wallet must hold to book this order: the form's full price for each person (the rule of 15 Dec 2026)."""
    return panel_for(order)["list_inr"] * len(order["people"])


def do_wallet(order: dict, short: int) -> str:
    if order["status"] != "paid":
        raise Refused(f"The order is {order['status']}: only an order still to book can wait for the wallet.")
    if short <= 0:
        patch_order(order["order_id"], wallet_short=None)
        return "Noted: the wallet can pay for it now."
    patch_order(order["order_id"], wallet_short={"inr": int(short), "since": now_iso()})
    return f"Noted: the wallet is ₹{short:,} short. Shivani gets one message asking her to top it up."


def visit_passed(order: dict, on: date) -> bool:
    return bool(order.get("booked_for")) and order["booked_for"] < on.isoformat()


def autopilot(orders: list[dict], on: date) -> str:
    """The scheduled run's to-do list. It books, tops up nothing itself, and brings the reports back."""
    book = [o for o in orders if o["status"] == "paid" and not o.get("test") and o.get("client_ids") and not o.get("waiting")]
    fetch = [o for o in orders if o["status"] in ("booked", "collected") and not o.get("test")
             and (o.get("report_mail") or visit_passed(o, on))]
    out = []
    if book:
        need = sum(wallet_needed(o) for o in book)
        out.append(f"**Book** (the wallet must hold ₹{need:,} for all of them; read it on the ledger first)")
        for o in book:
            short = (o.get("wallet_short") or {}).get("inr")
            out.append(f"\n### {title(o)}\n" + booking_sheet(o, on)
                       + (f"\n- Shivani was asked to top up ₹{short:,}: book only once the wallet holds ₹{wallet_needed(o):,}." if short else ""))
        out.append("\nIf the wallet holds less than an order needs: `wallet <order> --short <rupees>` and book nothing for it. "
                   "After each booking: `booked <order> --lab-order <ids> --date <day> --time \"7 to 8 am\"`.")
    if fetch:
        out.append("**Fetch the reports** (ThyroNXT, Orders: download only a COMPLETE report, never an interim one)")
        for o in fetch:
            mail = ", ".join(sorted((o.get("report_mail") or {}).keys()))
            out.append(f"- {title(o)} · laboratory order {o.get('lab_order_id')} · visit {day_words(o['booked_for'])}"
                       + (f" · Thyrocare emailed the report for {mail}" if mail else " · no report email yet"))
        out.append("Then: `results <order> <pdf> [<pdf>]`. The app builds the report and sends Shivani the link to approve it.")
    stuck = [o for o in orders if o.get("waiting") and o["status"] == "paid"]
    for o in stuck:
        out.append(f"**Waiting** {title(o)}: {o['waiting']['why']}")
    return "\n".join(out) or "Nothing to do."


def _tokens(name: str) -> set[str]:
    return {t for t in re.findall(r"[a-z]+", name.lower()) if len(t) > 1}


def whose(people: list[dict], pdf_name: str, pdf_sex: str | None) -> int:
    """The person on the order a report belongs to: the one whose name shares the most words, and the same sex."""
    scores = [(len(_tokens(p["full_name"]) & _tokens(pdf_name)), i) for i, p in enumerate(people)
              if not pdf_sex or not p.get("sex") or p["sex"] == pdf_sex]
    scores.sort(reverse=True)
    if not scores or scores[0][0] == 0 or (len(scores) > 1 and scores[0][0] == scores[1][0]):
        raise Refused(f"The report for {pdf_name} does not clearly belong to one person on this order.")
    return scores[0][1]


def person_dir(client_id: str) -> Path:
    for bucket in ("clients", "prospects"):
        d = plans_root() / bucket / client_id
        if (d / "client.yaml").is_file():
            return d
    raise Refused(f"No record {client_id} on this Mac.")


def do_results(order: dict, pdfs: list[str]) -> str:
    """Each person's complete Thyrocare report onto their record (health_snapshots), the PDF kept with it."""
    from fmdb.assess.thyrocare_pdf import read
    if order.get("test"):
        raise Refused("A test order has no laboratory report.")
    if order["status"] not in ("booked", "collected", "results_in"):
        raise Refused(f"The order is {order['status']}: no results go on it now.")
    ids = order.get("client_ids") or []
    if len(ids) != len(order["people"]):
        raise Refused("This order has no records yet.")
    got: dict[int, tuple[Path, dict]] = {}
    for f in pdfs:
        path = Path(f).expanduser()
        if not path.is_file():
            raise Refused(f"No file at {path}.")
        r = read(path)
        if not r["complete"]:
            raise Refused(f"{path.name} is an interim report (tests still processing). Wait for the complete one.")
        if not r["labs"] or not r["collected"]:
            raise Refused(f"{path.name} did not read as a Thyrocare report.")
        i = whose(order["people"], r["name"], r["sex"])
        if i in got:
            raise Refused(f"Two reports for {order['people'][i]['full_name']}.")
        got[i] = (path, r)
    source = f"Thyrocare {{day}} · body age order {order['order_id']}"
    said = []
    for i, (path, r) in sorted(got.items()):
        cdir = person_dir(ids[i])
        person = yaml.load((cdir / "client.yaml").read_text(), Loader=_Loader) or {}
        src = source.format(day=r["collected"])
        snaps = [s for s in (person.get("health_snapshots") or []) if not (isinstance(s, dict) and s.get("source") == src)]
        snaps.append({"date": r["collected"], "source": src, "lab_values": r["labs"]})
        person["health_snapshots"] = snaps
        (cdir / "files").mkdir(exist_ok=True)
        keep = cdir / "files" / f"{r['collected']}-thyrocare-body-age.pdf"
        keep.write_bytes(path.read_bytes())
        write_text_atomic(cdir / "client.yaml", yaml.dump(person, allow_unicode=True, default_flow_style=False, sort_keys=False))
        said.append(f"{order['people'][i]['full_name']}: {len(r['labs'])} results from {day_words(r['collected'])} on {ids[i]}.")
    if len(got) == len(ids):
        day = min(r["collected"] for _, r in got.values())
        patch_order(order["order_id"], status="results_in", collected_on=order.get("collected_on") or day, report_mail=None)
        said.append("Moved to results_in. Within 5 minutes the app builds the report and sends Shivani the link to approve it.")
    else:
        said.append("Still waiting for the other person's report.")
    return "\n".join(said)


def arriving(root: Path, orders: list[dict]) -> list[str]:
    """Paid on the public server, not yet on this Mac (the copy runs every few minutes)."""
    stag = setting("FMDB_STAGING_DIR")
    if not stag:
        return []
    here = {o["order_id"] for o in orders if o["status"] != "pending"}
    return [title(o) for o in load_orders(Path(stag).expanduser())
            if o["status"] == "paid" and not o.get("test") and o["order_id"] not in here]


def show(order: dict) -> str:
    on = today()
    parts = [f"## {title(order)}", "**Next**\n" + "\n".join(f"- {s}" for s in next_steps(order, on) or ["Nothing: this order is done."])]
    ids = order.get("client_ids") or []
    parts.append("**People**\n" + "\n".join(
        f"- {p['full_name']} · {p['phone']} · {p.get('email') or 'no email'}{f' · record {ids[i]}' if i < len(ids) else ''}"
        for i, p in enumerate(order["people"])))
    if not order.get("test"):
        parts.append("**In the marketing app**\n" + render_history(*marketing_history(order)))
    if order["status"] == "paid" and not order.get("test"):
        parts.append("**Booking sheet**\n" + booking_sheet(order, on))
    if order.get("lab_order_id"):
        parts.append(f"**Booking** (laboratory order {order['lab_order_id']})\n- {day_words(order['booked_for'])}, {order['visit_time']}")
    if order.get("report_on_whatsapp"):
        parts.append(f"They asked for the report on WhatsApp too. It goes from {OFFICIAL_NUMBER} after the email, with Shivani's yes.")
    msgs = order.get("messages") or []
    parts.append("**Sent to them**\n" + ("\n".join(f"- {m['sent_at'][:16].replace('T', ' ')} UTC · {m['kind']} · {m['channel']}" for m in msgs) or "- Nothing yet."))
    return "\n\n".join(parts)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd")
    sub.add_parser("list")
    sub.add_parser("autopilot")
    sub.add_parser("auto-send")
    sub.add_parser("followups")
    for name in ("show", "draft", "send", "waiting", "booked", "step", "also", "wallet", "results"):
        p = sub.add_parser(name)
        p.add_argument("order")
        if name in ("draft", "send"):
            p.add_argument("kind", choices=("welcome", "visit", "report", *FOLLOWUPS))
        if name == "send":
            p.add_argument("--approved", required=True, metavar="CODE")
        if name == "waiting":
            p.add_argument("why")
        if name == "also":
            p.add_argument("email")
        if name == "wallet":
            p.add_argument("--short", type=int, required=True, metavar="RUPEES")
        if name == "results":
            p.add_argument("pdfs", nargs="+")
        if name == "booked":
            p.add_argument("--lab-order", required=True)
            p.add_argument("--date", required=True)
            p.add_argument("--time", required=True)
        if name == "step":
            p.add_argument("to", choices=tuple(STEP_FROM))
            p.add_argument("--date")
    a = ap.parse_args(argv)
    try:
        if a.cmd in (None, "list"):
            orders = load_orders(plans_root())
            print(render_list(orders, today()))
            for t in arriving(plans_root(), orders):
                print(f"\n**{t}**\n- Just paid: it reaches this Mac in a few minutes.")
            return 0
        if a.cmd == "autopilot":
            print(autopilot(load_orders(plans_root()), today()))
            return 0
        if a.cmd == "auto-send":
            print(json.dumps({"ok": True, "sent": auto_send(load_orders(plans_root()), today())}))
            return 0
        if a.cmd == "followups":
            print(json.dumps({"ok": True, "due": followups_json(load_orders(plans_root()), today())}))
            return 0
        o = load_order(a.order)
        if a.cmd == "draft" and a.kind in FOLLOWUPS:
            print(render_followup_draft(o, a.kind))
        elif a.cmd == "draft" and a.kind == "report":
            print(render_report_draft(o))
        elif a.cmd == "draft":
            check_sendable(o, a.kind, today())
            print(render_draft(o, a.kind))
        else:
            print({
                "show": lambda: show(o),
                "send": lambda: (do_send_report(o, a.approved) if a.kind == "report"
                                  else do_send_followup(o, a.kind, a.approved) if a.kind in FOLLOWUPS
                                  else do_send(o, a.kind, a.approved)),
                "waiting": lambda: do_waiting(o, a.why),
                "booked": lambda: do_booked(o, a.lab_order, a.date, a.time),
                "step": lambda: do_step(o, a.to, a.date),
                "also": lambda: do_also(o, a.email),
                "wallet": lambda: do_wallet(o, a.short),
                "results": lambda: do_results(o, a.pdfs),
            }[a.cmd]())
        return 0
    except Refused as e:
        print(f"Not done: {e}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
