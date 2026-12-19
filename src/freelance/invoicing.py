"""Monthly invoices: build one invoice per billable contract from last month's hours, with its email draft.

The browser asks for generation with its own local date (``today``), so "last month" is the user's last month,
not the container's. Generation is idempotent: a contract already invoiced for a month is skipped.
"""

import calendar
import json
import math
import re
import sqlite3
from datetime import date, datetime, timedelta
from typing import Any

from freelance.errors import InvoiceError
from freelance.store import Store


def month_bounds(year: int, month: int) -> tuple[date, date]:
    return date(year, month, 1), date(year, month, calendar.monthrange(year, month)[1])


def previous_month(today: date) -> tuple[date, date]:
    first_this_month = today.replace(day=1)
    last_prev = first_this_month - timedelta(days=1)
    return month_bounds(last_prev.year, last_prev.month)


def entry_hours(start: str, end: str | None, round_minutes: int) -> float:
    if not end:
        return 0.0
    seconds = (datetime.fromisoformat(end) - datetime.fromisoformat(start)).total_seconds()
    minutes = max(seconds, 0) / 60
    if round_minutes:
        minutes = math.ceil(minutes / round_minutes - 1e-9) * round_minutes
    return round(minutes / 60, 4)


def next_number(db: sqlite3.Connection, client_id: int, prefix: str) -> str:
    """First three letters of the company, then a running number for that client: ACM-001, ACM-002."""
    numbers = [row[0] for row in db.execute("SELECT number FROM invoices WHERE client_id = ?", (client_id,))]
    highest = 0
    for number in numbers:
        tail = number.rsplit("-", 1)[-1]
        if tail.isdigit():
            highest = max(highest, int(tail))
    return f"{prefix}-{highest + 1:03d}"


def money(amount: float, currency: str) -> str:
    symbol = {"USD": "$", "CAD": "$", "EUR": "€", "GBP": "£"}.get(currency, "")
    return f"{symbol}{amount:,.2f}"


def item_text(contract: dict[str, Any]) -> tuple[str, str]:
    """What the invoice says you did: the contract's item title and description, or its name when no title is set."""
    return (contract.get("item_title") or "").strip() or contract["name"], (contract.get("item_description") or "").strip()


def build_lines(entries: list[dict[str, Any]], contract: dict[str, Any], settings: dict[str, Any]) -> tuple[list[dict[str, Any]], float]:
    """Invoice lines for one contract's month of entries. Returns (lines, billed hours)."""
    round_minutes = int(settings.get("round_minutes") or 0)
    rate = float(contract["rate"] or 0)
    hours_as = settings.get("hours_as", "task")
    total_hours = sum(entry_hours(e["start"], e["end"], round_minutes) for e in entries)
    title, details = item_text(contract)
    if contract["rate_type"] == "monthly":
        return [{"description": title, "details": details, "hours": None, "rate": None, "amount": round(rate, 2)}], total_hours
    lines: list[dict[str, Any]] = []
    if hours_as == "entry":
        for e in sorted(entries, key=lambda e: e["start"]):
            h = entry_hours(e["start"], e["end"], round_minutes)
            label = f"{e['start'][:10]}  {e['description'] or title}"
            lines.append({"description": label, "hours": round(h, 2), "rate": rate, "amount": round(h * rate, 2)})
    elif hours_as == "contract":
        lines.append({"description": title, "details": details, "hours": round(total_hours, 2), "rate": rate, "amount": round(total_hours * rate, 2)})
    else:
        grouped: dict[str, float] = {}
        for e in entries:
            key = (e["description"] or title).strip()
            grouped[key] = grouped.get(key, 0) + entry_hours(e["start"], e["end"], round_minutes)
        for key, h in sorted(grouped.items(), key=lambda kv: -kv[1]):
            lines.append({"description": key, "hours": round(h, 2), "rate": rate, "amount": round(h * rate, 2)})
    return lines, total_hours


