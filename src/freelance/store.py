"""Freelance app storage: one SQLite file plus a settings file, a preferences file, and uploaded documents.

Everything lives under the data directory the runner passes in (``DATA_DIR``):

- ``freelance.db``      clients, notes, contracts, documents, time entries, invoices
- ``settings.json``     business details and invoice defaults shown on every invoice
- ``preferences.md``    free-form notes on how invoices and emails should be handled (read by the agent too)
- ``documents/``        uploaded files, named ``<id>-<original name>``

Times are stored as the browser's local wall-clock time (``YYYY-MM-DDTHH:MM:SS``), because the user thinks in
their own time zone and the container's clock is UTC.
"""

import json
import sqlite3
from collections.abc import Generator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from freelance.errors import NoFreePrefixError

SCHEMA = """
CREATE TABLE IF NOT EXISTS clients (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    prefix TEXT NOT NULL UNIQUE,
    contact_name TEXT NOT NULL DEFAULT '',
    contact_title TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    address TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT '',
    contacts TEXT NOT NULL DEFAULT '[]',
    address_parts TEXT NOT NULL DEFAULT '{}',
    source TEXT NOT NULL DEFAULT 'app',
    source_id TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS client_notes (
    id INTEGER PRIMARY KEY,
    client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS contracts (
    id INTEGER PRIMARY KEY,
    client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    rate_type TEXT NOT NULL DEFAULT 'hourly' CHECK (rate_type IN ('hourly', 'monthly', 'fixed')),
    rate REAL NOT NULL DEFAULT 0,
    hour_cap REAL,
    billing_email TEXT NOT NULL DEFAULT '',
    cc_emails TEXT NOT NULL DEFAULT '',
    payment_terms_days INTEGER,
    start_date TEXT,
    end_date TEXT,
    notes TEXT NOT NULL DEFAULT '',
    item_title TEXT NOT NULL DEFAULT '',
    item_description TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'app',
    source_id TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS documents (
    id INTEGER PRIMARY KEY,
    client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    contract_id INTEGER REFERENCES contracts(id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    stored_name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT '',
    size INTEGER NOT NULL DEFAULT 0,
    uploaded_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS time_entries (
    id INTEGER PRIMARY KEY,
    client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
    contract_id INTEGER REFERENCES contracts(id) ON DELETE SET NULL,
    description TEXT NOT NULL DEFAULT '',
    start TEXT NOT NULL,
    end TEXT,
    source TEXT NOT NULL DEFAULT 'app',
    source_id TEXT,
    raw TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (source, source_id)
);
CREATE INDEX IF NOT EXISTS time_entries_start ON time_entries(start);
CREATE TABLE IF NOT EXISTS invoices (
    id INTEGER PRIMARY KEY,
    number TEXT NOT NULL UNIQUE,
    client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    contract_id INTEGER REFERENCES contracts(id) ON DELETE SET NULL,
    period_start TEXT NOT NULL,
    period_end TEXT NOT NULL,
    issued_date TEXT NOT NULL,
    due_date TEXT NOT NULL,
    lines TEXT NOT NULL DEFAULT '[]',
    subtotal REAL NOT NULL DEFAULT 0,
    tax REAL NOT NULL DEFAULT 0,
    total REAL NOT NULL DEFAULT 0,
    hours REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'paid')),
    email_to TEXT NOT NULL DEFAULT '',
    email_cc TEXT NOT NULL DEFAULT '',
    email_subject TEXT NOT NULL DEFAULT '',
    email_body TEXT NOT NULL DEFAULT '',
    sent_at TEXT,
    paid_at TEXT,
    repeat_monthly INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (contract_id, period_start)
);
"""

DEFAULT_SETTINGS: dict[str, Any] = {
    "your_name": "",
    "profile_image": "",
    "legal_name": "",
    "business_name": "",
    "what_you_do": "",
    "email": "",
    "phone": "",
    "website": "",
    "address": "",
    "address_parts": {},
    "tax_id": "",
    "invoice_day": "1",
    "currency": "USD",
    "payment_terms_days": 30,
    "tax_rate": 0,
    "late_fee": 0,
    "hours_as": "task",
    "round_minutes": 0,
    "invoice_note": "Thank you for your business.",
    "pay_bank": {"on": False, "bank": "", "routing": "", "account": ""},
    "pay_zelle": {"on": False, "value": ""},
    "pay_paypal": {"on": False, "value": ""},
    "pay_venmo": {"on": False, "value": ""},
    "pay_card": {"on": False, "value": ""},
    "pay_check": {"on": False, "value": ""},
    "email_subject": "Invoice {number} for {month}",
    "email_signoff": "Thanks,",
    "email_copy_me": True,
}

DEFAULT_PREFERENCES = """# How I like invoices and emails handled

Write anything here. The assistant reads this file every time it makes an invoice or writes an email.
"""

ADDRESS_FIELDS = ("line1", "line2", "city", "region", "postal", "country")


def clean_contacts(raw: Any) -> list[dict[str, str]]:
    """Contacts as [{name, email}], dropping empty rows."""
    contacts = []
    for item in raw if isinstance(raw, list) else []:
        name = str((item or {}).get("name") or "").strip()
        email = str((item or {}).get("email") or "").strip()
        if name or email:
            contacts.append({"name": name, "email": email})
    return contacts


