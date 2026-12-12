"""The printable invoice: the page the user saves as a PDF and attaches to the email."""

from datetime import date
from html import escape
from pathlib import Path
from typing import Any

from weasyprint import HTML

from freelance.invoicing import money

FONTS = Path(__file__).parent / "assets" / "fonts"


def _fmt_date(value: str) -> str:
    d = date.fromisoformat(value)
    return f"{d.strftime('%b')} {d.day}, {d.year}"


def _long_date(value: str) -> str:
    d = date.fromisoformat(value)
    return f"{d.strftime('%B')} {d.day}, {d.year}"


def invoice_html(invoice: dict[str, Any], client: dict[str, Any], contract: dict[str, Any] | None, settings: dict[str, Any], auto_print: bool, font_base: str = "/assets/fonts/", embed: bool = False) -> str:
    cur = settings.get("currency", "USD")
    e = lambda v: escape(str(v or ""))  # noqa: E731
    lines_html = lambda xs: "<br>".join(e(x) for x in xs if x)  # noqa: E731
    # The legal name heads the sender block, as it should on a bill; the name you go by stands in when there is none.
    sender = settings.get("legal_name") or settings.get("business_name") or settings.get("your_name")
    address = (settings.get("address") or "").splitlines()
    contact = [settings.get("phone"), settings.get("email")]
    rows = []
    hourly = any(line.get("hours") is not None for line in invoice["lines"])
    for line in invoice["lines"]:
        hours = "" if line.get("hours") is None else f"{line['hours']:g}"
        rate = "" if line.get("rate") is None else money(line["rate"], cur)
        rows.append(
            f"<tr><td><strong>{e(line['description'])}</strong>{('<div class=details>' + e(line['details']) + '</div>') if line.get('details') else ''}</td>"
            + (f"<td class=c>{hours}</td><td class=n>{rate}</td>" if hourly else "")
            + f"<td class=n>{money(line['amount'], cur)}</td></tr>"
        )
    head = "<tr><th>Items</th>" + ("<th class=c>Hours</th><th class=n>Rate</th>" if hourly else "") + "<th class=n>Amount</th></tr>"
    totals = ""
    if invoice["tax"]:
        totals += f"<tr><th>Subtotal:</th><td>{money(invoice['subtotal'], cur)}</td></tr>"
        totals += f"<tr><th>Tax ({e(settings.get('tax_rate'))}%):</th><td>{money(invoice['tax'], cur)}</td></tr>"
    totals += f"<tr><th>Total:</th><td>{money(invoice['total'], cur)}</td></tr>"
    totals += f"<tr class=due><th>Amount Due ({e(cur)}):</th><td>{money(invoice['total'], cur)}</td></tr>"
    late = f"<p class=muted>Late payments add {e(settings['late_fee'])}% per month after the due date.</p>" if float(settings.get("late_fee") or 0) else ""
    note = f"<p class=muted>{e(settings.get('invoice_note'))}</p>" if settings.get("invoice_note") else ""
    bill_address = (client.get("address") or "").splitlines()
    period = f"{_fmt_date(invoice['period_start'])} - {_fmt_date(invoice['period_end'])}" if invoice.get("period_start") and invoice.get("period_end") else ""
    tax_id = f"<p class=muted>Tax ID {e(settings['tax_id'])}</p>" if settings.get("tax_id") else ""
    return f"""<!doctype html><html><head><meta charset=utf-8><title>{e(invoice['number'])}</title>
<style>
  @font-face {{ font-family: "Nunito Sans"; font-weight: 400; src: url("{font_base}nunito-sans-400.woff2") format("woff2"); }}
  @font-face {{ font-family: "Nunito Sans"; font-weight: 600; src: url("{font_base}nunito-sans-600.woff2") format("woff2"); }}
  @font-face {{ font-family: "Nunito Sans"; font-weight: 700; src: url("{font_base}nunito-sans-700.woff2") format("woff2"); }}
  @page {{ size: letter; margin: 0.5in 0; }}
  body {{ font-family: "Nunito Sans", "Avenir Next", Avenir, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #111; margin: 0; background: #f4f4f6; }}
  .paper {{ background: #fff; width: 760px; margin: 32px auto; padding: 36px 0 48px; border-radius: 8px; font-size: 12px; line-height: 1.5; overflow: hidden; }}
  .pad {{ padding: 0 28px; }}
  p {{ margin: 0; }}
  .muted {{ color: #6b7076; }}
  .from {{ text-align: right; }}
  h1 {{ margin: 0 0 18px; font-size: 36px; font-weight: 400; letter-spacing: 0.01em; line-height: 1; }}
  .from p + p {{ margin-top: 12px; }}
  hr {{ border: none; border-top: 1px solid #e3e4e2; margin: 14px 0 0; }}
  .meta {{ display: flex; justify-content: space-between; gap: 24px; padding-top: 16px; padding-bottom: 14px; }}
  .label {{ color: #8a8f94; text-transform: uppercase; letter-spacing: 0.02em; }}
  .meta p + p {{ margin-top: 12px; }}
  .facts {{ border-collapse: collapse; align-self: flex-start; }}
  .facts th {{ text-align: right; font-weight: 600; padding: 2px 10px 2px 18px; white-space: nowrap; }}
  .facts td {{ padding: 2px 18px 2px 0; white-space: nowrap; }}
  .facts tr.due th, .facts tr.due td {{ background: #f2f3f2; font-weight: 600; padding-top: 4px; padding-bottom: 4px; }}
  .items {{ width: 100%; border-collapse: collapse; }}
  .items th {{ background: #444; color: #fff; font-weight: 600; text-align: left; padding: 9px 12px; border-left: 1px solid #5a5a5a; }}
  .items th:first-child {{ border-left: none; }}
  .items td {{ padding: 10px 12px 12px; vertical-align: top; border-bottom: 3px solid #e3e4e2; }}
  .items th:first-child, .items td:first-child {{ padding-left: 28px; }}
  .items th:last-child, .items td:last-child {{ padding-right: 28px; }}
  .items .n {{ text-align: right; }}
  .items .details {{ max-width: 340px; white-space: pre-line; }}
  .items .c {{ text-align: center; }}
  .n, .c, .totals td {{ font-variant-numeric: tabular-nums; white-space: nowrap; }}
  .totals {{ margin: 18px 28px 0 auto; border-collapse: collapse; }}
  .totals th {{ text-align: right; font-weight: 600; padding: 4px 36px 4px 0; }}
  .totals td {{ text-align: right; padding: 4px 0; }}
  .totals tr.due th, .totals tr.due td {{ font-weight: 700; border-top: 3px solid #e3e4e2; padding-top: 10px; }}
  .totals tr:nth-last-child(2) th, .totals tr:nth-last-child(2) td {{ padding-bottom: 10px; }}
  .foot {{ margin-top: 28px; }}
  .foot p + p {{ margin-top: 6px; }}
  /* Inside Margin the page is shown whole and scaled to fit, never reflowed to the column. */
  body.embed {{ background: #fff; }}
  body.embed .paper {{ margin: 0; border-radius: 0; }}
  @media print {{ body {{ background: #fff; }} .paper {{ margin: 0; padding-top: 0; width: auto; border-radius: 0; }} .items th, .facts tr.due th, .facts tr.due td {{ -webkit-print-color-adjust: exact; print-color-adjust: exact; }} }}
</style></head><body{' class=embed' if embed else ''}><div class=paper>
<div class="pad from"><h1>INVOICE</h1>
<p><strong>{e(sender)}</strong>{('<br>' + lines_html(address)) if any(address) else ''}</p>
{f'<p>{lines_html(contact)}</p>' if any(contact) else ''}{tax_id}</div>
<hr>
<div class="pad meta"><div><p><span class=label>Bill to</span><br><strong>{e(client['name'])}</strong>{('<br>' + lines_html(bill_address)) if any(bill_address) else ''}</p>
{f"<p>{e(invoice.get('email_to'))}</p>" if invoice.get('email_to') else ''}</div>
<table class=facts>
<tr><th>Invoice Number:</th><td>{e(invoice['number'])}</td></tr>
<tr><th>Invoice Date:</th><td>{_long_date(invoice['issued_date'])}</td></tr>
<tr><th>Payment Due:</th><td>{_long_date(invoice['due_date'])}</td></tr>
{f"<tr><th>For Work:</th><td>{period}</td></tr>" if period else ""}
<tr class=due><th>Amount Due ({e(cur)}):</th><td>{money(invoice['total'], cur)}</td></tr>
</table></div>
<table class=items>{head}{''.join(rows)}</table>
<table class=totals>{totals}</table>
{f'<div class="pad foot">{late}{note}</div>' if late or note else ''}
</div>{'<script>window.addEventListener("load", () => window.print());</script>' if auto_print else ''}</body></html>"""


def invoice_pdf(invoice: dict[str, Any], client: dict[str, Any], contract: dict[str, Any] | None, settings: dict[str, Any]) -> bytes:
    """The same invoice page, rendered to a PDF with the bundled typeface so it looks the same on any computer."""
    html = invoice_html(invoice, client, contract, settings, auto_print=False, font_base=FONTS.absolute().as_uri() + "/")
    return HTML(string=html).write_pdf()
