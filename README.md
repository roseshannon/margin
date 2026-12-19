# Margin

Margin keeps the business side of freelance work in one place: a timer, your clients and contracts, and the invoice you send each month.

<p align="center">
  <a href="https://studio.imbue.com/open?kind=app&amp;git_url=https://github.com/roseshannon/margin"><img alt="Open in Imbue Studio" height="64" src="https://img.shields.io/badge/Open%20in%20Imbue%20Studio-D8D1C0?style=for-the-badge"></a>
</p>

Or paste this into a workspace's chat:

    /install-app https://github.com/roseshannon/margin

## Why you would want it

Freelancers lose money in the gaps: hours that never got logged, a monthly invoice sent late, a contract's terms buried in an email. Margin tracks the time against each contract and turns it into a ready-to-check invoice each month, so billing takes minutes, not an afternoon.

## How to use it

- **Track time.** Start the timer on a contract, or add and edit entries on the week calendar. Each client gets its own color.
- **Clients and contracts.** Keep each client's contacts, address, notes and documents. A contract has a rate (hourly, monthly or fixed), an optional weekly hour cap, who invoices go to and who is copied. Instead of filling in the form, you can describe the contract in plain words ("Acme, design work at $120 an hour, up to 20 hours a week, starting next Monday, invoices to Dana") and Margin fills it in for you.
- **Monthly invoices.** Once your invoice day passes, Margin drafts last month's invoices from the hours logged (or the monthly or fixed fee), each with an email ready to go. Check it, download the PDF, send it, then mark it sent and later paid. A one-off invoice can be set to repeat every month.
- **Settings.** Your business details, payment methods (bank, Zelle, PayPal, Venmo, card, check), tax, payment terms and late fee appear on every invoice. A free-form preferences note tells your assistant how you like invoices and emails handled.
- **Mac menu bar timer (optional).** A SwiftBar or xbar plugin, in this repository's `menubar/` folder, shows the running timer in your Mac's menu bar and starts or stops it with a click.

## What it needs

- **An AI model, for one feature.** Filling in a contract from a description makes one call to Claude through your workspace's Claude sign-in. Everything else works without it.
- **For the menu bar timer only:** a Mac with SwiftBar or xbar, and permission for the workspace to read and write the `~/FreelanceTimer` folder on that Mac. Setting it up tells Margin where that folder is; until then the menu bar sync stays off.
- Margin does not send email itself: you send each invoice from your own mail, or ask your assistant to.
- It is an Imbue Studio app and runs inside an Imbue Studio workspace.

## Ideas for making it yours

- Change the invoice layout or colors to match your brand.
- Add a currency or tax rule your clients need, such as VAT per client.
- Have your assistant send each invoice email from your mail account once you have checked it.
- Add a weekly summary of hours against each contract's cap.
- Import past time entries from another time tracker you used.

## License

MIT