def clean_address(raw: Any) -> dict[str, str]:
    raw = raw if isinstance(raw, dict) else {}
    return {k: str(raw.get(k) or "").strip() for k in ADDRESS_FIELDS}


def address_text(parts: dict[str, str]) -> str:
    """The address as it prints on an invoice: street lines, then "City, State ZIP", then country."""
    city_line = ", ".join(p for p in (parts.get("city"), " ".join(p for p in (parts.get("region"), parts.get("postal")) if p)) if p)
    return "\n".join(p for p in (parts.get("line1"), parts.get("line2"), city_line, parts.get("country")) if p)


# Colors handed to clients in order; the calendar and legend use them.
CLIENT_COLORS = ["indigo", "teal", "gold", "rose", "sky", "lime", "violet", "orange"]


class Store:
    def __init__(self, data_dir: Path) -> None:
        self.data_dir = data_dir
        self.documents_dir = data_dir / "documents"
        self.db_path = data_dir / "freelance.db"
        self.settings_path = data_dir / "settings.json"
        self.preferences_path = data_dir / "preferences.md"
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.documents_dir.mkdir(exist_ok=True)
        with self.connect() as db:
            db.executescript(SCHEMA)
            self.migrate(db)

    def migrate(self, db: sqlite3.Connection) -> None:
        """Bring a store made by an earlier version up to date, keeping everything in it."""
        columns = {row[1] for row in db.execute("PRAGMA table_info(clients)")}
        if "contacts" not in columns:
            db.execute("ALTER TABLE clients ADD COLUMN contacts TEXT NOT NULL DEFAULT '[]'")
            for row in db.execute("SELECT id, contact_name, email FROM clients").fetchall():
                if row[1] or row[2]:
                    db.execute("UPDATE clients SET contacts = ? WHERE id = ?", (json.dumps([{"name": row[1], "email": row[2]}]), row[0]))
        if "address_parts" not in columns:
            db.execute("ALTER TABLE clients ADD COLUMN address_parts TEXT NOT NULL DEFAULT '{}'")
            for row in db.execute("SELECT id, address FROM clients WHERE address != ''").fetchall():
                db.execute("UPDATE clients SET address_parts = ? WHERE id = ?", (json.dumps({"line1": row[1]}), row[0]))
        invoice_columns = {row[1] for row in db.execute("PRAGMA table_info(invoices)")}
        if "repeat_monthly" not in invoice_columns:
            db.execute("ALTER TABLE invoices ADD COLUMN repeat_monthly INTEGER NOT NULL DEFAULT 0")
        contract_columns = {row[1] for row in db.execute("PRAGMA table_info(contracts)")}
        for column in ("item_title", "item_description"):
            if column not in contract_columns:
                db.execute(f"ALTER TABLE contracts ADD COLUMN {column} TEXT NOT NULL DEFAULT ''")

    @contextmanager
    def connect(self) -> Generator[sqlite3.Connection]:
        db = sqlite3.connect(self.db_path, timeout=10)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys = ON")
        try:
            yield db
            db.commit()
        finally:
            db.close()

    # ---- settings and preferences ----
    def get_settings(self) -> dict[str, Any]:
        stored: dict[str, Any] = {}
        if self.settings_path.exists():
            stored = json.loads(self.settings_path.read_text())
        return {**DEFAULT_SETTINGS, **stored}

    def save_settings(self, changes: dict[str, Any]) -> dict[str, Any]:
        merged = {**self.get_settings(), **{k: v for k, v in changes.items() if k in DEFAULT_SETTINGS}}
        if "address_parts" in changes:
            merged["address_parts"] = clean_address(changes["address_parts"])
            merged["address"] = address_text(merged["address_parts"])
        tmp = self.settings_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(merged, indent=2))
        tmp.replace(self.settings_path)
        return merged

    def get_preferences(self) -> str:
        if not self.preferences_path.exists():
            return DEFAULT_PREFERENCES
        return self.preferences_path.read_text()

    def save_preferences(self, text: str) -> None:
        tmp = self.preferences_path.with_suffix(".tmp")
        tmp.write_text(text)
        tmp.replace(self.preferences_path)

    # ---- generic helpers ----
    @staticmethod
    def rows(cursor: sqlite3.Cursor) -> list[dict[str, Any]]:
        return [dict(row) for row in cursor.fetchall()]

    def next_color(self, db: sqlite3.Connection) -> str:
        count = db.execute("SELECT COUNT(*) FROM clients").fetchone()[0]
        return CLIENT_COLORS[count % len(CLIENT_COLORS)]

    def unique_prefix(self, db: sqlite3.Connection, name: str, wanted: str = "") -> str:
        letters = "".join(ch for ch in (wanted or name).upper() if ch.isalnum())
        base = (letters + "XXX")[:3]
        taken = {row[0] for row in db.execute("SELECT prefix FROM clients")}
        if base not in taken:
            return base
        # Same first three letters as another client: keep the first two and walk the third.
        for ch in letters[3:] + "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789":
            candidate = base[:2] + ch
            if candidate not in taken:
                return candidate
        raise NoFreePrefixError("no free invoice prefix")
