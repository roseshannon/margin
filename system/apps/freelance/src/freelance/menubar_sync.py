"""Keeps the Mac menu bar timer and the Freelance timer in step, through a folder on the user's Mac.

The folder is an absolute path on the Mac, set in ``FREELANCE_MENUBAR_FOLDER`` (for example
``/Users/<mac-username>/FreelanceTimer``; the files API rejects ``~/...``). It is reached through
Imbue Studio's file server, so it only answers while the Mac is awake and Imbue Studio is running --
which is exactly when the menu bar is on screen.

- ``status.txt``  written here: whether a timer is running, what it is, when it started, and the contracts
                  the menu can start a timer on. Rewritten when anything changes, and at least once a minute
                  so the menu bar can tell a live connection from a stale one.
- ``commands/``   written by the menu bar: one small file per click (``stop <time>`` or
                  ``start <contract id> <time>``, times in the Mac's local time). Applied here, then deleted.

With ``FREELANCE_MENUBAR_FOLDER`` unset the menu bar timer is off: the program says so once and idles.

Runs as its own supervised program (``freelance-menubar``) so it keeps working while the app's window is closed.
"""

import logging
import os
import re
import signal
import subprocess
import sys
import time
import urllib.parse
from pathlib import Path

from freelance.store import Store

MAC_FOLDER = os.environ.get("FREELANCE_MENUBAR_FOLDER", "").rstrip("/")
FILES = "http://latchkey-self.invalid/minds-api-proxy/api/v1/files"
DATA_DIR = Path(os.environ.get("FREELANCE_DATA_DIR", "data/.apps/freelance"))
POLL_SECONDS = 3
HEARTBEAT_SECONDS = 60
OFFLINE_BACKOFF_SECONDS = 30


def url(*parts: str) -> str:
    return FILES + urllib.parse.quote(MAC_FOLDER + "/" + "/".join(parts))


def curl(*args: str, data: bytes | None = None) -> tuple[int, bytes]:
    """latchkey curl, returning (http status, body). Status 0 means the Mac could not be reached."""
    result = subprocess.run(
        ["latchkey", "curl", "-s", "-w", "\n%{http_code}", *args], input=data, capture_output=True, timeout=30
    )
    out = result.stdout
    body, _, code = out.rpartition(b"\n")
    try:
        return int(code), body
    except ValueError:
        return 0, out


def list_commands() -> list[str] | None:
    code, body = curl("-X", "PROPFIND", "-H", "Depth: 1", url("commands") + "/")
    if code == 404:
        curl("-X", "MKCOL", url("commands") + "/")
        return []
    if code not in (200, 207):
        return None
    names = []
    for href in re.findall(rb"<[^>]*href>([^<]+)</[^>]*href>", body):
        name = urllib.parse.unquote(href.decode()).rstrip("/").rsplit("/", 1)[-1]
        if name.endswith(".txt") and name != "commands":
            names.append(name)
    return sorted(names)


def apply_command(store: Store, text: str) -> None:
    parts = text.split()
    if not parts:
        return
    with store.connect() as db:
        if parts[0] == "stop" and len(parts) >= 2:
            db.execute("UPDATE time_entries SET end = ? WHERE end IS NULL", (parts[1],))
        elif parts[0] == "start" and len(parts) >= 3:
            contract_id, now = int(parts[1]), parts[2]
            row = db.execute("SELECT client_id FROM contracts WHERE id = ?", (contract_id,)).fetchone()
            if row is None:
                return
            db.execute("UPDATE time_entries SET end = ? WHERE end IS NULL", (now,))
            db.execute(
                "INSERT INTO time_entries (client_id, contract_id, description, start, source) VALUES (?, ?, '', ?, 'menubar')",
                (row[0], contract_id, now),
            )


def status_text(store: Store) -> str:
    with store.connect() as db:
        running = db.execute(
            """SELECT t.description, t.start, c.name AS client, k.name AS contract FROM time_entries t
               LEFT JOIN clients c ON c.id = t.client_id LEFT JOIN contracts k ON k.id = t.contract_id
               WHERE t.end IS NULL ORDER BY t.start DESC LIMIT 1"""
        ).fetchone()
        contracts = db.execute(
            """SELECT k.id, c.name, k.name FROM contracts k JOIN clients c ON c.id = k.client_id
               WHERE k.end_date IS NULL OR k.end_date >= date('now', '-1 day') ORDER BY c.name, k.name"""
        ).fetchall()
    clean = lambda v: str(v or "").replace("\n", " ").strip()  # noqa: E731
    lines = []
    if running:
        lines += ["state=running", f"description={clean(running['description'])}", f"client={clean(running['client'])}",
                  f"contract={clean(running['contract'])}", f"start={running['start']}"]
    else:
        lines.append("state=idle")
    lines += [f"option={row[0]}|{clean(row[1])} / {clean(row[2])}" for row in contracts]
    return "\n".join(lines) + "\n"


def main() -> None:
    if not MAC_FOLDER:
        logging.basicConfig(stream=sys.stderr, format="%(message)s")
        logging.getLogger(__name__).warning(
            "menubar sync: FREELANCE_MENUBAR_FOLDER is not set, so the Mac menu bar timer is off. "
            "Set it to an absolute folder on your Mac (e.g. /Users/<mac-username>/FreelanceTimer) "
            "in system/supervisord.conf.d/freelance-menubar.conf to turn it on."
        )
        # Stay up (so supervisord does not restart-loop) until supervisord stops the program.
        signal.pause()
        return
    store = Store(DATA_DIR)
    last_written, last_write_at = "", 0.0
    while True:
        try:
            names = list_commands()
            if names is None:
                time.sleep(OFFLINE_BACKOFF_SECONDS)
                continue
            for name in names:
                code, body = curl(url("commands", name))
                if code == 200:
                    apply_command(store, body.decode(errors="replace").strip())
                curl("-X", "DELETE", url("commands", name))
            text = status_text(store)
            if text != last_written or time.time() - last_write_at > HEARTBEAT_SECONDS:
                code, _ = curl("-X", "PUT", "--data-binary", "@-", url("status.txt"), data=text.encode())
                if code in (200, 201, 204):
                    last_written, last_write_at = text, time.time()
        except Exception as error:  # keep the loop alive through a bad file or a dropped connection
            print(f"menubar sync: {error}", file=sys.stderr, flush=True)
            time.sleep(OFFLINE_BACKOFF_SECONDS)
            continue
        time.sleep(POLL_SECONDS)


if __name__ == "__main__":
    main()
