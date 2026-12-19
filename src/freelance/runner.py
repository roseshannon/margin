"""Time tracking, clients, contracts, and monthly invoices for freelance work.

Services run from /home/user/workspace (the repo root). Conventions:

- Persistent state (anything written and read across runs -- cursors,
  caches, snapshots, user records): read and write it under ``DATA_DIR``
  (defined below), never a hardcoded ``data/.apps/freelance/`` at the
  call site. ``DATA_DIR`` defaults to ``data/.apps/freelance/`` but
  honors the ``FREELANCE_DATA_DIR`` env var, so an editing agent can point a
  throwaway instance at a *copy* of the data instead of the live store
  (see the update-app skill). Do NOT use ``Path(__file__)``-based
  paths for state -- the bug to avoid is one process writing to
  ``/home/user/workspace/data/.apps/...`` while another reads from
  ``/home/user/workspace/system/apps/<pkg>/data/...``.
- Static assets shipped alongside this file (templates, default
  configs, bundled JSON): ``Path(__file__).parent / "assets/..."`` is
  fine and is the right pattern.
- Listen port: bind ``PORT`` (defined below), which defaults to this
  app's assigned port but honors the ``FREELANCE_PORT`` env var, so
  an editing agent can boot a throwaway instance on a *spare* port
  alongside the live one (see the update-app skill). Never hardcode
  the port at the ``run_simple`` call.

This is a synchronous Flask app served by the threaded Werkzeug server.
The app owns its own browser origin (the forwarder routes
``http://freelance.<workspace-host>/`` straight to this port), so it serves
at ``/`` and root-absolute URLs, cookies, and service workers all work
unmodified -- nothing rewrites anything. Use ``flask_sock`` if you need
WebSockets.
"""

import json
import os
import re
from datetime import date
from pathlib import Path
from typing import Any

from flask import Flask, Response, abort, jsonify, request, send_file
from werkzeug.serving import run_simple

from freelance import contract_draft, invoicing, printing
from freelance.claude_p import ClaudeCLIError
from freelance.store import Store, address_text, clean_address, clean_contacts

# Persistent state for this app lives under DATA_DIR. It defaults to
# ``data/.apps/freelance/`` but is overridable via the ``FREELANCE_DATA_DIR`` env var
# so a throwaway instance can run against a *copy* of the data while editing --
# see the update-app skill. Always read/write state through DATA_DIR;
# never hardcode ``data/.apps/freelance/`` at a call site, or the override is
# bypassed. A writing call site should ``DATA_DIR.mkdir(parents=True,
# exist_ok=True)`` before writing.
DATA_DIR = Path(os.environ.get("FREELANCE_DATA_DIR", "data/.apps/freelance"))

# Listen port. Defaults to this app's assigned port but is overridable via
# the ``FREELANCE_PORT`` env var so an editing agent can boot a throwaway
# instance on a spare port next to the live one (see the update-app skill).
# Never hardcode the port at the ``run_simple`` call, or the override is bypassed.
PORT = int(os.environ.get("FREELANCE_PORT", "8084"))

# The browser-side modules the workspace shell builds and every app serves from
# its own origin: the app contract (how a page talks to the shell framing it) and
# the element context menu (the right-click menu whose last rows hand the
# clicked element to a chat). A module import is a fetch without cookies, which
# the forwarder refuses across origins, so they are served here rather than from
# the shell. Relative to the repo root the service runs from, like DATA_DIR.
SHELL_STATIC_MODULES_DIR = Path("system/apps/system_interface/imbue/system_interface/static/_static")
SHELL_STATIC_MODULE_NAMES = ('app_contract.js', 'context_menu.js')

# The script every page serves (keep it on every page): it connects the page to
# the shell, reports where the page is on the handshake so the shell can reopen
# this app's window at the same place, and installs the element context menu.
# A page visited outside the shell runs it harmlessly: nothing arrives, and the
# menu's Explain and Modify rows grey out.
SHELL_PAGE_SCRIPT = """<script type="module">
  import { connectToShell } from "/_static/app_contract.js";
  import { installElementContextMenu } from "/_static/context_menu.js";
  let handshake = null;
  const connection = connectToShell({
    onHandshake: (received) => {
      handshake = received;
      connection.location(location.pathname + location.search, document.title);
    },
  });
  installElementContextMenu({ connection, handshake: () => handshake });
</script>"""

