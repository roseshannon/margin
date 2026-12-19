"""Turn a contract described in plain words into the contract form's fields, with one Claude call."""

import json
import re
from datetime import date
from typing import Any

from freelance.claude_p import claude_p_completion
from freelance.errors import ContractDraftError

# The model that reads the description. A one-line change to switch.
DRAFT_MODEL = "claude-haiku-4-5"

SYSTEM = """You fill in a freelancer's contract form from their own description of the contract.
Reply with one JSON object and nothing else, with exactly these keys:
- "client_id": the id of the matching client from the list, or null if none matches
- "name": a short contract name, 1 to 4 words, like "Website retainer" or "Agent work"; "General" if nothing specific is said
- "rate_type": "hourly", "monthly" (a flat fee every month), or "fixed" (one price for the whole project)
- "rate": the number only (dollars per hour, per month, or for the project); null if not said
- "hour_cap": the most hours per WEEK as a number, converting a monthly cap to weekly by dividing by 4.33; null if not said
- "billing_email": the email invoices go to; prefer a contact the description names, else the client's billing or accounts-payable contact, else null
- "cc_emails": other emails to copy, comma separated; "" if none
- "start_date": "YYYY-MM-DD" or null
- "end_date": "YYYY-MM-DD" if it has a clear end, else null (ongoing)
- "notes": anything else worth keeping from the description (scope, deliverables, special terms), in plain sentences; "" if nothing
Resolve relative dates ("next Monday", "end of March", "for 3 months") against today's date. Never invent facts that are not in the description."""


def draft_contract(description: str, clients: list[dict[str, Any]], today: date) -> dict[str, Any]:
    roster = [
        {"id": c["id"], "name": c["name"], "contacts": json.loads(c["contacts"] or "[]") if isinstance(c["contacts"], str) else c["contacts"]}
        for c in clients
    ]
    prompt = (
        f"Today is {today.isoformat()} ({today.strftime('%A')}).\n\n"
        f"Clients:\n{json.dumps(roster, indent=1)}\n\n"
        f"The freelancer's description of the contract:\n{description.strip()}"
    )
    result = claude_p_completion(prompt, system=SYSTEM, model=DRAFT_MODEL)
    match = re.search(r"\{.*\}", result.text, re.S)
    if not match:
        raise ContractDraftError("Couldn't read that description. Try saying the client, the rate, and how you bill.")
    data = json.loads(match.group(0))
    ids = {c["id"] for c in clients}
    if data.get("client_id") not in ids:
        data["client_id"] = None
    if data.get("rate_type") not in ("hourly", "monthly", "fixed"):
        data["rate_type"] = "hourly"
    return {k: data.get(k) for k in ("client_id", "name", "rate_type", "rate", "hour_cap", "billing_email", "cc_emails", "start_date", "end_date", "notes")}
