"""Read a Thyrocare report PDF into `lab_values`, the way a person's record stores them. $0: no model call.

Thyrocare's report (the one the partner portal and the "Reports for your Thyrocare order" email link to) is a
machine-made PDF, so its text comes out clean with `pdftotext -layout` (poppler, on the Mac). Each result page
has a "TEST NAME" header, then either

  a table row      NAME   TECHNOLOGY   VALUE   UNITS   RANGE        (lipids, kidney, liver, metals, urine)
  or a block       NAME   TECHNOLOGY   VALUE   UNITS                (vitamins, hormones, iron)
                   Bio. Ref. Interval. :
                   Male : 65 - 175 / Female : 50 - 170 / Normal: 197-771 ...

Columns are separated by two or more spaces. The summary pages at the front ("Report Availability Summary",
"Tests Outside Reference Range") repeat results and are skipped. A block's range is chosen for the person's sex
when the laboratory prints one per sex; a range with bands (vitamin D, HbA1c) keeps the healthy band.

`read(pdf)` returns {"name", "age", "sex", "collected" (YYYY-MM-DD), "complete" (bool), "labs": [...]}. A partial
report (Thyrocare emails interim copies while tests are processing) has complete False: the caller must not build
a report from it.
"""
from __future__ import annotations

import re
import subprocess
from datetime import datetime
from pathlib import Path
from typing import Optional

MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()
SKIP_PAGE = re.compile(r"Report Availability Summary|Tests Outside Reference Range")
HEADER = re.compile(r"^\s*TEST NAME\s{2,}")
STOP = re.compile(r"^\s*(Method|Clinical|Specification|Comments?|Please correlate|Note|Interpretation|Alert|Reference|"
                  r"Disclaimer|Scan QR|Dr |Tests Done|Page|Processed At|Sample Type|~~|\*)", re.I)
VALUE = re.compile(r"^(?:[<>]=?\s?)?-?\d+(?:\.\d+)?$|^(?:ABSENT|PRESENT|NIL|NEGATIVE|POSITIVE|NORMAL|TRACE|"
                   r"PALE YELLOW|YELLOW|STRAW|CLEAR|TURBID|SLIGHTLY TURBID|NOT DETECTED|DETECTED)$", re.I)
NUM_RANGE = re.compile(r"(?:[<>]\s?=?\s?\d+(?:\.\d+)?|≥\s?\d+(?:\.\d+)?|\d+(?:\.\d+)?\s?(?:-|to)\s?\d+(?:\.\d+)?)")
BAND = re.compile(r"^\s*(?:(<=|>=|<|>)\s*(\d+)|(\d+)\s*-\s*(\d+))")
REF_HEAD = re.compile(r"^\s*(Bio\. Ref\. Interval|Reference Range)", re.I)
MALE = re.compile(r"^\s*(male|males|men)\b", re.I)
FEMALE = re.compile(r"^\s*(female|females|women)\b", re.I)


def pdf_text(pdf: Path) -> str:
    return subprocess.run(["pdftotext", "-layout", str(pdf), "-"], capture_output=True, text=True, check=True).stdout


def _clean_range(s: str) -> str:
    s = re.sub(r"(?i)\b(adults?|normal|men|women|males?|females?|non-pregnant|upright)\s*:?", "", s)
    s = re.sub(r"(?i)\s*(ng|pg|µg|ug|mg|mmol|nmol|iu|u|au|µiu|miu)/(ml|dl|l)\b", "", s)
    s = s.replace("–", "-").replace("≥", ">=").replace(" to ", "-").strip(" :-").strip()
    s = re.sub(r"\s*-\s*", "-", s)
    s = re.sub(r"(\d+(?:\.\d+)?):1\b", r"\1", s)  # "9:1-23:1" is a ratio range: 9-23
    s = re.sub(r"([<>])\s*=\s*", r"\1=", s)
    s = re.sub(r"([<>]=?)\s+", r"\1", s)
    return s


