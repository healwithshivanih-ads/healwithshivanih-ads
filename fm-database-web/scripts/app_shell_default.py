"""New clients get the new client-app front (`app_shell: v2`) by default.

The coach's decision, 6 Dec 2026: "we will use the new app design for all new
clients going forward". Clients already in care keep the app they know; only
someone becoming a client from now on starts on the new front.

"Becoming a client" is taken at ONE point: the publish of their FIRST plan
(plan-lifecycle.py, action "publish"). At that moment, if the client record
has no design chosen (`app_shell` absent, null or empty), it is set to "v2".

Never changed:
  - an explicit value, whatever it is ("v2", or "classic" to keep a client on
    today's app);
  - a client who already has a plan in published/, superseded/ or graduated/
    (an existing client), or whose new plan continues an earlier one
    (`supersedes` set).

The edit touches only the one `app_shell:` line of client.yaml (or appends it),
so the rest of the record is written back byte for byte.

Never raises: a publish must not fail because this could not run. The reason
is returned for the caller's log.
"""
from __future__ import annotations

import re
from pathlib import Path

NEW_CLIENT_SHELL = "v2"

# Buckets that hold a plan a client has actually been on.
_LIVE_BUCKETS = ("published", "superseded", "graduated")

_APP_SHELL_LINE = re.compile(r"^app_shell:[ \t]*(.*?)[ \t]*$", re.MULTILINE)
_UNSET = {"", "null", "~", "''", '""'}


def _has_earlier_plan(root: Path, client_id: str, slug: str) -> bool:
    for bucket in _LIVE_BUCKETS:
        d = root / bucket
        if not d.is_dir():
            continue
        for f in d.glob(f"*-{client_id}-v*.yaml"):
            # Plan files are <slug>-v<N>.yaml; this plan's own file does not count.
            if f.name.startswith(f"{slug}-v"):
                continue
            return True
    return False


def default_app_shell_on_first_publish(
    root: Path, client_id: str, slug: str, supersedes: str | None
) -> dict:
    """Returns {"set": bool, "reason": str}."""
    try:
        if not client_id:
            return {"set": False, "reason": "no_client_id"}
        if supersedes and str(supersedes).strip():
            return {"set": False, "reason": "continues_earlier_plan"}
        if _has_earlier_plan(root, client_id, slug):
            return {"set": False, "reason": "existing_client"}
        path = root / "clients" / client_id / "client.yaml"
        if not path.is_file():
            return {"set": False, "reason": "no_client_record"}
        text = path.read_text(encoding="utf-8")
        m = _APP_SHELL_LINE.search(text)
        if m:
            if m.group(1) not in _UNSET:
                return {"set": False, "reason": "already_chosen"}
            new_text = text[: m.start()] + f"app_shell: {NEW_CLIENT_SHELL}" + text[m.end():]
        else:
            sep = "" if text.endswith("\n") or not text else "\n"
            new_text = text + sep + f"app_shell: {NEW_CLIENT_SHELL}\n"
        path.write_text(new_text, encoding="utf-8")
        return {"set": True, "reason": "first_plan"}
    except Exception as e:  # noqa: BLE001 — the publish already happened
        return {"set": False, "reason": f"failed: {type(e).__name__}: {e}"}
