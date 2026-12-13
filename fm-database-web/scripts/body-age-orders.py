#!/usr/bin/env python3
"""Body age report orders, worked from a chat: where each one stands, the next step, the drafts and the booking sheet.

    body-age-orders.py                                  # every open order and its next step
    body-age-orders.py show    <order>                  # who they are, marketing history, booking sheet, drafts
    body-age-orders.py draft   <order> welcome|visit    # the exact email + WhatsApp, and their approval code
    body-age-orders.py send    <order> welcome|visit --approved <code>
    body-age-orders.py waiting <order> "why the booking is stuck"
    body-age-orders.py booked  <order> --lab-order <id> --date YYYY-MM-DD --time "7 to 8 am"
    body-age-orders.py step    <order> collected --date YYYY-MM-DD | results_in | report_sent
    body-age-orders.py also    <order> other@address    # another address of the same buyer: no emails selling the report

What it will not do: book with the laboratory, spend, refund, or send a message Shivani has not said yes to. The
approval code is worked out from the words and the address, so changed words need a new yes. `visit` exists only
once a real booking is on the order. $0: the messages are fixed wording, no model call.

WhatsApp goes ONLY from the official business number, through the WhatsApp server. Never print a link that opens a chat
for the coach: it opens her personal WhatsApp (her rule, 13 Dec 2026). Until WhatsApp approves the template the message
waits and the email carries it.

The wording is pinned by test_body_age_orders_chat.py (13 Dec 2026; a change needs her yes). It asks the buyer nothing and invites no reply (her rule, the same day): "the questions mean i have to get involved".
"""
from __future__ import annotations

import argparse
import hashlib
import hmac
import importlib.util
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
    return [f"{name} ({' and '.join(left)}): show the draft, Shivani says yes."] if left else []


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
        steps.append("Build and send the report" + (f", promised by {day_words(due.isoformat())}." if due else "."))
    return steps


def title(order: dict) -> str:
    who = " and ".join(p["full_name"] for p in order["people"])
    what = "deeper" if order["report_kind"] == "deeper" else "standard"
    return (f"{'TEST · ' if order.get('test') else ''}{who} · {what}{', for two' if len(order['people']) == 2 else ''}"
            f" · ₹{order['amount_inr']:,} · {order['status']} · {order['order_id']}")


def render_list(orders: list[dict], on: date) -> str:
    rows = [o for o in orders if o["status"] not in ("pending", "cancelled", "report_sent") and not o.get("test")]
    if not rows:
        return "No open body age orders."
    return "\n\n".join("\n".join([f"**{title(o)}**", *(f"- {s}" for s in next_steps(o, on))]) for o in rows)


# ── the booking sheet ────────────────────────────────────────────────────────

def panel_for(order: dict) -> dict:
    """What to book: a couple's own package when the price file has one (body-age-lab-items.ts picks the same way)."""
    f = FMDB_ROOT / "data" / "lab_providers" / "thyrocare.yaml"
    panels = {p["key"]: p for p in yaml.safe_load(f.read_text())["longevity_panels"]}
    key = "body-age-deeper" if order["report_kind"] == "deeper" else "body-age"
    return (panels.get(f"{key}-two") if len(order["people"]) == 2 else None) or panels[key]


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
        *([f"- {panel['booking_note']}"] if panel.get("booking_note") else []),
        "- Payment: Prepaid, from the wallet. Fill the form and STOP before Submit: Shivani says yes to every booking.",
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


def wa_call(path: str, body: dict | None = None) -> dict:
    url, key = setting("WHATSAPP_SERVER_URL").rstrip("/"), setting("WHATSAPP_SERVER_API_KEY")
    if not url or not key:
        raise OSError("WhatsApp is not set up here")
    req = urllib.request.Request(
        url + path, data=json.dumps(body).encode() if body else None,
        headers={"Content-Type": "application/json", "x-api-key": key}, method="POST" if body else "GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=25) as res:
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
            try:
                out = wa_call("/api/send", {
                    "phone": f"+{m['phone']}", "name": first_name(order), "type": "template", "templateName": m["template"],
                    "templateLanguage": "en", "templateParams": m["params"], "origin": "api", "originRef": "fm-coach",
                })
            except (OSError, ValueError) as e:
                said.append(f"WhatsApp: no clear answer ({e}). It MAY have gone: check the WhatsApp chat before trying again.")
            else:
                said.append(f"WhatsApp sent to +{m['phone']} from {OFFICIAL_NUMBER}.{record_whatsapp(order, kind, m, now_iso())}" if out.get("ok")
                            else f"WhatsApp NOT sent: {out.get('error') or 'refused'}")
        else:
            said.append(f"WhatsApp is WAITING: its template is not approved yet, so nothing went from {OFFICIAL_NUMBER}. "
                        "Once it is approved, run the same command again; the email will not go twice.")
    return "\n".join(said)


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
        parts.append(f"They asked for the report on WhatsApp too. {OFFICIAL_NUMBER} cannot send a PDF yet, so the email carries it.")
    msgs = order.get("messages") or []
    parts.append("**Sent to them**\n" + ("\n".join(f"- {m['sent_at'][:16].replace('T', ' ')} UTC · {m['kind']} · {m['channel']}" for m in msgs) or "- Nothing yet."))
    return "\n\n".join(parts)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd")
    sub.add_parser("list")
    for name in ("show", "draft", "send", "waiting", "booked", "step", "also"):
        p = sub.add_parser(name)
        p.add_argument("order")
        if name in ("draft", "send"):
            p.add_argument("kind", choices=("welcome", "visit"))
        if name == "send":
            p.add_argument("--approved", required=True, metavar="CODE")
        if name == "waiting":
            p.add_argument("why")
        if name == "also":
            p.add_argument("email")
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
        o = load_order(a.order)
        if a.cmd == "draft":
            check_sendable(o, a.kind, today())
            print(render_draft(o, a.kind))
        else:
            print({
                "show": lambda: show(o),
                "send": lambda: do_send(o, a.kind, a.approved),
                "waiting": lambda: do_waiting(o, a.why),
                "booked": lambda: do_booked(o, a.lab_order, a.date, a.time),
                "step": lambda: do_step(o, a.to, a.date),
                "also": lambda: do_also(o, a.email),
            }[a.cmd]())
        return 0
    except Refused as e:
        print(f"Not done: {e}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