app = Flask("freelance", static_folder=None)
ASSETS = Path(__file__).parent / "assets"
_store: Store | None = None


def store() -> Store:
    global _store
    if _store is None:
        _store = Store(DATA_DIR)
    return _store


def body() -> dict[str, Any]:
    return request.get_json(silent=True) or {}


def today_from(value: str | None) -> date:
    """The user's local date, sent by the browser; the container clock is UTC."""
    try:
        return date.fromisoformat(value) if value else date.today()
    except ValueError:
        abort(400, "bad date")


@app.route("/")
def index() -> Response:
    html = (ASSETS / "app.html").read_text()
    return Response(html.replace("</body>", SHELL_PAGE_SCRIPT + "</body>"), mimetype="text/html")


@app.route("/assets/fonts/<name>")
def font_asset(name: str) -> Response:
    if name not in {p.name for p in (ASSETS / "fonts").glob("*.woff2")}:
        abort(404)
    response = send_file((ASSETS / "fonts" / name).absolute(), mimetype="font/woff2")
    response.headers["Cache-Control"] = "max-age=86400"
    return response


@app.route("/assets/<name>")
def asset(name: str) -> Response:
    if name not in ("app.css", "app.js", "select.js"):
        abort(404)
    mimetype = "text/css" if name.endswith(".css") else "text/javascript"
    response = send_file((ASSETS / name).absolute(), mimetype=mimetype)
    response.headers["Cache-Control"] = "no-cache"
    return response


# ---- everything the page needs, in one read ----
@app.route("/api/state")
def state() -> Response:
    s = store()
    with s.connect() as db:
        data = {
            "clients": s.rows(db.execute("SELECT * FROM clients ORDER BY name COLLATE NOCASE")),
            "notes": s.rows(db.execute("SELECT * FROM client_notes ORDER BY created_at DESC")),
            "contracts": s.rows(db.execute("SELECT * FROM contracts ORDER BY name COLLATE NOCASE")),
            "documents": s.rows(db.execute("SELECT * FROM documents ORDER BY uploaded_at DESC")),
            "invoices": s.rows(db.execute("SELECT * FROM invoices ORDER BY issued_date DESC, number DESC")),
            "running": next(iter(s.rows(db.execute("SELECT * FROM time_entries WHERE end IS NULL ORDER BY start DESC LIMIT 1"))), None),
            "entry_span": dict(db.execute("SELECT MIN(start) AS first, MAX(start) AS last, COUNT(*) AS count FROM time_entries").fetchone()),
        }
    for invoice in data["invoices"]:
        invoice["lines"] = json.loads(invoice["lines"])
    for client in data["clients"]:
        client["contacts"] = json.loads(client["contacts"] or "[]")
        client["address_parts"] = json.loads(client["address_parts"] or "{}")
    data["settings"] = s.get_settings()
    data["preferences"] = s.get_preferences()
    return jsonify(data)


# ---- clients ----
CLIENT_FIELDS = ("name",)


def client_people(data: dict[str, Any]) -> dict[str, Any]:
    """Contacts and address from a client form, plus the first contact copied to the single-contact columns
    that invoices and older code read."""
    values: dict[str, Any] = {}
    if "contacts" in data:
        contacts = clean_contacts(data["contacts"])
        if not contacts:
            abort(400, "Add at least one contact.")
        values.update(contacts=json.dumps(contacts), contact_name=contacts[0]["name"], email=next((c["email"] for c in contacts if c["email"]), ""))
    if "address" in data:
        parts = clean_address(data["address"])
        values.update(address_parts=json.dumps(parts), address=address_text(parts))
    return values


@app.route("/api/clients", methods=["POST"])
def create_client() -> Response:
    data = body()
    name = (data.get("name") or "").strip()
    if not name:
        abort(400, "A client needs a name.")
    values = client_people({"contacts": data.get("contacts", []), "address": data.get("address", {})})
    s = store()
    with s.connect() as db:
        values.update(name=name, prefix=s.unique_prefix(db, name, (data.get("prefix") or "").strip()), color=s.next_color(db))
        cur = db.execute(f"INSERT INTO clients ({', '.join(values)}) VALUES ({', '.join('?' for _ in values)})", tuple(values.values()))
        return jsonify({"id": cur.lastrowid, "prefix": values["prefix"]})