def _age_table(lines: list[str], sex: Optional[str], age: Optional[int]) -> Optional[str]:
    """A range printed per age band (and sometimes per sex column): the row for this person, or "" when unclear."""
    if any(re.search(r"\d\s*Yrs\s*:", l) for l in lines):  # "Male" / "19-55 Yrs : 1.00 - 28.28"
        if age is None:
            return ""
        section = None
        for l in lines:
            t = l.strip()
            if re.fullmatch(r"(?i)(fe)?males?|men|women", t):
                section = "F" if t.lower().startswith(("fe", "wo")) else "M"
                continue
            m = BAND.match(t)
            if not m or "Yrs" not in t or (section and section != sex):
                continue
            op, n, lo, hi = m.groups()
            if (lo is not None and int(lo) <= age <= int(hi)) or (op is not None and {
                    "<=": age <= int(n), ">=": age >= int(n), "<": age < int(n), ">": age > int(n)}[op]):
                r = NUM_RANGE.search(t.split(":", 1)[-1])
                return _clean_range(r.group(0)) if r else ""
        return ""
    head = next((i for i, l in enumerate(lines) if re.search(r"Age \(Years\)", l)), None)
    if head is None:
        return None
    if age is None:
        return ""
    cols: list[tuple[int, str]] = []
    for i in (head, head + 1):
        if i < len(lines):
            cols += [(m.start(), m.group(1)[0].upper()) for m in re.finditer(r"\b(Females?|Males?)\b", lines[i])]
    if cols and sex not in {c for _, c in cols}:
        return ""
    for l in lines[head + 1:]:
        if re.match(r"^\s*(Females?|Males?)\s*:", l) and cols:
            break
        m = BAND.match(l) or (re.match(r"^\s*Adults?\b", l) if age >= 18 else None)
        if not m:
            continue
        op, n, lo, hi = m.groups() if m.re is BAND else (None, None, None, None)
        inside = m.re is not BAND or (lo is not None and int(lo) <= age <= int(hi)) or (op is not None and {
            "<=": age <= int(n or 0), ">=": age >= int(n or 0), "<": age < int(n or 0), ">": age > int(n or 0)}[op])
        if not inside:
            continue
        found = [(r.start() + m.end(), r.group(0)) for r in NUM_RANGE.finditer(l[m.end():])]
        if not found:
            return ""
        if not cols or len({c for _, c in cols}) == 1:
            return _clean_range(found[0][1])
        mine = [p for p, c in cols if c == sex][0]
        others = [p for p, c in cols if c != sex]
        pick = [r for p, r in found if abs(p - mine) <= min((abs(p - o) for o in others), default=10**6)]
        return _clean_range(pick[0]) if pick else ""
    return ""


