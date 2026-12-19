"""Keeps the Mac menu bar timer and the Freelance timer in step, through a folder on the user's Mac.

The folder (``~/FreelanceTimer`` on the Mac) is reached through Imbue Studio's file server, so it only answers
while the Mac is awake and Imbue Studio is running -- which is exactly when the menu bar is on screen.

- ``status.txt``  written here: whether a timer is running, what it is, when it started, and the contracts
                  the menu can start a timer on. Rewritten when anything changes, and at least once a minute
                  so the menu bar can tell a live connection from a stale one.
- ``commands/``   written by the menu bar: one small file per click (``stop <time>`` or
                  ``start <contract id> <time>``, times in the Mac's local time). Applied here, then deleted.

Runs as its own supervised program (``freelance-menubar``) so it keeps working while the app's window is closed.

Which folder: the ``FREELANCE_MENUBAR_FOLDER`` environment variable, else ``"folder"`` in ``menubar.json`` in the
app's data directory (the folder's absolute path on the Mac, such as ``/Users/<you>/FreelanceTimer``). With
neither set the menu bar sync is off: the program stays up and checks again every minute.
"""

import json
import logging
import os
import re
import signal
import sqlite3
import subprocess
import threading
import time
import urllib.parse
from pathlib import Path
from types import FrameType

from freelance.store import Store

FILES = "http://latchkey-self.invalid/minds-api-proxy/api/v1/files"
DATA_DIR = Path(os.environ.get("FREELANCE_DATA_DIR", "data/.apps/freelance"))
POLL_SECONDS = 3
HEARTBEAT_SECONDS = 60
OFFLINE_BACKOFF_SECONDS = 30
# How often to look again for the folder setting while the menu bar sync is off.
UNCONFIGURED_SECONDS = 60

logger = logging.getLogger("freelance.menubar_sync")
# Set when supervisord asks the program to stop; the loop waits on it between passes.
_STOP = threading.Event()


def mac_folder(data_dir: Path) -> str:
    """The Mac folder the menu bar plugin uses, or "" when none is set (the menu bar sync is then off)."""
    folder = os.environ.get("FREELANCE_MENUBAR_FOLDER", "").strip()
    if not folder:
        config = data_dir / "menubar.json"
        if config.is_file():
            loaded = json.loads(config.read_text() or "{}")
            folder = str(loaded.get("folder") or "").strip() if isinstance(loaded, dict) else ""
    return folder.rstrip("/")


def url(folder: str, *parts: str) -> str:
    return FILES + urllib.parse.quote(folder + "/" + "/".join(parts))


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


def list_commands(folder: str) -> list[str] | None:
    code, body = curl("-X", "PROPFIND", "-H", "Depth: 1", url(folder, "commands") + "/")
    if code == 404:
        curl("-X", "MKCOL", url(folder, "commands") + "/")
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


def sync_once(store: Store, folder: str, written: tuple[str, float]) -> tuple[float, tuple[str, float]]:
    """One pass: apply the menu bar's clicks, then rewrite the status file if it changed or went stale.

    ``written`` is the status text last written and when. Returns how long to wait before the next pass
    (longer while the Mac is out of reach) and the updated ``written``.
    """
    names = list_commands(folder)
    if names is None:
        return OFFLINE_BACKOFF_SECONDS, written
    for name in names:
        code, body = curl(url(folder, "commands", name))
        if code == 200:
            apply_command(store, body.decode(errors="replace").strip())
        curl("-X", "DELETE", url(folder, "commands", name))
    text = status_text(store)
    last_written, last_write_at = written
    if text != last_written or time.time() - last_write_at > HEARTBEAT_SECONDS:
        code, _ = curl("-X", "PUT", "--data-binary", "@-", url(folder, "status.txt"), data=text.encode())
        if code in (200, 201, 204):
            written = (text, time.time())
    return POLL_SECONDS, written


def _request_stop(signum: int, frame: FrameType | None) -> None:
    """supervisord stopping the program: finish the current pass and exit cleanly."""
    _STOP.set()


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    signal.signal(signal.SIGTERM, _request_stop)
    store = Store(DATA_DIR)
    written = ("", 0.0)
    delay = 0.0
    while not _STOP.wait(delay):
        try:
            folder = mac_folder(DATA_DIR)
            if not folder:
                delay = UNCONFIGURED_SECONDS
                continue
            delay, written = sync_once(store, folder, written)
        except (subprocess.SubprocessError, OSError, sqlite3.Error, ValueError) as error:
            # Keep the loop alive through a bad command file or a dropped connection.
            logger.warning("menubar sync: %s", error)
            delay = OFFLINE_BACKOFF_SECONDS


if __name__ == "__main__":
    main()