@app.route("/api/clients/<int:client_id>", methods=["PUT", "DELETE"])
def change_client(client_id: int) -> Response:
    s = store()
    with s.connect() as db:
        if request.method == "DELETE":
            db.execute("DELETE FROM clients WHERE id = ?", (client_id,))
            return jsonify({"ok": True})
        data = body()
        sets = {f: str(data[f]).strip() for f in CLIENT_FIELDS if f in data}
        sets.update(client_people(data))
        if (data.get("prefix") or "").strip():
            wanted = re.sub(r"[^A-Za-z0-9]", "", str(data["prefix"])).upper()[:3]
            clash = db.execute("SELECT 1 FROM clients WHERE prefix = ? AND id != ?", (wanted, client_id)).fetchone()
            if len(wanted) != 3 or clash:
                abort(400, "Invoice prefixes are three letters and each client needs its own.")
            sets["prefix"] = wanted
        if sets.get("name") == "":
            abort(400, "A client needs a name.")
        if sets:
            db.execute(f"UPDATE clients SET {', '.join(f'{k} = ?' for k in sets)} WHERE id = ?", (*sets.values(), client_id))
        return jsonify({"ok": True})


@app.route("/api/clients/<int:client_id>/notes", methods=["POST"])
def add_note(client_id: int) -> Response:
    data = body()
    text = (data.get("body") or "").strip()
    if not text:
        abort(400, "Write something first.")
    with store().connect() as db:
        db.execute("INSERT INTO client_notes (client_id, body, created_at) VALUES (?, ?, ?)", (client_id, text, data.get("now") or date.today().isoformat()))
    return jsonify({"ok": True})


@app.route("/api/notes/<int:note_id>", methods=["DELETE"])
def delete_note(note_id: int) -> Response:
    with store().connect() as db:
        db.execute("DELETE FROM client_notes WHERE id = ?", (note_id,))
    return jsonify({"ok": True})


# ---- contracts ----
CONTRACT_FIELDS = ("client_id", "name", "rate_type", "rate", "hour_cap", "billing_email", "cc_emails", "payment_terms_days", "start_date", "end_date", "notes", "item_title", "item_description")


def contract_values(data: dict[str, Any]) -> dict[str, Any]:
    values: dict[str, Any] = {}
    for f in CONTRACT_FIELDS:
        if f not in data:
            continue
        v = data[f]
        if f in ("rate", "hour_cap"):
            v = float(v) if v not in (None, "") else (0 if f == "rate" else None)
        elif f in ("payment_terms_days", "client_id"):
            v = int(v) if v not in (None, "") else None
        elif f in ("start_date", "end_date"):
            v = v or None
        else:
            v = str(v or "").strip()
            if f == "cc_emails":
                v = ", ".join(e.strip() for e in v.split(",") if e.strip())
        values[f] = v
    if values.get("rate_type", "hourly") not in ("hourly", "monthly", "fixed"):
        abort(400, "Unknown rate type.")
    return values


@app.route("/api/contracts", methods=["POST"])
def create_contract() -> Response:
    values = contract_values(body())
    if not values.get("client_id"):
        abort(400, "A contract needs a client.")
    with store().connect() as db:
        if not values.get("name"):
            # No name given: "General" for the client's first contract, then "General 2", "General 3".
            count = db.execute("SELECT COUNT(*) FROM contracts WHERE client_id = ? AND name LIKE 'General%'", (values["client_id"],)).fetchone()[0]
            values["name"] = "General" if count == 0 else f"General {count + 1}"
        cur = db.execute(f"INSERT INTO contracts ({', '.join(values)}) VALUES ({', '.join('?' for _ in values)})", tuple(values.values()))
        return jsonify({"id": cur.lastrowid})


@app.route("/api/contracts/draft", methods=["POST"])
def draft_contract() -> Response:
    """Fill in the contract form from a description written in plain words."""
    data = body()
    text = (data.get("text") or "").strip()
    if not text:
        abort(400, "Describe the contract first.")
    with store().connect() as db:
        clients = store().rows(db.execute("SELECT id, name, contacts FROM clients"))
    try:
        return jsonify(contract_draft.draft_contract(text, clients, today_from(data.get("today"))))
    except (ClaudeCLIError, OSError, ValueError) as error:  # the model call failing or answering badly
        abort(400, f"Couldn't fill it in: {error}")