def _pick_range(lines: list[str], sex: Optional[str], age: Optional[int] = None) -> str:
    """The healthy range from a block's "Bio. Ref. Interval." lines."""
    aged = _age_table(lines, sex, age)
    if aged is not None:
        return aged
    text = [l.strip() for l in lines if l.strip()]
    heads = [i for i, t in enumerate(text) if re.fullmatch(r"(?i)(fe)?males?|men|women", t)]
    if heads and sex:  # "MALES" / "ADULT : 27 - 199" / "FEMALES" / ...: read only this person's part
        mine = [i for i in heads if (text[i].lower().startswith(("fe", "wo"))) == (sex == "F")]
        if mine:
            nxt = [i for i in heads if i > mine[0]]
            text = text[mine[0] + 1: nxt[0] if nxt else len(text)]
        else:  # "Males 10 - 57" on one line, then a bare "Females" heading: stop before the other sex
            text = text[:heads[0]]
        adult = next((t for t in text if re.match(r"(?i)adults?\b", t) and NUM_RANGE.search(t)), None)
        if adult and (age or 99) >= 18:
            return _clean_range(NUM_RANGE.search(adult.split(":", 1)[-1]).group(0))
    if not text:
        return ""
    if sex in ("M", "F"):  # "Male: 225 - 535 µg/dl  Female: 215 - 535 µg/dl", on one line or two
        word = r"(?:females?|women)" if sex == "F" else r"(?:males?|men)"
        for l in text:
            m = re.search(r"(?i)\b" + word + r"\b\s*(?:\([^)]*\))?\s*:?\s*(" + NUM_RANGE.pattern + ")", l)
            if m:
                return _clean_range(m.group(1))
    joined = " | ".join(text)
    suff = re.search(r"Sufficiency\s*:\s*>=?\s*(\d+(?:\.\d+)?)", joined, re.I)
    tox = re.search(r"Toxicity\s*:\s*>\s*(\d+(?:\.\d+)?)", joined, re.I)
    if suff and tox:
        return f"{suff.group(1)}-{tox.group(1)}"
    for key in (r"\bNormal\b", r"\bNegative\b", r"Low Risk", r"Good Control", r"\bUpright\b", r"\bAdults?\b"):
        for l in text:
            for seg in re.split(r"\s{3,}", l):  # two printed columns on one line
                m = re.search(key, seg, re.I)
                below = re.match(r"(?i)below\s+(\d+(?:\.\d+)?)", seg)
                if m and below:  # "Below 5.7% : Normal"
                    return "<" + below.group(1)
                if not (m and NUM_RANGE.search(seg)):
                    continue
                before, after = seg[:m.start()], seg[m.end():]
                found = NUM_RANGE.search(after) or NUM_RANGE.search(before)
                return _clean_range(found.group(0))
    for l in text:
        if NUM_RANGE.search(l) and not re.search(r"(?i)trimester|phase|deficien|insufficien|diabet|control|risk|decrease|positive|optimal|borderline|high", l):
            return _clean_range(NUM_RANGE.search(l).group(0))
    return ""


def _title(name: str) -> str:
    return re.sub(r"\s+", " ", name).strip()


def _row(cols: list[str]) -> Optional[tuple[str, str, str, str]]:
    """(name, value, unit, range) from one split line, or None when it is not a result."""
    if len(cols) < 3:
        return None
    name = cols[0]
    # value is the first column after the name and the method that looks like a result
    for i in range(1, len(cols)):
        if VALUE.match(cols[i].replace(" ", "") if cols[i].startswith(("<", ">")) else cols[i]):
            if i == 1 and len(cols) >= 4 and VALUE.match(cols[2]):
                continue  # a method that happens to look like a value
            rest = cols[i + 1:]
            unit, rng = "", ""
            if rest:
                unit = rest[0]
                if len(rest) > 1:
                    rng = rest[1]
                else:  # "µIU/mL 0.55-4.78": unit and range on one column
                    m = re.match(r"^(\S+)\s+([<>]?=?\s?\d.*)$", unit)
                    if m:
                        unit, rng = m.group(1), m.group(2)
            if unit in ("-", "") and not rng and NUM_RANGE.fullmatch(unit or "x"):
                unit, rng = "", unit
            value = re.sub(r"^([<>]=?)\s+", r"\1", cols[i])
            return name, value, "" if unit == "-" else unit, _clean_range(rng) if rng not in ("-",) else ""
    return None


def _date(s: str) -> Optional[str]:
    m = re.search(r"(\d{1,2}) (\w{3}),? (\d{4})", s)
    if not m or m.group(2)[:3].title() not in MONTHS:
        return None
    return datetime(int(m.group(3)), MONTHS.index(m.group(2)[:3].title()) + 1, int(m.group(1))).date().isoformat()


