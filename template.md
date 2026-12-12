---
title: "Margin"
description: "Time tracking, clients, contracts and monthly invoices for freelancers, with a Mac menu bar timer."
thumbnail: "template.svg"
version: v1
format: v2
---

# Margin

This file is the manifest for the **Margin** template (slug:
`margin`). It is the one document a future agent reads to understand,
present, and adapt this template. If you are an agent in a workspace that was
created from this template, this file is your script: read all of it, then
follow "How to adapt it" below.

## What it is

Time tracking, clients, contracts and monthly invoices for freelancers, with a Mac menu bar timer.

Margin is a small business back office for a freelancer, opened as a window in the workspace. You enter your business details once in Settings (the name you go by, your legal name, address, how clients can pay you, and the invoice email wording), add clients and their contracts (rate, billing basis, weekly hour cap, start and end dates, who receives invoices and who is copied), and track time against a contract with a start/stop timer or by adding entries by hand. At the end of each month it generates one invoice per contract from the tracked hours, which you can edit, print or save as a PDF, and send with a ready-made email that opens in your mail app. Describing a contract in plain words ("Acme Co, design work at $120 an hour, up to 20 hours a week...") and pressing **Fill in for me** drafts the contract form with Claude. An optional Mac menu bar timer (a SwiftBar/xbar plugin) shows the running timer and starts or stops it from the Mac's menu bar.

## How it works

The snapshot includes these paths (each is a repo-root-relative path copied
from the original agent onto a clean default-workspace-template base):

- `system/apps/freelance/`
- `system/supervisord.conf.d/freelance.conf`
- `system/supervisord.conf.d/freelance-menubar.conf`

- `system/apps/freelance/` -- the Margin app: a Flask server (`src/freelance/runner.py`, port 8084) serving a single-page web UI (`src/freelance/assets/`) and a JSON API for clients, notes, contracts, uploaded contract documents, time entries, the timer and invoices. `store.py` keeps everything in a SQLite database under `data/.apps/freelance/` (created empty on first start; no data ships). `invoicing.py` builds monthly invoices from tracked hours, `printing.py` renders the printable invoice and its PDF with WeasyPrint, `contract_draft.py` turns a plain-words description into contract fields with one keyless `claude -p` call (through the copied `claude_p.py` helper, model `claude-haiku-4-5`), and `menubar_sync.py` is the menu bar sidecar. `menubar/freelance.5s.sh` is the SwiftBar/xbar plugin the user installs on their Mac; it never runs in the workspace. `app.toml` registers the window (display name "Margin") and names the sidecar as part of the app.
- `system/supervisord.conf.d/freelance.conf` -- the `freelance` program: syncs the app's own uv project, registers port 8084 with `forward_port.py`, and runs the server. The shell stops it a minute after its last window closes and starts it on the next request.
- `system/supervisord.conf.d/freelance-menubar.conf` -- the `freelance-menubar` program, always on. It reads and writes a folder on the user's Mac (`status.txt` with the running timer and the contracts the menu can start, and `commands/` with one file per click) through Imbue Studio's file server via `latchkey curl`, polling every few seconds while the Mac is reachable. The folder is the `FREELANCE_MENUBAR_FOLDER` environment setting in this file; while it is unset the program logs one line and idles, and the app works without it.

## Recipe

This template is version `v1`. It is not a fork of the
workspace it came from -- it is DERIVED from it by a recipe: include these
paths, leave these out, apply these published-version rules. An update re-runs
the recipe against the current workspace and publishes the result as the next
version, so anything excluded stays excluded even though it still exists in the
source workspace.

The recipe is machine-read, so it lives in the sibling
[`template.toml`](template.toml) -- its `[recipe]` table -- along with
the structured requirements and the environment this template needs
installed. That file is authoritative for all of it; this one holds the prose.

## Requirements

Everything the adopting agent must deal with before this template is really
theirs. Two kinds of entry, handled at different times:

