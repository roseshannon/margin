<p align="center">
  <img alt="Margin" src="template.svg" width="480">
</p>

# Margin

<p align="center">
  <a href="https://studio.imbue.com/open?git_url=https://github.com/roseshannon/margin"><img alt="Open in Imbue Studio" height="64" src="https://img.shields.io/badge/Open%20in%20Imbue%20Studio-D8D1C0?style=for-the-badge"></a>
</p>

Didn't work? Create a Studio workspace and paste this to your agent:
` /use-template https://github.com/roseshannon/margin`

## Why you care

Freelancing means remembering to start a timer, keeping each client's rate and hour cap straight, and turning a month of hours into an invoice and an email on the first of the month. Margin keeps all of that in one window, so a month of tracked time becomes a correct invoice in a couple of clicks.

## How to use it

Open **Margin** from the workspace. Then:

1. **Settings** -- enter the name you go by, your legal business name, address, how clients can pay you (bank transfer, Zelle, PayPal, Venmo, card link, check), currency, payment terms, sales tax, late fee, and the subject and sign-off of invoice emails. These appear on every invoice.
2. **Clients** -- add each client with their billing address, the people who receive invoices and who is copied, and running notes.
3. **Contracts** -- add a contract per client: hourly or fixed rate, weekly hour cap, start and end dates, and any signed documents. Or describe it in plain words (*"Acme Co, design work at $120 an hour, up to 20 hours a week, starting next Monday, invoices to Jordan and copy AP"*) and press **Fill in for me** to have Claude fill the form.
4. **Track time** -- start the timer on a contract when you begin and stop it when you finish, or add and edit entries by hand. The week view shows hours against each contract's cap.
5. **Invoices** -- each month, generate invoices from the tracked hours (one per contract), adjust lines if needed, then print or save it as a PDF and open the ready-made email in your mail app (or copy it). **Rebuild from hours** refreshes an invoice after you fix an entry.

**Optional: Mac menu bar timer.** Install [SwiftBar](https://swiftbar.app) (or xbar) on your Mac, copy `system/apps/freelance/menubar/freelance.5s.sh` into its plugin folder, and ask your agent to turn the menu bar timer on. It sets `FREELANCE_MENUBAR_FOLDER` to `/Users/<your-mac-username>/FreelanceTimer` and asks you to allow the workspace to read and write that folder on your Mac. The menu bar then shows the running timer and starts or stops it while Imbue Studio is open.

## Ideas for making it yours

- Add currencies beyond USD, EUR, GBP and CAD to Settings.
- Change the "Fill in for me" model in `contract_draft.py`, or teach it your usual contract terms.
- Send invoice emails straight from the app through your mail account, with the PDF attached.
- Add a yearly summary page of income per client for tax time.
- Start the timer from your phone by opening Margin through a sharing link.

## What this is

This repository is a published **Imbue Studio template**: a clean, bootable
snapshot of what an agent built, ready to adapt into your own. It is NOT the
generic workspace template -- it is this specific project.

[`template.md`](template.md) is the full manifest -- what it is, how it
works, what it needs to run, and what to adapt -- with the
machine-readable half (recipe, requirements, and the environment it needs
installed) in [`template.toml`](template.toml).