def fill_placeholders(template: str, values: dict[str, str]) -> str:
    """Fill {number} and {month}, read loosely: any braced word naming one ({Invoice month}, {Number}) counts."""
    def fill(match: re.Match[str]) -> str:
        words = match.group(1).lower()
        return next((value for key, value in values.items() if key in words), match.group(0))
    return re.sub(r"\{([^{}]*)\}", fill, template)


def email_draft(invoice: dict[str, Any], client: dict[str, Any], contract: dict[str, Any], settings: dict[str, Any]) -> tuple[str, str]:
    # A blank invoice has no work dates: its month is the month it is issued, and the email names no period.
    has_period = bool(invoice.get("period_start") and invoice.get("period_end"))
    month = datetime.fromisoformat(invoice["period_start"] if has_period else invoice["issued_date"]).strftime("%b %Y")
    subject = fill_placeholders(settings.get("email_subject") or "Invoice {number} for {month}", {"number": invoice["number"], "month": month})
    period = ""
    if has_period:
        start, end = datetime.fromisoformat(invoice["period_start"]), datetime.fromisoformat(invoice["period_end"])
        period = " for " + (start.strftime("%b %-d") + ("" if start.year == end.year else start.strftime(", %Y"))) + " - " + end.strftime("%b %-d, %Y")
    signoff = settings.get("email_signoff") or "Thanks,"
    # A one-line sign-off ("Thanks,") gets your first name under it; one you wrote out in full is used as written.
    name = (settings.get("your_name") or "").split(" ")[0] if "\n" not in signoff.strip() else ""
    body = (
        "Hello,\n\n"
        f"Attached is my invoice {invoice['number']}{period}. Let me know if you have any questions.\n\n"
        f"{signoff}\n{name}".rstrip()
    )
    return subject, body


def draft_for(db: sqlite3.Connection, store: Store, contract: dict[str, Any], period: tuple[date, date], today: date, manual: bool = False) -> dict[str, Any] | None:
    """An unsaved invoice for one contract and period, or None when there is nothing to bill.

    ``manual`` is an invoice you asked for yourself: it ignores the contract's dates, and a fixed-price
    contract bills its whole price as one line."""
    settings = store.get_settings()
    client = dict(db.execute("SELECT * FROM clients WHERE id = ?", (contract["client_id"],)).fetchone())
    start, end = period
    if not manual and contract["start_date"] and contract["start_date"] > end.isoformat():
        return None
    if not manual and contract["end_date"] and contract["end_date"] < start.isoformat():
        return None
    if contract["rate_type"] == "fixed" and not manual:
        return None
    entries = store.rows(db.execute(
        "SELECT * FROM time_entries WHERE contract_id = ? AND end IS NOT NULL AND start >= ? AND start < ?",
        (contract["id"], start.isoformat(), (end + timedelta(days=1)).isoformat()),
    ))
    if contract["rate_type"] == "hourly" and not entries:
        return None
    lines: list[dict[str, Any]]
    if contract["rate_type"] == "fixed":
        title, details = item_text(contract)
        lines = [{"description": title, "details": details, "hours": None, "rate": None, "amount": round(float(contract["rate"] or 0), 2)}]
        hours = 0.0
    else:
        lines, hours = build_lines(entries, contract, settings)
    subtotal = round(sum(line["amount"] for line in lines), 2)
    tax = round(subtotal * float(settings.get("tax_rate") or 0) / 100, 2)
    terms = contract["payment_terms_days"] if contract["payment_terms_days"] is not None else int(settings.get("payment_terms_days") or 30)
    invoice = {
        "number": next_number(db, client["id"], client["prefix"]),
        "client_id": client["id"],
        "contract_id": contract["id"],
        "period_start": start.isoformat(),
        "period_end": end.isoformat(),
        "issued_date": today.isoformat(),
        "due_date": (today + timedelta(days=terms)).isoformat(),
        "lines": lines,
        "subtotal": subtotal,
        "tax": tax,
        "total": round(subtotal + tax, 2),
        "hours": round(hours, 2),
        "email_to": contract["billing_email"] or client["email"],
        "email_cc": contract["cc_emails"],
    }
    invoice["email_subject"], invoice["email_body"] = email_draft(invoice, client, contract, settings)
    return invoice