@app.route("/api/contracts/<int:contract_id>", methods=["PUT", "DELETE"])
def change_contract(contract_id: int) -> Response:
    with store().connect() as db:
        if request.method == "DELETE":
            db.execute("DELETE FROM contracts WHERE id = ?", (contract_id,))
            return jsonify({"ok": True})
        values = contract_values(body())
        if values:
            db.execute(f"UPDATE contracts SET {', '.join(f'{k} = ?' for k in values)} WHERE id = ?", (*values.values(), contract_id))
        if "client_id" in values:
            db.execute("UPDATE time_entries SET client_id = ? WHERE contract_id = ?", (values["client_id"], contract_id))
        return jsonify({"ok": True})


# ---- documents ----
@app.route("/api/documents", methods=["POST"])
def upload_documents() -> Response:
    client_id = request.form.get("client_id", type=int)
    contract_id = request.form.get("contract_id", type=int)
    if not client_id:
        abort(400, "Pick a client for the document.")
    s = store()
    saved = []
    with s.connect() as db:
        for upload in request.files.getlist("file"):
            filename = Path(upload.filename or "document").name
            cur = db.execute(
                "INSERT INTO documents (client_id, contract_id, filename, stored_name, kind, uploaded_at) VALUES (?, ?, ?, '', ?, ?)",
                (client_id, contract_id, filename, request.form.get("kind", ""), request.form.get("now") or date.today().isoformat()),
            )
            stored = f"{cur.lastrowid}-{re.sub(r'[^A-Za-z0-9._-]', '_', filename)}"
            upload.save(s.documents_dir / stored)
            db.execute("UPDATE documents SET stored_name = ?, size = ? WHERE id = ?", (stored, (s.documents_dir / stored).stat().st_size, cur.lastrowid))
            saved.append(cur.lastrowid)
    return jsonify({"ids": saved})


@app.route("/api/documents/<int:doc_id>", methods=["GET", "PUT", "DELETE"])
def document(doc_id: int) -> Response:
    s = store()
    with s.connect() as db:
        row = db.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
        if row is None:
            abort(404)
        if request.method == "DELETE":
            db.execute("DELETE FROM documents WHERE id = ?", (doc_id,))
            (s.documents_dir / row["stored_name"]).unlink(missing_ok=True)
            return jsonify({"ok": True})
        if request.method == "PUT":
            data = body()
            db.execute("UPDATE documents SET kind = ?, contract_id = ? WHERE id = ?", (data.get("kind", row["kind"]), data.get("contract_id", row["contract_id"]), doc_id))
            return jsonify({"ok": True})
    return send_file((s.documents_dir / row["stored_name"]).absolute(), download_name=row["filename"], as_attachment=request.args.get("download") == "1")


# ---- time ----
def entry_values(data: dict[str, Any], db: Any) -> dict[str, Any]:
    values: dict[str, Any] = {}
    for f in ("description", "start", "end"):
        if f in data:
            values[f] = (data[f] or None) if f == "end" else str(data[f] or "").strip()
    if "contract_id" in data:
        contract_id = int(data["contract_id"]) if data["contract_id"] not in (None, "") else None
        values["contract_id"] = contract_id
        if contract_id:
            values["client_id"] = db.execute("SELECT client_id FROM contracts WHERE id = ?", (contract_id,)).fetchone()[0]
        elif "client_id" in data:
            values["client_id"] = int(data["client_id"]) if data["client_id"] not in (None, "") else None
    if values.get("end") and values.get("start") and values["end"] < values["start"]:
        abort(400, "The end time is before the start time.")
    return values


@app.route("/api/entries")
def list_entries() -> Response:
    start, end = request.args.get("from", "0000"), request.args.get("to", "9999")
    with store().connect() as db:
        rows = store().rows(db.execute(
            "SELECT id, client_id, contract_id, description, start, end, source, raw IS NOT NULL AS has_raw FROM time_entries WHERE start >= ? AND start < ? ORDER BY start",
            (start, end),
        ))
    return jsonify(rows)


