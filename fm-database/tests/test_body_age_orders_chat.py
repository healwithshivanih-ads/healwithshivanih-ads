"""scripts/body-age-orders.py: a paid body age order worked from a chat. Made-up people only; nothing leaves the test."""
import base64
import hashlib
import importlib.util
import io
import json
import os
import re
from datetime import date, datetime, timezone
from pathlib import Path

import pytest
import yaml

WEB = Path(__file__).resolve().parents[2] / "fm-database-web"
OID = "ba-20270105-ab12cd34"
ON = date(2027, 1, 5)
ASHA = {"full_name": "Asha Rao", "date_of_birth": "1980-03-02", "sex": "F", "email": "asha@example.com", "phone": "+919820000000"}
RAVI = {"full_name": "Ravi Rao", "date_of_birth": "1978-11-20", "sex": "M", "email": "", "phone": "9820000001"}


@pytest.fixture
def tool(tmp_path, monkeypatch):
    monkeypatch.setenv("FMDB_PLANS_DIR", str(tmp_path))
    monkeypatch.setenv("FMDB_ENV_FILE", str(tmp_path / "none"))
    for k in ("OCHRE_FUNNEL_REVENUE_URL", "FM_REVENUE_EXPORT_SECRET", "WHATSAPP_SERVER_URL", "WHATSAPP_SERVER_API_KEY", "FMDB_STAGING_DIR"):
        monkeypatch.delenv(k, raising=False)
    spec = importlib.util.spec_from_file_location("body_age_orders", WEB / "scripts" / "body-age-orders.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    monkeypatch.setattr(mod, "today", lambda: ON)
    mod.emails, mod.wa, mod.records = [], [], []
    monkeypatch.setattr(mod, "send_email", lambda o, m: mod.emails.append(m) or {"ok": True, "sent_at": "2027-01-05T06:00:00Z", "recorded": {"ok": True}})
    monkeypatch.setattr(mod, "template_approved", lambda n: True)
    monkeypatch.setattr(mod, "wa_call", lambda path, body=None, timeout=25: mod.wa.append(body) or {"ok": True})

    class Rec:
        load_env_file = staticmethod(dict)

        @staticmethod
        def record_segment(cid, tags, body, root):
            mod.records.append((cid, tags, body))
            return {"ok": True}

    monkeypatch.setattr(mod, "_email_tool", lambda: Rec)
    return mod


def put(tool, **over):
    o = {
        "order_id": OID, "kind": "body_age_report", "report_kind": "deeper", "people": [ASHA, RAVI],
        "visit": {"address": "12 Palm Grove, Mumbai", "pincode": "400050", "preferred_date": "2027-01-08", "preferred_slot": "morning", "notes": ""},
        "amount_inr": 17999, "status": "paid", "test": False, "access_key": "SECRET-KEY", "created_at": "2027-01-05T05:00:00.000Z",
        "paid_at": "2027-01-05T05:05:00.000Z", "client_ids": ["cl-950", "cl-951"], **over,
    }
    d = tool.plans_root() / "body-age-orders"
    d.mkdir(exist_ok=True)
    (d / f"{o['order_id']}.yaml").write_text(yaml.safe_dump(o, sort_keys=False))
    return o


def run(tool, capsys, *args):
    code = tool.main(list(args))
    return code, capsys.readouterr().out


BOOK = ("booked", OID, "--lab-order", "VL0000", "--date", "2027-01-08", "--time", "7 to 8 am")


# ── the wording ──────────────────────────────────────────────────────────────

def test_the_wording_is_what_shivani_approved(tool):
    """13 Dec 2026. If this fails a sentence a buyer reads was changed: show her, and only after her yes update it."""
    words = json.dumps([tool.EMAIL, tool.WHATSAPP], sort_keys=True)
    assert hashlib.sha256(words.encode()).hexdigest() == "7672af1b8715dd23096f2c29fe1b693c3aad02d0812735c8a230410c8abc89ca"


def test_messages_ask_nothing_and_keep_her_rules(tool):
    words = json.dumps([tool.EMAIL, tool.WHATSAPP])
    for banned in (r"\?", r"reply", r"let us know", r"send us", r"message us", r"thyrocare", r"\bfree\b", r"urgent", r"sequoya", r"shivani", "—"):
        assert not re.search(banned, words, re.I), banned


def test_the_draft_fits_the_order(tool):
    two = tool.render(put(tool), "welcome")
    assert "Hi Asha," in two["body"] and "report for two." in two["body"] and "report for two." in two["whatsapp"]
    one = tool.render(put(tool, people=[ASHA]), "welcome")
    assert "for two" not in one["body"] + one["whatsapp"]
    visit = tool.render(put(tool, booked_for="2027-01-08", visit_time="7 to 8 am"), "visit")
    assert "Friday 8 January, 7 to 8 am." in visit["body"] and "Friday 8 January, 7 to 8 am." in visit["whatsapp"]
    assert "{" not in visit["body"] + visit["whatsapp"] + two["body"] + two["whatsapp"]


# ── nothing goes without her yes to those words ──────────────────────────────

def test_nothing_sends_without_the_right_approval(tool, capsys):
    put(tool)
    code, out = run(tool, capsys, "send", OID, "welcome", "--approved", "deadbeef")
    assert code == 1 and "ask again" in out
    assert tool.emails == [] and tool.wa == []


def test_an_approval_dies_when_the_words_or_the_address_change(tool, capsys):
    code = tool.render(put(tool), "welcome")["code"]
    put(tool, people=[{**ASHA, "email": "other@example.com"}, RAVI])
    assert run(tool, capsys, "send", OID, "welcome", "--approved", code)[0] == 1
    assert tool.emails == []


def test_one_yes_sends_both_once_and_records_them(tool, capsys):
    ok = tool.render(put(tool), "welcome")["code"]
    code, out = run(tool, capsys, "send", OID, "welcome", "--approved", ok)
    assert code == 0 and "Email sent to asha@example.com" in out and "WhatsApp sent" in out
    assert len(tool.emails) == 1 and tool.wa[0]["templateParams"] == ["Asha", "body age report for two"]
    assert tool.records[0][0] == "cl-950" and "whatsapp_outbound" in tool.records[0][1]
    assert [(m["channel"], m["approved"]) for m in tool.load_order(OID)["messages"]] == [("email", ok), ("whatsapp", ok)]
    assert run(tool, capsys, "send", OID, "welcome", "--approved", ok)[0] == 1
    assert len(tool.emails) == 1 and len(tool.wa) == 1


def test_a_failed_whatsapp_is_not_called_sent_and_the_email_does_not_go_twice(tool, capsys, monkeypatch):
    ok = tool.render(put(tool), "welcome")["code"]
    monkeypatch.setattr(tool, "wa_call", lambda *a, **k: (_ for _ in ()).throw(TimeoutError("timed out")))
    assert "MAY have gone" in run(tool, capsys, "send", OID, "welcome", "--approved", ok)[1]
    monkeypatch.setattr(tool, "wa_call", lambda *a, **k: {"ok": False, "error": "bad number"})
    assert "WhatsApp NOT sent: bad number" in run(tool, capsys, "send", OID, "welcome", "--approved", ok)[1]
    assert len(tool.emails) == 1
    assert [m["channel"] for m in tool.load_order(OID)["messages"]] == ["email"]


def test_before_the_template_is_approved_whatsapp_waits_and_the_email_goes_once(tool, capsys, monkeypatch):
    monkeypatch.setattr(tool, "template_approved", lambda n: False)
    ok = tool.render(put(tool), "welcome")["code"]
    out = run(tool, capsys, "send", OID, "welcome", "--approved", ok)[1]
    assert "WAITING" in out and "+91 89765 63971" in out and tool.wa == []
    assert "WhatsApp is waiting" in run(tool, capsys)[1]
    monkeypatch.setattr(tool, "template_approved", lambda n: True)
    run(tool, capsys, "send", OID, "welcome", "--approved", ok)
    assert len(tool.emails) == 1 and len(tool.wa) == 1


def test_whatsapp_only_ever_goes_from_the_official_number(tool):
    """Shivani, 13 Dec 2026: "all business communication only from the official whatsapp number". A chat link opens her own."""
    card = WEB / "src" / "app" / "(v2)" / "report-orders" / "order-card.tsx"
    for f in (WEB / "scripts" / "body-age-orders.py", card):
        assert not re.search(r"wa\.me|whatsapp\.com|whatsapp://", f.read_text()), f.name
    assert "from the official number +91 89765 63971" in tool.render_draft(put(tool), "welcome")


@pytest.mark.parametrize("over", [{"test": True}, {"status": "cancelled"}, {"status": "pending"}, {"client_ids": []}])
def test_orders_that_get_no_message(tool, capsys, over):
    ok = tool.render(put(tool, **over), "welcome")["code"]
    assert run(tool, capsys, "send", OID, "welcome", "--approved", ok)[0] == 1
    assert tool.emails == [] and tool.wa == []


# ── the booking ──────────────────────────────────────────────────────────────

def test_the_visit_confirmation_needs_a_real_booking(tool, capsys):
    put(tool)
    code, out = run(tool, capsys, "draft", OID, "visit")
    assert code == 1 and "no booking" in out
    put(tool, status="booked", booked_for="2027-01-08")  # marked on the page, without the laboratory's details
    assert run(tool, capsys, "draft", OID, "visit")[0] == 1
    put(tool)
    assert run(tool, capsys, *BOOK)[0] == 0
    code, out = run(tool, capsys, "draft", OID, "visit")
    assert code == 0 and "Friday 8 January" in out and "VL0000" not in out


def test_a_moved_visit_is_confirmed_again_under_a_new_yes(tool, capsys):
    put(tool)
    run(tool, capsys, *BOOK)
    ok = tool.render(tool.load_order(OID), "visit")["code"]
    run(tool, capsys, "send", OID, "visit", "--approved", ok)
    assert tool.unsent(tool.load_order(OID), "visit") == []
    run(tool, capsys, "booked", OID, "--lab-order", "VL0000", "--date", "2027-01-09", "--time", "8 to 9 am")
    assert tool.unsent(tool.load_order(OID), "visit") == ["email", "whatsapp"]
    assert run(tool, capsys, "send", OID, "visit", "--approved", ok)[0] == 1


def test_waiting_shows_why_keeps_its_date_and_ends_with_the_booking(tool, capsys):
    put(tool)
    run(tool, capsys, "waiting", OID, "wallet refused")
    since = tool.load_order(OID)["waiting"]["since"]
    run(tool, capsys, "waiting", OID, "support has been asked")
    assert tool.load_order(OID)["waiting"] == {"why": "support has been asked", "since": since}
    assert "WAITING" in run(tool, capsys)[1]
    run(tool, capsys, *BOOK)
    assert "waiting" not in tool.load_order(OID)


@pytest.mark.parametrize("bad", [
    ("--lab-order", " ", "--date", "2027-01-08", "--time", "7 to 8 am"),
    ("--lab-order", "V1", "--date", "2027-01-04", "--time", "7 to 8 am"),
    ("--lab-order", "V1", "--date", "8 Jan", "--time", "7 to 8 am"),
    ("--lab-order", "V1", "--date", "2027-01-08", "--time", "morning"),
])
def test_a_half_known_booking_is_refused(tool, capsys, bad):
    put(tool)
    assert run(tool, capsys, "booked", OID, *bad)[0] == 1
    assert tool.load_order(OID)["status"] == "paid"


@pytest.mark.parametrize("day,says", [("2027-01-08", "can be booked today"), ("2027-01-20", "opens on Wednesday 13 January"), ("2027-01-05", "no longer possible")])
def test_the_booking_sheet_checks_the_day(tool, day, says):
    o = put(tool)
    o["visit"]["preferred_date"] = day
    sheet = tool.booking_sheet(o, ON)
    assert says in sheet and "for each person" in sheet and "Book it without asking" in sheet and "Discount box EMPTY" in sheet
    assert "Aarogyam F Pro + Fasting Blood Sugar (FBS) + Urine routine" in sheet  # couples get the usual package


# ── steps, list, file ────────────────────────────────────────────────────────

def test_steps_go_one_at_a_time_as_in_the_app(tool, capsys):
    put(tool)
    assert run(tool, capsys, "step", OID, "collected", "--date", "2027-01-05")[0] == 1
    put(tool, status="booked", lab_order_id="V1", booked_for="2027-01-05", visit_time="7 to 8 am")
    assert run(tool, capsys, "step", OID, "collected")[0] == 1
    assert run(tool, capsys, "step", OID, "collected", "--date", "2027-01-05")[0] == 0
    assert "Sunday 10 January" in run(tool, capsys)[1]  # promised within 5 days
    assert run(tool, capsys, "step", OID, "results_in")[0] == 0
    assert run(tool, capsys, "step", OID, "report_sent")[0] == 0
    assert "No open" in run(tool, capsys)[1]
    ts = (WEB / "src" / "lib" / "fmdb" / "body-age-orders.ts").read_text()
    for to, frm in tool.STEP_FROM.items():
        assert re.search(rf'^  {frm}: \["{to}"', ts, re.M), (frm, to)


def test_saving_keeps_every_field_and_dates_stay_text(tool, capsys):
    before = put(tool)
    run(tool, capsys, "also", OID, "Asha.Work@example.com")
    after = yaml.load((tool.plans_root() / "body-age-orders" / f"{OID}.yaml").read_text(), Loader=tool._Loader)
    assert after == {**before, "other_emails": ["asha.work@example.com"]}
    text = (tool.plans_root() / "body-age-orders" / f"{OID}.yaml").read_text()
    assert "preferred_date: '2027-01-08'" in text and "paid_at: '2027-" in text  # quoted: the app reads strings
    assert run(tool, capsys, "also", OID, "asha@example.com")[1].startswith("Already known")


def test_show_never_prints_the_orders_key_and_survives_without_the_marketing_app(tool, capsys):
    put(tool)
    code, out = run(tool, capsys, "show", OID)
    assert code == 0 and "SECRET-KEY" not in out and "Not available" in out and "Nothing yet" in out


def test_marketing_history_is_signed_and_points_at_an_address_still_getting_sales_emails(tool, monkeypatch):
    monkeypatch.setenv("OCHRE_FUNNEL_REVENUE_URL", "https://x.test/api/webhooks/fm-coach-revenue")
    monkeypatch.setenv("FM_REVENUE_EXPORT_SECRET", "s")
    seen = []
    contact = {"name": "Asha Rao", "email": "asha.work@example.com", "source": "import", "since": "2026-01-01T00:00:00Z", "opted_out": False,
               "marked_as_buyer": False, "emails": {"sent": 3, "opened": 2, "clicked": []}, "interests": ["thyroid"], "workshops": 1}

    def opener(req, timeout):
        seen.append(req)
        return io.BytesIO(json.dumps({"contacts": [contact]}).encode())

    out = tool.render_history(*tool.marketing_history(put(tool), opener))
    assert seen[0].full_url == "https://x.test/api/webhooks/fm-coach-buyer" and "asha" not in seen[0].full_url
    assert seen[0].get_header("X-fm-coach-signature") and json.loads(seen[0].data)["emails"] == ["asha@example.com"]
    assert "NOT marked as a buyer" in out and "thyroid" in out


def test_a_bad_order_id_reads_nothing(tool, capsys):
    assert run(tool, capsys, "show", "../../etc/passwd")[0] == 1


# ── the report on WhatsApp ───────────────────────────────────────────────────

def pdf(pages: int) -> bytes:
    from pypdf import PdfWriter
    w, b = PdfWriter(), io.BytesIO()
    for _ in range(pages):
        w.add_blank_page(width=100, height=100)
    w.write(b)
    return b.getvalue()


def report(tool, two=True, sent="2099-01-12T05:00:00.000Z", test=False):
    d = tool.plans_root() / "clients" / "cl-950" / "files" / "body-age" / "BA-1"
    d.mkdir(parents=True, exist_ok=True)
    names = ["Asha.pdf", "Ravi.pdf", "Two.pdf"] if two else ["Asha.pdf"]
    for i, n in enumerate(names, 1):
        (d / n).write_bytes(pdf(i))
    meta = {"kind": "deeper", "two": True, "client_ids": ["cl-950", "cl-951"], "attachments": names} if two else {"kind": "deeper", "attachment": names[0]}
    (d / "report.json").write_text(json.dumps(meta))
    if sent:
        (d / "sent.json").write_text(json.dumps([{"sent_at": sent, "to": "asha@example.com", "test": test}]))
    return d


DONE = {"status": "report_sent", "collected_on": "2027-01-08", "report_on_whatsapp": True}


def test_the_report_message_is_the_one_shown_to_shivani(tool):
    assert tool.REPORT[1] == "Hi {{1}}, your {{2}} is attached. We have also emailed it to you.\n\nThe Ochre Tree"


def test_the_report_goes_once_as_one_file_after_her_yes(tool, capsys):
    from pypdf import PdfReader
    put(tool, **DONE)
    report(tool)
    assert "The report on WhatsApp" in run(tool, capsys)[1]
    code, out = run(tool, capsys, "draft", OID, "report")
    assert code == 0 and "+91 89765 63971" in out and "Asha.pdf, Ravi.pdf, Two.pdf" in out
    assert run(tool, capsys, "send", OID, "report", "--approved", "deadbeef")[0] == 1 and tool.wa == []
    ok = tool.render_report(tool.load_order(OID))["code"]
    assert run(tool, capsys, "send", OID, "report", "--approved", ok)[0] == 0
    sent = tool.wa[0]
    assert sent["phone"] == "+919820000000" and sent["templateName"] == "body_age_report_v1"
    assert sent["templateParams"] == ["Asha", "body age report for two"]
    assert len(PdfReader(io.BytesIO(base64.b64decode(sent["documentBase64"]))).pages) == 6
    assert tool.emails == [] and tool.records[0][0] == "cl-950"
    assert run(tool, capsys, "send", OID, "report", "--approved", ok)[0] == 1 and len(tool.wa) == 1
    assert "No open" in run(tool, capsys)[1]


def test_one_persons_report_goes_exactly_as_emailed(tool, capsys):
    put(tool, **DONE, people=[ASHA], client_ids=["cl-950"])
    d = report(tool, two=False)
    ok = tool.render_report(tool.load_order(OID))["code"]
    run(tool, capsys, "send", OID, "report", "--approved", ok)
    assert base64.b64decode(tool.wa[0]["documentBase64"]) == (d / "Asha.pdf").read_bytes()
    assert tool.wa[0]["documentFilename"] == "Asha.pdf" and tool.wa[0]["templateParams"][1] == "body age report"


@pytest.mark.parametrize("order,rep,says", [
    ({"report_on_whatsapp": False}, {}, "did not ask"),
    ({"test": True}, {}, "test order"),
    ({}, {"sent": None}, "not been emailed"),
    ({}, {"test": True}, "not been emailed"),  # a test copy to the coach is not a delivery
    ({}, {"sent": "2027-01-04T05:00:00.000Z"}, "not been emailed"),  # an earlier order's report
    ({}, {"sent": "2027-01-06T05:00:00.000Z", "rebuilt": True}, "built again"),
])
def test_reports_that_never_go(tool, capsys, order, rep, says):
    rebuilt = rep.pop("rebuilt", False)
    put(tool, **{**DONE, **order})
    d = report(tool, **rep)
    if rebuilt:
        at = datetime(2027, 1, 7, tzinfo=timezone.utc).timestamp()
        for f in d.glob("*.pdf"):
            os.utime(f, (at, at))
    code, out = run(tool, capsys, "send", OID, "report", "--approved", "00000000")
    assert code == 1 and says in out and tool.wa == []


def test_a_report_built_again_needs_a_new_yes(tool, capsys):
    put(tool, **DONE)
    d = report(tool)
    ok = tool.render_report(tool.load_order(OID))["code"]
    (d / "Asha.pdf").write_bytes(pdf(5))
    assert run(tool, capsys, "send", OID, "report", "--approved", ok)[0] == 1 and tool.wa == []


def test_the_report_waits_for_its_template(tool, capsys, monkeypatch):
    put(tool, **DONE)
    report(tool)
    monkeypatch.setattr(tool, "template_approved", lambda n: False)
    ok = tool.render_report(tool.load_order(OID))["code"]
    assert "WAITING" in run(tool, capsys, "send", OID, "report", "--approved", ok)[1]
    assert tool.wa == [] and not tool.load_order(OID).get("messages")


# ── the autopilot (15 Dec 2026): wallet, to-do list, results ─────────────────

def test_autopilot_lists_the_booking_and_the_wallet_it_needs(tool, capsys):
    put(tool)
    code, out = run(tool, capsys, "autopilot")
    assert code == 0 and "**Book**" in out and "₹14,518" in out and "Book it without asking" in out


def test_wallet_short_is_recorded_once_and_cleared(tool, capsys):
    put(tool)
    run(tool, capsys, "wallet", OID, "--short", "2108")
    assert tool.load_order(OID)["wallet_short"]["inr"] == 2108
    run(tool, capsys, "wallet", OID, "--short", "0")
    assert "wallet_short" not in tool.load_order(OID)
    tool.patch_order(OID, status="booked")
    code, out = run(tool, capsys, "wallet", OID, "--short", "5")
    assert code == 1 and "Not done" in out


def test_autopilot_asks_for_reports_once_the_visit_is_past(tool, capsys):
    put(tool, status="booked", lab_order_id="VL0000AA", booked_for="2027-01-04", visit_time="7 to 8 am")
    _, out = run(tool, capsys, "autopilot")
    assert "**Fetch the reports**" in out and "never an interim one" in out


def _person(tool, cid, who):
    d = tool.plans_root() / "prospects" / cid
    d.mkdir(parents=True)
    (d / "client.yaml").write_text(yaml.safe_dump({"client_id": cid, "display_name": who["full_name"], "health_snapshots": []}))
    return d


def test_results_go_on_the_right_record_and_move_the_order(tool, capsys, tmp_path, monkeypatch):
    put(tool, status="booked", lab_order_id="VL0000AA", booked_for="2027-01-04", visit_time="7 to 8 am")
    dirs = [_person(tool, "cl-950", ASHA), _person(tool, "cl-951", RAVI)]
    reads = {
        "ravi.pdf": {"name": "RAVI RAO", "age": 48, "sex": "M", "collected": "2027-01-04", "complete": True,
                     "labs": [{"test_name": "HEMOGLOBIN", "value": "14", "unit": "g/dL", "reference_range": "13-17"}]},
        "asha.pdf": {"name": "ASHA RAO", "age": 46, "sex": "F", "collected": "2027-01-04", "complete": True,
                     "labs": [{"test_name": "HEMOGLOBIN", "value": "12.5", "unit": "g/dL", "reference_range": "12-15"}]},
        "interim.pdf": {"name": "ASHA RAO", "age": 46, "sex": "F", "collected": "2027-01-04", "complete": False, "labs": []},
    }
    import fmdb.assess.thyrocare_pdf as tp
    monkeypatch.setattr(tp, "read", lambda p: reads[Path(p).name])
    for n in reads:
        (tmp_path / n).write_bytes(b"%PDF-1.4")
    code, out = run(tool, capsys, "results", OID, str(tmp_path / "interim.pdf"))
    assert code == 1 and "interim" in out
    code, out = run(tool, capsys, "results", OID, str(tmp_path / "ravi.pdf"))
    assert code == 0 and "Still waiting" in out and tool.load_order(OID)["status"] == "booked"
    code, out = run(tool, capsys, "results", OID, str(tmp_path / "asha.pdf"), str(tmp_path / "ravi.pdf"))
    assert code == 0, out
    asha = yaml.safe_load((dirs[0] / "client.yaml").read_text())
    ravi = yaml.safe_load((dirs[1] / "client.yaml").read_text())
    assert asha["health_snapshots"][0]["lab_values"][0]["value"] == "12.5"
    assert len(ravi["health_snapshots"]) == 1 and ravi["health_snapshots"][0]["lab_values"][0]["value"] == "14"  # run twice, kept once
    assert (dirs[0] / "files" / "2027-01-04-thyrocare-body-age.pdf").exists()
    o = tool.load_order(OID)
    assert o["status"] == "results_in" and o["collected_on"] == "2027-01-04"


def test_results_refuse_a_report_that_fits_nobody(tool, capsys, tmp_path, monkeypatch):
    put(tool, status="booked", lab_order_id="VL0000AA", booked_for="2027-01-04", visit_time="7 to 8 am")
    import fmdb.assess.thyrocare_pdf as tp
    monkeypatch.setattr(tp, "read", lambda p: {"name": "MEERA SHAH", "age": 40, "sex": "F", "collected": "2027-01-04",
                                               "complete": True, "labs": [{"test_name": "X", "value": "1"}]})
    (tmp_path / "x.pdf").write_bytes(b"%PDF")
    code, out = run(tool, capsys, "results", OID, str(tmp_path / "x.pdf"))
    assert code == 1 and "does not clearly belong" in out


def test_auto_send_sends_welcome_then_visit_once_and_never_the_report(tool, capsys):
    """Her standing yes (15 Dec 2026) covers the welcome and the visit confirmation only, in their pinned wording."""
    put(tool)
    code, out = run(tool, capsys, "auto-send")
    sent = json.loads(out)["sent"]
    assert code == 0 and len(sent) == 1 and "welcome" in sent[0] and len(tool.emails) == 1 and len(tool.wa) == 1
    assert json.loads(run(tool, capsys, "auto-send")[1])["sent"] == []  # never twice
    run(tool, capsys, *BOOK)
    sent = json.loads(run(tool, capsys, "auto-send")[1])["sent"]
    assert len(sent) == 1 and "visit" in sent[0] and len(tool.emails) == 2
    assert json.loads(run(tool, capsys, "auto-send")[1])["sent"] == []
    tool.patch_order(OID, status="results_in")
    assert json.loads(run(tool, capsys, "auto-send")[1])["sent"] == [] and len(tool.emails) == 2


def test_auto_send_skips_test_orders_and_orders_without_records(tool, capsys):
    put(tool, test=True)
    assert json.loads(run(tool, capsys, "auto-send")[1])["sent"] == []
    put(tool, client_ids=[])
    assert json.loads(run(tool, capsys, "auto-send")[1])["sent"] == [] and tool.emails == []


# ── after the report: the two reminders, each for her yes (17 Dec 2026) ─────

def _sent_report(tool, monkeypatch, *, offered=("Asha", "Ravi"), prospect=True, **over):
    for cid, who in (("cl-950", ASHA), ("cl-951", RAVI)):
        _person(tool, cid, who)
    rep = {"report_no": "BA-D-950", "kind": "deeper", "sample_date": "2027-01-08", "next_test": "2027-05-08",
           "session_offered_to": list(offered), "book_urls": [f"https://intake.theochretree.com/foundation/{n}" for n in offered],
           "people": [{"credit_until": "2027-01-23"}, {"credit_until": "2027-01-23"}]}
    d = tool.plans_root() / "prospects" / "cl-950" / "files" / "body-age" / "BA-D-950"
    d.mkdir(parents=True)
    (d / "report.json").write_text(json.dumps(rep))
    monkeypatch.setattr(tool, "still_a_prospect", lambda cid, on: prospect)
    return put(tool, **{"status": "report_sent", "report_built": {"report_no": "BA-D-950", "ready": True, "blockers": [], "soon": []}, **over})


def test_the_credit_reminder_is_due_only_in_its_last_week(tool, monkeypatch):
    o = _sent_report(tool, monkeypatch)
    assert tool.due_followups(o, date(2027, 1, 15)) == []
    assert tool.due_followups(o, date(2027, 1, 16)) == ["credit"]
    assert tool.due_followups(o, date(2027, 1, 23)) == ["credit"]
    assert tool.due_followups(o, date(2027, 1, 24)) == []


def test_the_credit_reminder_names_each_persons_price_and_own_link(tool, monkeypatch):
    o = _sent_report(tool, monkeypatch)
    m = tool.render_followup(o, "credit", date(2027, 1, 20))
    assert "offered you and Ravi a Foundation session, online" in m["body"]
    assert "- Asha: ₹2,000, then ₹12,000. Book here: https://intake.theochretree.com/foundation/Asha" in m["body"]
    assert "- Ravi: ₹2,000, then ₹12,000. Book here: https://intake.theochretree.com/foundation/Ravi" in m["body"]
    assert "23 January 2027" in m["subject"] and m["email_to"] == ASHA["email"]


def test_the_retest_reminder_window_and_link(tool, monkeypatch):
    o = _sent_report(tool, monkeypatch)
    assert "retest" not in tool.due_followups(o, date(2027, 4, 23))
    assert "retest" in tool.due_followups(o, date(2027, 4, 24))
    assert "retest" in tool.due_followups(o, date(2027, 6, 7))
    assert "retest" not in tool.due_followups(o, date(2027, 6, 8))
    m = tool.render_followup(o, "retest", date(2027, 5, 1))
    assert "https://intake.theochretree.com/order/body-age?two=1" in m["body"] and "8 January 2027" in m["body"]


def test_a_buyer_who_signs_as_a_doctor_is_greeted_dear_dr(tool, monkeypatch):
    o = _sent_report(tool, monkeypatch)
    assert tool.render_followup(o, "retest", date(2027, 5, 1))["body"].startswith("Hi Asha,\n\n")
    o["people"][0]["title"] = "Dr"
    for kind, on in (("credit", date(2027, 1, 20)), ("retest", date(2027, 5, 1))):
        assert tool.render_followup(o, kind, on)["body"].startswith("Dear Dr Asha,\n\n")

def test_reminder_words_keep_her_rules(tool, monkeypatch):
    o = _sent_report(tool, monkeypatch)
    words = json.dumps([tool.render_followup(o, "credit", date(2027, 1, 20)), tool.render_followup(o, "retest", date(2027, 5, 1))])
    words = re.sub(r"https://\S+", "", words)  # a link may carry a query; the words may not ask anything
    for banned in (r"\?", r"thyrocare", r"\bfree\b", r"urgent", r"hurry", r"last chance", r"shivani", "—", r"midlife"):
        assert not re.search(banned, words, re.I), banned


@pytest.mark.parametrize("why, over, prospect", [
    ("no longer a prospect", {}, False),
    ("not sent yet", {"status": "results_in"}, True),
    ("test order", {"test": True}, True),
])
def test_no_reminder_for_a_client_an_unsent_report_or_a_test(tool, monkeypatch, why, over, prospect):
    o = _sent_report(tool, monkeypatch, prospect=prospect, **over)
    assert tool.due_followups(o, date(2027, 1, 20)) == [], why


def test_a_reminder_goes_once_after_her_yes(tool, capsys, monkeypatch):
    _sent_report(tool, monkeypatch)
    monkeypatch.setattr(tool, "today", lambda: date(2027, 1, 20))
    code, out = run(tool, capsys, "draft", OID, "credit")
    yes = re.search(r"Approval code: ([0-9a-f]{8})", out).group(1)
    assert run(tool, capsys, "send", OID, "credit", "--approved", "00000000")[0] == 1 and not tool.emails
    assert "Email sent to asha@example.com" in run(tool, capsys, "send", OID, "credit", "--approved", yes)[1]
    assert run(tool, capsys, "send", OID, "credit", "--approved", yes)[0] == 1 and len(tool.emails) == 1
    assert tool.due_followups(tool.load_order(OID), date(2027, 1, 20)) == []
    assert json.loads(run(tool, capsys, "followups")[1])["due"] == []


def test_a_real_lifecycle_check_sees_a_prospect_and_an_opt_out(tool):
    _person(tool, "cl-950", ASHA)
    assert tool.still_a_prospect("cl-950", ON) is True
    f = tool.plans_root() / "prospects" / "cl-950" / "client.yaml"
    f.write_text(yaml.safe_dump({"client_id": "cl-950", "display_name": "Asha Rao", "marketing_opt_out": True}))
    assert tool.still_a_prospect("cl-950", ON) is False