def blank_invoice(store: Store, client_id: int, today: date) -> int:
    """A draft for a client with one empty line, to fill in by hand. It goes to the address on the
    client's first contract (and copies whoever that contract copies), or to the client's own email."""
    settings = store.get_settings()
    with store.connect() as db:
        row = db.execute("SELECT * FROM clients WHERE id = ?", (client_id,)).fetchone()
        if row is None:
            raise InvoiceError("Pick a client.")
        client = dict(row)
        contract_row = db.execute("SELECT * FROM contracts WHERE client_id = ? ORDER BY id LIMIT 1", (client_id,)).fetchone()
        contract = dict(contract_row) if contract_row else {}
        terms = contract.get("payment_terms_days")
        terms = terms if terms is not None else int(settings.get("payment_terms_days") or 30)
        invoice = {
            "number": next_number(db, client_id, client["prefix"]),
            "period_start": "",
            "period_end": "",
            "issued_date": today.isoformat(),
            "due_date": (today + timedelta(days=terms)).isoformat(),
            "lines": [{"description": "", "details": "", "hours": None, "rate": None, "amount": 0.0}],
        }
        subject, body = email_draft(invoice, client, contract, settings)
        cur = db.execute(
            """INSERT INTO invoices (number, client_id, contract_id, period_start, period_end, issued_date, due_date,
               lines, subtotal, tax, total, hours, email_to, email_cc, email_subject, email_body)
               VALUES (?, ?, NULL, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?, ?, ?, ?)""",
            (invoice["number"], client_id, invoice["period_start"], invoice["period_end"], invoice["issued_date"], invoice["due_date"],
             json.dumps(invoice["lines"]), contract.get("billing_email") or client["email"], contract.get("cc_emails", ""), subject, body),
        )
        return int(cur.lastrowid or 0)


def preview_month(store: Store, period: tuple[date, date], today: date) -> list[dict[str, Any]]:
    with store.connect() as db:
        contracts = store.rows(db.execute("SELECT * FROM contracts ORDER BY id"))
        drafts = []
        for contract in contracts:
            draft = draft_for(db, store, contract, period, today)
            if draft:
                draft["client_name"] = db.execute("SELECT name FROM clients WHERE id = ?", (contract["client_id"],)).fetchone()[0]
                draft["contract_name"] = contract["name"]
                drafts.append(draft)
        return drafts


def generate_month(store: Store, period: tuple[date, date], today: date) -> list[str]:
    """Save drafts for every billable contract not yet invoiced for the period. Returns the new numbers."""
    created = []
    with store.connect() as db:
        for contract in store.rows(db.execute("SELECT * FROM contracts ORDER BY id")):
            exists = db.execute(
                "SELECT 1 FROM invoices WHERE contract_id = ? AND period_start = ?", (contract["id"], period[0].isoformat())
            ).fetchone()
            if exists:
                continue
            draft = draft_for(db, store, contract, period, today)
            if not draft:
                continue
            db.execute(
                """INSERT INTO invoices (number, client_id, contract_id, period_start, period_end, issued_date, due_date,
                   lines, subtotal, tax, total, hours, email_to, email_cc, email_subject, email_body)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    draft["number"], draft["client_id"], draft["contract_id"], draft["period_start"], draft["period_end"],
                    draft["issued_date"], draft["due_date"], json.dumps(draft["lines"]), draft["subtotal"], draft["tax"],
                    draft["total"], draft["hours"], draft["email_to"], draft["email_cc"], draft["email_subject"], draft["email_body"],
                ),
            )
            created.append(draft["number"])
    return created


def save_draft(db: sqlite3.Connection, draft: dict[str, Any]) -> int:
    cur = db.execute(
        """INSERT INTO invoices (number, client_id, contract_id, period_start, period_end, issued_date, due_date,
           lines, subtotal, tax, total, hours, email_to, email_cc, email_subject, email_body)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            draft["number"], draft["client_id"], draft["contract_id"], draft["period_start"], draft["period_end"],
            draft["issued_date"], draft["due_date"], json.dumps(draft["lines"]), draft["subtotal"], draft["tax"],
            draft["total"], draft["hours"], draft["email_to"], draft["email_cc"], draft["email_subject"], draft["email_body"],
        ),
    )
    return int(cur.lastrowid or 0)