- **Activation** -- what must be SET UP before anything runs, in the
  machine-readable `requires_` forms below. The adopting agent acts on these
  ITSELF, first, before asking anything.
- **Adaptation** -- what must be DECIDED or REWIRED, in prose. Worked through
  interactively with the user, after activation.


- requires_llm: keyless -- the contract "Fill in for me" button calls Claude through `claude -p` on the workspace's signed-in Claude account (no API key); an adopter who prefers a keyed `ANTHROPIC_API_KEY` path can switch `contract_draft.py` per the use-ai-integration skill. Everything else works without Claude.

Adaptation:

- **Mac menu bar timer (optional).** Off as published: the folder on the Mac is not set. To turn it on, the user installs SwiftBar or xbar on their Mac and copies `system/apps/freelance/menubar/freelance.5s.sh` into its plugin folder (executable); the agent sets `environment=FREELANCE_MENUBAR_FOLDER="/Users/<their-mac-username>/FreelanceTimer"` in `system/supervisord.conf.d/freelance-menubar.conf` (an absolute path -- the files API rejects `~/...`; the plugin uses `$HOME/FreelanceTimer`), asks the user, through a file-sharing permission request, for WRITE access to that folder on their Mac, then runs `supervisorctl reread && supervisorctl update`. Skip entirely if the user has no Mac or does not want it.
- **Business details.** The app ships empty. The user fills in Settings (name, legal business name, address, payment methods, currency, invoice email template) before the first invoice; then adds clients and contracts.

## Environment

What this template needs INSTALLED, beyond what the template already has.
Declared in `template.toml`'s `[environment]` table; an adopting agent
converges it at ITS OWN pinned apt snapshot timestamp, so package versions come
out consistent with the rest of that agent's environment rather than frozen to
whatever this publisher happened to have.

- libpango-1.0-0, libpangoft2-1.0-0: WeasyPrint (a Python dependency of the app) needs Pango to render the invoice PDF. Many workspaces already have them.

Everything else (`claude`, `latchkey`, `uv`) is part of the stock workspace; the app's Python dependencies install into its own uv project when its program starts.

## How to adapt it

Instructions for the NEXT agent -- the one adapting this template into a
new agent. This is the `use-template` skill's template path; in short:

1. Read this entire file first, especially "Requirements" below. It holds two
   kinds of entry and they are handled at different times: the machine-readable
   `requires_` lines are ACTIVATION (set them up before anything runs), and
   the prose bullets are ADAPTATION (decide or rewire them afterwards).
2. Present the template to the user in plain, non-technical language: what
   it is, what it does, and what it needs from them (name the activation
   requirements).
3. Ask whether they want to use the same connectors (e.g. their own Slack).
   If YES: ACTIVATE FIRST -- initiate every `requires_permission` line NOW
   via a latchkey permission request (see the `connect-external-service` skill; the request
   opens the approval/login flow in the Imbue Studio app), wire up any
   `requires_secret` values, start the services, and get the app showing
   THE USER'S OWN DATA. Done for a data-backed app means the user can open it
   and see their own data -- NOT that a service starts or an endpoint returns
   200. Then tell them it is live and to take a look.
4. Only AFTER that (or immediately, if they chose different connectors -- the
   swap is then the first adaptation) ask: "How do you want to adapt it?"
5. Work through each requirement interactively, one at a time. Translate each
   into plain language, ask for a decision only when you genuinely need one,
   and resolve the obvious ones yourself.
6. When done, append a dated entry to "Adaptation history" below (never
   rewrite earlier entries) and commit.

## Publication history

This template's changelog: what each published version changed. The PUBLISHER
appends one entry per version (newest last); earlier entries are never rewritten.
This is distinct from "Adaptation history" below, which is the ADOPTERS' log.

### v1 (2026-12-10) -- first publish: the Margin app (time tracking, clients, contracts, monthly invoices, AI contract drafting) and its optional Mac menu bar timer sidecar.

## Adaptation history

Each agent that adapts this template appends one dated entry below. Earlier
entries are never rewritten.