def _flagged(pages: list[str]) -> dict[str, str]:
    """The range Thyrocare itself used to flag a result, from its "Tests Outside Reference Range" page."""
    out: dict[str, str] = {}
    for page in pages:
        if "Tests Outside Reference Range" not in page:
            continue
        for line in page.splitlines():
            cols = [c for c in re.split(r"\s{2,}", line.strip()) if c]
            if len(cols) >= 4 and VALUE.match(cols[1].replace(" ", "")) and NUM_RANGE.search(cols[-1]):
                out[cols[0].upper()] = _clean_range(cols[-1])
    return out


def _block_range(lines: list[str], j: int, sex: Optional[str], age: Optional[int]) -> str:
    """The range under a result printed as a block: the lines after "Bio. Ref. Interval." up to the next result."""
    first = lines[j].split(":", 1)[-1].strip(" :-") if ":" in lines[j] else ""
    band = [first] if first else []
    k = j + 1
    while k < len(lines) and k - j < 30:
        l = lines[k]
        if STOP.match(l) or HEADER.match(l):
            break
        cols = [c for c in re.split(r"\s{2,}", l.strip()) if c]
        if _result_cols(cols):
            break
        band.append(l)
        k += 1
    return _pick_range(band, sex, age)


def _result_cols(cols: list[str]) -> Optional[tuple[str, str, str, str]]:
    """A result line has a name, a method and then the value: a band row ("18 - 30  45 - 380") has no method."""
    got = _row(cols)
    if not got or len(cols) < 3 or re.match(r"^\s*([<>]|\d+\s*-\s*\d+\s*(Yrs)?$)", cols[0]):
        return None
    vi = next(i for i in range(1, len(cols)) if cols[i] == got[1] or re.sub(r"^([<>]=?)\s+", r"\1", cols[i]) == got[1])
    return got if vi >= 2 else None


def parse(text: str) -> dict:
    pages = text.split("\f")
    head = re.search(r"Patient Name\s*:\s*(.+?)\((\d+)Y/([MF])\)", text)
    collected = re.search(r"Sample Collected on \(SCT\)\s*:\s*([^\n]+)", text)
    out = {
        "name": _title(head.group(1)) if head else "",
        "age": int(head.group(2)) if head else None,
        "sex": head.group(3) if head else None,
        "collected": _date(collected.group(1)) if collected else None,
        "complete": bool(re.search(r"Report Status\s*:\s*Complete Report", text)),
        "labs": [],
    }
    flagged = _flagged(pages)
    seen: set[str] = set()
    for page in pages:
        if SKIP_PAGE.search(page):
            continue
        lines = page.splitlines()
        started = False
        urine = False
        for i, line in enumerate(lines):
            if re.match(r"(?i)^\s*(complete urinogram|routine urine|urine analysis|urine routine)", line):
                urine = True  # "PH", "COLOUR" on this page are urine results
            if HEADER.match(line):
                started = True
                continue
            if re.match(r"^\s*Please correlate", line):
                started = False  # a table ends here; what follows is the laboratory's explanation
                continue
            if not started or not line.strip() or STOP.match(line):
                continue
            got = _result_cols([c for c in re.split(r"\s{2,}", line.strip()) if c])
            if not got:
                continue
            name, value, unit, rng = got
            if not rng:
                j = i + 1
                while j < len(lines) and j - i < 8 and not lines[j].strip() or (j < len(lines) and re.match(r"^\s*\(", lines[j])):
                    j += 1
                if j < len(lines) and REF_HEAD.match(lines[j]):
                    rng = _block_range(lines, j, out["sex"], out["age"])
            rng = flagged.get(name.upper(), rng)
            if not NUM_RANGE.search(rng) and not re.fullmatch(r"[A-Za-z ]+", rng):
                rng = ""  # "*Refer Note below"
            if name.upper() in seen:
                continue
            seen.add(name.upper())
            lab = {"test_name": name, "value": value, "unit": unit, "reference_range": rng, "date_drawn": out["collected"]}
            if urine:
                lab["specimen"] = "urine"
            out["labs"].append(lab)
    return out


def read(pdf: Path) -> dict:
    return parse(pdf_text(pdf))