@app.route("/api/entries", methods=["POST"])
def create_entry() -> Response:
    with store().connect() as db:
        values = entry_values(body(), db)
        if not values.get("start") or not values.get("end"):
            abort(400, "A time entry needs a start and an end.")
        cur = db.execute(f"INSERT INTO time_entries ({', '.join(values)}) VALUES ({', '.join('?' for _ in values)})", tuple(values.values()))
        return jsonify({"id": cur.lastrowid})


@app.route("/api/entries/<int:entry_id>", methods=["PUT", "DELETE"])
def change_entry(entry_id: int) -> Response:
    with store().connect() as db:
        if request.method == "DELETE":
            db.execute("DELETE FROM time_entries WHERE id = ?", (entry_id,))
            return jsonify({"ok": True})
        values = entry_values(body(), db)
        if values:
            db.execute(f"UPDATE time_entries SET {', '.join(f'{k} = ?' for k in values)} WHERE id = ?", (*values.values(), entry_id))
        return jsonify({"ok": True})


@app.route("/api/entries/<int:entry_id>/raw")
def entry_raw(entry_id: int) -> Response:
    with store().connect() as db:
        row = db.execute("SELECT source, source_id, raw FROM time_entries WHERE id = ?", (entry_id,)).fetchone()
    if row is None or row["raw"] is None:
        abort(404)
    return jsonify({"source": row["source"], "source_id": row["source_id"], "raw": json.loads(row["raw"])})


@app.route("/api/timer/start", methods=["POST"])
def start_timer() -> Response:
    data = body()
    now = data.get("now")
    if not now:
        abort(400, "missing time")
    with store().connect() as db:
        db.execute("UPDATE time_entries SET end = ? WHERE end IS NULL", (now,))
        values = entry_values({"description": data.get("description", ""), "contract_id": data.get("contract_id"), "start": now}, db)
        cur = db.execute(f"INSERT INTO time_entries ({', '.join(values)}) VALUES ({', '.join('?' for _ in values)})", tuple(values.values()))
        return jsonify({"id": cur.lastrowid})


@app.route("/api/timer/stop", methods=["POST"])
def stop_timer() -> Response:
    now = body().get("now")
    if not now:
        abort(400, "missing time")
    with store().connect() as db:
        db.execute("UPDATE time_entries SET end = ? WHERE end IS NULL", (now,))
    return jsonify({"ok": True})


@app.route("/api/timer", methods=["PUT"])
def update_timer() -> Response:
    with store().connect() as db:
        values = entry_values({k: v for k, v in body().items() if k in ("description", "contract_id")}, db)
        if values:
            db.execute(f"UPDATE time_entries SET {', '.join(f'{k} = ?' for k in values)} WHERE end IS NULL", tuple(values.values()))
    return jsonify({"ok": True})


# ---- invoices ----
@app.route("/api/invoices/generate", methods=["POST"])
def generate_invoices() -> Response:
    created = invoicing.generate_due(store(), today_from(body().get("today")))
    return jsonify({"created": created})


@app.route("/api/invoices", methods=["POST"])
def create_invoice() -> Response:
    """Make an invoice now, for one contract and the dates you choose."""
    data = body()
    try:
        period = (date.fromisoformat(data.get("period_start", "")), date.fromisoformat(data.get("period_end", "")))
        if period[1] < period[0]:
            period = (period[1], period[0])
        invoice_id = invoicing.generate_one(store(), int(data.get("contract_id") or 0), period, today_from(data.get("today")))
    except ValueError as error:
        abort(400, str(error) if "isoformat" not in str(error) else "Pick the dates the invoice covers.")
    return jsonify({"id": invoice_id})


@app.route("/api/invoices/blank", methods=["POST"])
def create_blank_invoice() -> Response:
    """Start an empty invoice for a client, to fill in by hand."""
    data = body()
    try:
        invoice_id = invoicing.blank_invoice(store(), int(data.get("client_id") or 0), today_from(data.get("today")))
    except ValueError as error:
        abort(400, str(error))
    return jsonify({"id": invoice_id})


@app.route("/api/invoices/preview")
def preview_invoices() -> Response:
    """What next month's run would make from this month's hours so far."""
    today = today_from(request.args.get("today"))
    period = invoicing.month_bounds(today.year, today.month)
    return jsonify(invoicing.preview_month(store(), period, today))