def generate_one(store: Store, contract_id: int, period: tuple[date, date], today: date) -> int:
    """An invoice you asked for: one contract, any dates. Returns its id; raises InvoiceError when there is nothing to bill."""
    with store.connect() as db:
        row = db.execute("SELECT * FROM contracts WHERE id = ?", (contract_id,)).fetchone()
        if row is None:
            raise InvoiceError("Pick a contract.")
        clash = db.execute("SELECT number FROM invoices WHERE contract_id = ? AND period_start = ?", (contract_id, period[0].isoformat())).fetchone()
        if clash:
            raise InvoiceError(f"{clash[0]} already covers this contract from that start date. Open it and use Rebuild from hours instead.")
        draft = draft_for(db, store, dict(row), period, today, manual=True)
        if draft is None:
            raise InvoiceError("No billable time on this contract in those dates.")
        return save_draft(db, draft)


def generate_due(store: Store, today: date) -> list[str]:
    """Catch-up: once the month's invoice day has passed, make last month's invoices if they are not made yet."""
    invoice_day = int(store.get_settings().get("invoice_day") or 1)
    if today.day < invoice_day:
        return []
    return generate_month(store, previous_month(today), today) + repeat_due(store, today)


def repeat_due(store: Store, today: date) -> list[str]:
    """Invoices set to repeat monthly: once a month's invoice day has passed, copy each one issued in an earlier
    month as a new draft (same lines, same people, a new number, issued today). The copy carries the repeat on,
    so switching it off on the latest one stops the series."""
    settings = store.get_settings()
    made = []
    with store.connect() as db:
        sources = store.rows(db.execute("SELECT * FROM invoices WHERE repeat_monthly = 1 AND substr(issued_date, 1, 7) < ?", (today.isoformat()[:7],)))
        for source in sources:
            client = dict(db.execute("SELECT * FROM clients WHERE id = ?", (source["client_id"],)).fetchone())
            terms = (date.fromisoformat(source["due_date"]) - date.fromisoformat(source["issued_date"])).days
            copy = {
                "number": next_number(db, client["id"], client["prefix"]),
                "period_start": "",
                "period_end": "",
                "issued_date": today.isoformat(),
                "due_date": (today + timedelta(days=max(terms, 0))).isoformat(),
            }
            # Your email carries over as you wrote it, with the new number (and month, where it is named) swapped in.
            old_month, new_month = date.fromisoformat(source["issued_date"]).strftime("%b %Y"), today.strftime("%b %Y")
            subject, body = (
                text.replace(source["number"], copy["number"]).replace(old_month, new_month) for text in (source["email_subject"], source["email_body"])
            )
            if not subject.strip() and not body.strip():
                subject, body = email_draft(copy, client, {}, settings)
            db.execute(
                """INSERT INTO invoices (number, client_id, contract_id, period_start, period_end, issued_date, due_date,
                   lines, subtotal, tax, total, hours, email_to, email_cc, email_subject, email_body, repeat_monthly)
                   VALUES (?, ?, NULL, '', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)""",
                (copy["number"], client["id"], copy["issued_date"], copy["due_date"], json.dumps(source["lines"]) if not isinstance(source["lines"], str) else source["lines"],
                 source["subtotal"], source["tax"], source["total"], source["hours"], source["email_to"], source["email_cc"], subject, body),
            )
            db.execute("UPDATE invoices SET repeat_monthly = 0 WHERE id = ?", (source["id"],))
            made.append(copy["number"])
    return made