def _number_or_none(value: Any) -> float | None:
    """A typed-in number, or None when the box is empty or not a number."""
    try:
        return float(value) if value not in (None, "") else None
    except (TypeError, ValueError):
        return None


@app.route("/api/invoices/<int:invoice_id>", methods=["PUT", "DELETE"])
def change_invoice(invoice_id: int) -> Response:
    with store().connect() as db:
        if request.method == "DELETE":
            db.execute("DELETE FROM invoices WHERE id = ?", (invoice_id,))
            return jsonify({"ok": True})
        data = body()
        sets = {k: data[k] for k in ("email_to", "email_cc", "email_subject", "email_body", "due_date", "issued_date", "period_start", "period_end") if k in data}
        if "repeat_monthly" in data:
            sets["repeat_monthly"] = 1 if data["repeat_monthly"] else 0
        if "status" in data:
            if data["status"] not in ("draft", "sent", "paid"):
                abort(400, "Unknown status.")
            sets["status"] = data["status"]
            if data["status"] == "sent":
                sets["sent_at"] = data.get("today")
            if data["status"] == "paid":
                sets["paid_at"] = data.get("today")
        if "lines" in data:
            lines: list[dict[str, Any]] = [
                {
                    "description": str(line.get("description") or "").strip(),
                    "details": str(line.get("details") or "").strip(),
                    "hours": _number_or_none(line.get("hours")),
                    "rate": _number_or_none(line.get("rate")),
                    "amount": round(_number_or_none(line.get("amount")) or 0, 2),
                }
                for line in data["lines"]
            ]
            sets["hours"] = round(sum(line["hours"] or 0 for line in lines), 2)
            subtotal = round(sum(l["amount"] for l in lines), 2)
            tax = round(subtotal * float(store().get_settings().get("tax_rate") or 0) / 100, 2)
            sets.update({"lines": json.dumps(lines), "subtotal": subtotal, "tax": tax, "total": round(subtotal + tax, 2)})
        if sets:
            db.execute(f"UPDATE invoices SET {', '.join(f'{k} = ?' for k in sets)} WHERE id = ?", (*sets.values(), invoice_id))
    return jsonify({"ok": True})


@app.route("/api/invoices/<int:invoice_id>/rebuild", methods=["POST"])
def rebuild_invoice(invoice_id: int) -> Response:
    """Redo a draft from the hours as they stand now, keeping its number."""
    s = store()
    with s.connect() as db:
        row = db.execute("SELECT * FROM invoices WHERE id = ?", (invoice_id,)).fetchone()
        if row is None or row["status"] != "draft" or row["contract_id"] is None:
            abort(400, "Only a draft made from a contract can be rebuilt.")
        contract = dict(db.execute("SELECT * FROM contracts WHERE id = ?", (row["contract_id"],)).fetchone())
        number = row["number"]
        db.execute("DELETE FROM invoices WHERE id = ?", (invoice_id,))
        period = (date.fromisoformat(row["period_start"]), date.fromisoformat(row["period_end"]))
        draft = invoicing.draft_for(db, s, contract, period, date.fromisoformat(row["issued_date"]))
        if draft is None:
            return jsonify({"deleted": True})
        draft["number"] = number
        draft["email_subject"], draft["email_body"] = invoicing.email_draft(draft, dict(db.execute("SELECT * FROM clients WHERE id = ?", (draft["client_id"],)).fetchone()), contract, s.get_settings())
        cur = db.execute(
            """INSERT INTO invoices (number, client_id, contract_id, period_start, period_end, issued_date, due_date,
               lines, subtotal, tax, total, hours, email_to, email_cc, email_subject, email_body)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (draft["number"], draft["client_id"], draft["contract_id"], draft["period_start"], draft["period_end"], draft["issued_date"],
             draft["due_date"], json.dumps(draft["lines"]), draft["subtotal"], draft["tax"], draft["total"], draft["hours"],
             draft["email_to"], draft["email_cc"], draft["email_subject"], draft["email_body"]),
        )
        return jsonify({"id": cur.lastrowid})


# ---- settings and preferences ----
@app.route("/api/settings", methods=["PUT"])
def save_settings() -> Response:
    return jsonify(store().save_settings(body()))


PROFILE_TYPES = {"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif"}


@app.route("/api/profile-image", methods=["GET", "POST", "DELETE"])
def profile_image() -> Response:
    """Your photo for the top right: one file under DATA_DIR, named in settings."""
    s = store()
    current = s.get_settings().get("profile_image") or ""
    if request.method == "GET":
        if not current or not (s.data_dir / current).is_file():
            abort(404)
        response = send_file((s.data_dir / current).absolute())
        response.headers["Cache-Control"] = "no-cache"
        return response
    if current:
        (s.data_dir / current).unlink(missing_ok=True)
    if request.method == "DELETE":
        s.save_settings({"profile_image": ""})
        return jsonify({"ok": True})
    upload = request.files.get("file")
    ext = PROFILE_TYPES.get(upload.mimetype if upload else "")
    if not upload or not ext:
        abort(400, "Choose a PNG, JPG, WebP, or GIF image.")
    name = f"profile-{os.urandom(4).hex()}.{ext}"
    upload.save(s.data_dir / name)
    s.save_settings({"profile_image": name})
    return jsonify({"profile_image": name})


@app.route("/api/preferences", methods=["PUT"])
def save_preferences() -> Response:
    store().save_preferences(str(body().get("text", "")))
    return jsonify({"ok": True})


def _invoice_parts(invoice_id: int) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any] | None, dict[str, Any]]:
    s = store()
    with s.connect() as db:
        row = db.execute("SELECT * FROM invoices WHERE id = ?", (invoice_id,)).fetchone()
        if row is None:
            abort(404)
        invoice = dict(row)
        invoice["lines"] = json.loads(invoice["lines"])
        client = dict(db.execute("SELECT * FROM clients WHERE id = ?", (invoice["client_id"],)).fetchone())
        contract_row = db.execute("SELECT * FROM contracts WHERE id = ?", (invoice["contract_id"],)).fetchone()
    return invoice, client, dict(contract_row) if contract_row else None, s.get_settings()


@app.route("/invoices/<int:invoice_id>/print")
def print_invoice(invoice_id: int) -> Response:
    """The invoice as a page, shown beside the email and printable from the browser."""
    invoice, client, contract, settings = _invoice_parts(invoice_id)
    html = printing.invoice_html(invoice, client, contract, settings, request.args.get("print") == "1", embed=request.args.get("embed") == "1")
    return Response(html, mimetype="text/html")


@app.route("/invoices/<int:invoice_id>/pdf")
def invoice_pdf(invoice_id: int) -> Response:
    """The invoice as a PDF file: opened in place, or downloaded with ?download=1."""
    invoice, client, contract, settings = _invoice_parts(invoice_id)
    response = Response(printing.invoice_pdf(invoice, client, contract, settings), mimetype="application/pdf")
    disposition = "attachment" if request.args.get("download") == "1" else "inline"
    filename = re.sub(r"[^A-Za-z0-9._-]", "_", invoice["number"] or f"invoice-{invoice_id}") + ".pdf"
    response.headers["Content-Disposition"] = f'{disposition}; filename="{filename}"'
    response.headers["Cache-Control"] = "no-cache"
    return response


@app.errorhandler(400)
def bad_request(error: Any) -> tuple[Response, int]:
    return jsonify({"error": getattr(error, "description", "Something was wrong with that request.")}), 400


@app.route("/_static/<basename>")
def shell_module(basename: str) -> Response:
    # The two shell-built modules and nothing else: a name that is not one of
    # them is a 404, so this route can never read outside that directory.
    if basename not in SHELL_STATIC_MODULE_NAMES:
        abort(404)
    module_path = SHELL_STATIC_MODULES_DIR / basename
    if not module_path.is_file():
        abort(404)
    # Flask resolves a relative path against the app's own directory, not the cwd.
    return send_file(module_path.absolute(), mimetype="text/javascript")


@app.route("/health")
def health() -> Response:
    return Response('{"status": "ok"}', mimetype="application/json")


def main() -> None:
    run_simple(
        "127.0.0.1", PORT, app, threaded=True, use_reloader=False, use_debugger=False
    )


if __name__ == "__main__":
    main()
