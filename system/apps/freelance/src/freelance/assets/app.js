"use strict";
// Margin (the freelance app): time, clients, contracts, documents, and monthly invoices. Everything here reads and writes the
// app's own API; nothing is sample data.

// ---------- small helpers ----------
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pad = (n) => String(n).padStart(2, "0");
const isoDate = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
const isoLocal = (d) => isoDate(d) + "T" + pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds());
const parseLocal = (s) => { const [d, t = "00:00:00"] = s.split("T"); const [y, m, dd] = d.split("-").map(Number); const [hh, mm, ss = 0] = t.split(":").map(Number); return new Date(y, m - 1, dd, hh, mm, ss); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const sameDay = (a, b) => a.toDateString() === b.toDateString();
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const short = (d) => d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
const longDate = (s) => { if (!s) return ""; const d = parseLocal(s); return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }); };
const dur = (h) => { const mins = Math.round(h * 60); return Math.floor(mins / 60) + ":" + pad(mins % 60); };
const hrs = (h) => (Math.round(h * 100) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 });
const clockFmt = (secs) => Math.floor(secs / 3600) + ":" + pad(Math.floor((secs % 3600) / 60)) + ":" + pad(Math.floor(secs % 60));
const hoursBetween = (a, b) => Math.max(0, (b - a) / 3600000);
const fmtHour = (h) => { const hh = Math.floor(h), mm = Math.round((h - hh) * 60); return ((hh + 11) % 12 + 1) + (mm ? ":" + pad(mm) : "") + (hh >= 12 ? "pm" : "am"); };
const monday = (d) => addDays(startOfDay(d), -((d.getDay() + 6) % 7));
const now = () => new Date();

function money(n, withCents = true) {
  const cur = S.settings?.currency || "USD";
  const sym = { USD: "$", CAD: "$", EUR: "€", GBP: "£" }[cur] || "";
  return sym + Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: withCents ? 2 : 0, maximumFractionDigits: withCents ? 2 : 0 });
}
function moneyBig(n) {
  const [whole, cents] = Number(n || 0).toFixed(2).split(".");
  return money(Number(whole), false) + "<sup>." + cents + "</sup>";
}

const toastEl = document.createElement("div");
toastEl.className = "toast";
document.body.appendChild(toastEl);
let toastTimer;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("show"), 2600);
}

async function api(method, url, body, isForm) {
  const opts = { method, headers: {}, keepalive: !isForm && body !== undefined && JSON.stringify(body).length < 60000 };
  if (body !== undefined) {
    if (isForm) opts.body = body;
    else { opts.body = JSON.stringify(body); opts.headers["Content-Type"] = "application/json"; }
  }
  const res = await fetch(url, opts);
  let data = null;
  try { data = await res.json(); } catch (_) { /* not json */ }
  if (!res.ok) {
    const msg = (data && data.error) || "That didn't work. Try again.";
    throw new Error(msg);
  }
  return data;
}

// ---------- saving ----------
// Typing saves a moment after you stop. Every pending save is keyed (one per field or record), so editing one
// field never cancels another's save, and all of them are sent at once when the page is hidden or closed, the
// page changes, or a panel closes.
const pendingSaves = new Map(); // key -> {timer, run}
function saveLater(key, run, ms = 500) {
  const old = pendingSaves.get(key);
  if (old) clearTimeout(old.timer);
  const entry = { run, timer: setTimeout(() => { pendingSaves.delete(key); run().catch((e) => toast("Couldn't save: " + e.message)); }, ms) };
  pendingSaves.set(key, entry);
}
function flushSaves() {
  const all = [...pendingSaves.values()];
  pendingSaves.clear();
  return Promise.all(all.map((p) => { clearTimeout(p.timer); return p.run().catch((e) => toast("Couldn't save: " + e.message)); }));
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushSaves(); });
window.addEventListener("pagehide", flushSaves);
window.addEventListener("beforeunload", (ev) => { if (pendingSaves.size) { flushSaves(); ev.preventDefault(); } });
// Text typed somewhere that has no record yet (the timer before Start, a note before Add note) is kept on
// this device until it becomes one.
const draftKey = (k) => "freelance-draft-" + k;
const getDraft = (k) => localStorage.getItem(draftKey(k)) || "";
const setDraft = (k, v) => (v ? localStorage.setItem(draftKey(k), v) : localStorage.removeItem(draftKey(k)));

// ---------- state ----------
const S = { clients: [], contracts: [], documents: [], notes: [], invoices: [], settings: {}, preferences: "", running: null, entry_span: {} };
const clientById = (id) => S.clients.find((c) => c.id === id);
const contractById = (id) => S.contracts.find((c) => c.id === id);
const colorOf = (clientId) => "c-" + (clientById(clientId)?.color || "none");
let currentPage = "time";

async function loadState() {
  Object.assign(S, await api("GET", "/api/state"));
  $("#brand-name").textContent = S.settings.business_name || S.settings.legal_name || S.settings.your_name || "Margin";
  renderIdentity();
}

// Initials from a name, ignoring company endings: "Jane Doe Studio LLC" -> "JD", "Northwind" -> "N".
function initialsOf(name) {
  const words = String(name || "").replace(/[.,]/g, " ").split(/\s+/).filter((w) => w && !/^(llc|inc|ltd|co|corp|corporation|company|limited|gmbh|plc|pllc|lp|llp)$/i.test(w));
  return words.slice(0, 2).map((w) => w[0].toUpperCase()).join("");
}
// Top left: the business's initials. Top right: your photo, or your initials until you add one.
function renderIdentity() {
  const s = S.settings;
  const biz = initialsOf(s.business_name || s.legal_name) || initialsOf(s.your_name) || "F";
  document.documentElement.style.setProperty("--brand-initials", JSON.stringify(biz));
  const av = $("#avatar");
  const mine = initialsOf(s.your_name);
  if (s.profile_image) av.innerHTML = '<img src="/api/profile-image?v=' + encodeURIComponent(s.profile_image) + '" alt="' + esc(s.your_name || "Profile photo") + '">';
  else av.textContent = mine;
  av.hidden = !s.profile_image && !mine;
  av.title = s.your_name || "";
}

async function refresh() {
  invalidateEntries();
  await loadState();
  renderAll();
}

function renderAll() {
  renderTimer();
  renderTime();
  renderClients();
  if ($("#contract-drawer").classList.contains("open") && openContractId) renderContractDetail(openContractId);
  renderInvoices();
  if ($("#invoice-detail").classList.contains("active") && openInvoiceId) renderInvoiceDetail(openInvoiceId);
  if ($("#client-drawer").classList.contains("open") && openClientId) renderClientDrawer(openClientId);
  if (currentPage === "settings" && !settingsRendered) renderSettings();
  if (currentPage === "scheduled") renderScheduled();
}

// ---------- navigation ----------
const navButtons = $$("nav button[data-page]");
function showPage(name) {
  flushSaves();
  closeDrawers();
  currentPage = name;
  $$(".page").forEach((p) => p.classList.toggle("active", p.id === "page-" + name));
  navButtons.forEach((b) => b.classList.toggle("active", b.dataset.page === name));
  $$("#page-" + name + " .detail").forEach((d, i) => d.classList.toggle("active", i === 0));
  if (name === "settings") renderSettings();
  if (name === "time") renderTime();
  if (name === "scheduled") renderScheduled();
  window.scrollTo(0, 0);
}
navButtons.forEach((b) => b.addEventListener("click", () => showPage(b.dataset.page)));
function showDetail(pageId, detailId) {
  $$("#" + pageId + " .detail").forEach((d) => d.classList.toggle("active", d.id === detailId));
  window.scrollTo(0, 0);
}

const layoutEl = $(".layout");
const collapseBtn = $("#nav-collapse");
function setCollapsed(on) {
  layoutEl.classList.toggle("collapsed", on);
  collapseBtn.title = on ? "Expand sidebar" : "Collapse sidebar";
  collapseBtn.querySelector(".label").textContent = on ? "Expand" : "Collapse";
  localStorage.setItem("freelance-nav-collapsed", on ? "1" : "");
}
setCollapsed(localStorage.getItem("freelance-nav-collapsed") === "1");
collapseBtn.addEventListener("click", () => setCollapsed(!layoutEl.classList.contains("collapsed")));

function applyTheme(pick) {
  localStorage.setItem("freelance-theme", pick);
  const light = pick === "light" || (pick === "auto" && matchMedia("(prefers-color-scheme: light)").matches);
  document.documentElement.classList.toggle("light", light);
  $$("#theme-pick button").forEach((b) => b.classList.toggle("active", b.dataset.theme === pick));
}
matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => {
  if ((localStorage.getItem("freelance-theme") || "dark") === "auto") applyTheme("auto");
});

// ---------- drawers ----------
const scrim = document.createElement("div");
scrim.className = "scrim";
document.body.appendChild(scrim);
let openClientId = null;
// Only one side sheet shows at a time. A sheet opened from another (a form from a client, a contract from a
// client) takes its place, with a back link; closing it brings the one before back.
let formReturnsTo = null; // {kind: "client" | "contract", id}
function closeDrawers() {
  $$(".drawer.open").forEach((d) => d.classList.remove("open"));
  scrim.classList.remove("open");
  openClientId = null;
  openContractId = null;
  formReturnsTo = null;
  contractReturnsTo = null;
}
function currentSheet() {
  if ($("#client-drawer").classList.contains("open") && openClientId) return { kind: "client", id: openClientId };
  if ($("#contract-drawer").classList.contains("open") && openContractId) return { kind: "contract", id: openContractId };
  return null;
}
function sheetName(s) {
  return s.kind === "client" ? clientById(s.id)?.name : contractById(s.id)?.name;
}
function reopenSheet(s) {
  if (s.kind === "client") { openClientId = s.id; renderClientDrawer(s.id); $("#client-drawer").classList.add("open"); }
  else { openContractId = s.id; renderContractDetail(s.id); $("#contract-drawer").classList.add("open"); }
  scrim.classList.add("open");
}
function closeFormDrawer(force) {
  const form = $("#form-drawer form");
  if (!force && form && form.dataset.dirty === "1" && !confirm("You have changes that aren't saved. Close without saving them?")) return false;
  $("#form-drawer").classList.remove("open");
  if (formReturnsTo) {
    const back = formReturnsTo;
    formReturnsTo = null;
    reopenSheet(back);
    return true;
  }
  if (!$(".drawer.open")) scrim.classList.remove("open");
  return true;
}
function takeOverClientSheet() {
  formReturnsTo = currentSheet();
  if (formReturnsTo) $("#" + formReturnsTo.kind + "-drawer").classList.remove("open");
  return formReturnsTo ? '<button type="button" class="back" data-back-sheet>&larr; ' + esc(sheetName(formReturnsTo) || "Back") + "</button>" : "";
}
function openDrawer(el) {
  el.scrollTop = 0;
  el.classList.add("open");
  scrim.classList.add("open");
}
scrim.addEventListener("click", () => ($("#form-drawer").classList.contains("open") ? closeFormDrawer() : (flushSaves(), closeDrawers())));
document.addEventListener("keydown", (ev) => {
  if (ev.key !== "Escape" || cmdkEl) return;
  if ($("#form-drawer").classList.contains("open")) closeFormDrawer();
  else closeDrawers();
});

// A generic form in the right-hand drawer. fields: [{name, label, type, options, help, half, placeholder}]
function openForm({ title, fields, values = {}, submitLabel = "Save", onSubmit, onDelete, deleteLabel = "Delete", extra = "", lead = "" }) {
  const el = $("#form-drawer");
  const field = (f) => {
    const v = values[f.name] ?? f.default ?? "";
    let input;
    if (f.type === "select") input = '<select name="' + f.name + '">' + f.options.map(([val, label]) => '<option value="' + esc(val) + '"' + (String(val) === String(v) ? " selected" : "") + ">" + esc(label) + "</option>").join("") + "</select>";
    else if (f.type === "textarea") input = '<textarea name="' + f.name + '" rows="' + (f.rows || 3) + '" placeholder="' + esc(f.placeholder || "") + '">' + esc(v) + "</textarea>";
    else input = '<input name="' + f.name + '" type="' + (f.type || "text") + '" value="' + esc(v) + '" placeholder="' + esc(f.placeholder || "") + '"' + (f.step ? ' step="' + f.step + '"' : "") + ">";
    return '<label class="field">' + esc(f.label) + input + (f.help ? '<span class="help">' + esc(f.help) + "</span>" : "") + "</label>";
  };
  let body = "", i = 0;
  while (i < fields.length) {
    if (fields[i].half && fields[i + 1]?.half) { body += '<div class="two">' + field(fields[i]) + field(fields[i + 1]) + "</div>"; i += 2; }
    else { body += field(fields[i]); i += 1; }
  }
  el.innerHTML = takeOverClientSheet() + '<div class="drawer-head"><h1>' + esc(title) + '</h1><button class="icon-btn" data-close title="Close" aria-label="Close"><svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg></button></div>' +
    '<form class="form">' + lead + body + extra + '<div class="form-error"></div><div class="form-actions"><div>' +
    (onDelete ? '<button type="button" class="btn ghost-danger" data-delete>' + esc(deleteLabel) + "</button>" : "") +
    '</div><div class="row"><button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn primary">' + esc(submitLabel) + "</button></div></div></form>";
  $$("[data-close], [data-back-sheet]", el).forEach((b) => b.addEventListener("click", () => closeFormDrawer()));
  const form = $("form", el);
  form.addEventListener("input", () => (form.dataset.dirty = "1"));
  form.addEventListener("change", () => (form.dataset.dirty = "1"));
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const data = Object.fromEntries(new FormData(form).entries());
    try { await onSubmit(data, form); closeFormDrawer(true); await refresh(); }
    catch (err) { $(".form-error", el).textContent = err.message; }
  });
  if (onDelete) $("[data-delete]", el).addEventListener("click", async () => {
    if (!confirm("Delete this? This can't be undone.")) return;
    try { await onDelete(); closeFormDrawer(true); await refresh(); }
    catch (err) { $(".form-error", el).textContent = err.message; }
  });
  openDrawer(el);
  setTimeout(() => $("input, select, textarea", el)?.focus(), 50);
  return el;
}

const contractOptions = (withNone = true) => {
  const opts = withNone ? [["", "No contract"]] : [];
  S.clients.forEach((c) => S.contracts.filter((k) => k.client_id === c.id).forEach((k) => opts.push([k.id, c.name + " / " + k.name])));
  return opts;
};

// ---------- timer ----------
const timerWhat = $("#timer-what"), timerContract = $("#timer-contract"), toggle = $("#timer-toggle"), clock = $("#clock");
function renderTimer() {
  const running = S.running;
  const opts = contractOptions();
  const current = running ? String(running.contract_id ?? "") : timerContract.value;
  timerContract.innerHTML = opts.map(([v, l]) => '<option value="' + v + '">' + esc(l) + "</option>").join("");
  timerContract.value = opts.some(([v]) => String(v) === current) ? current : (localStorage.getItem("freelance-last-contract") || "");
  if (!opts.some(([v]) => String(v) === timerContract.value)) timerContract.value = "";
  if (document.activeElement !== timerWhat) timerWhat.value = running ? running.description || "" : getDraft("timer");
  toggle.textContent = running ? "Stop" : "Start";
  toggle.classList.toggle("danger", !!running);
  toggle.classList.toggle("primary", !running);
  tick();
}
function tick() {
  clock.textContent = S.running ? clockFmt((now() - parseLocal(S.running.start)) / 1000) : "0:00:00";
}
setInterval(tick, 1000);
async function startTimer() {
  await api("POST", "/api/timer/start", { description: timerWhat.value.trim(), contract_id: timerContract.value || null, now: isoLocal(now()) });
  localStorage.setItem("freelance-last-contract", timerContract.value);
  setDraft("timer", "");
  await refresh();
}
async function stopTimer() {
  await flushSaves();
  await api("POST", "/api/timer/stop", { now: isoLocal(now()) });
  timerWhat.value = "";
  await refresh();
}
toggle.addEventListener("click", () => (S.running ? stopTimer() : startTimer()).catch((e) => toast(e.message)));
timerWhat.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && !S.running) startTimer().catch((e) => toast(e.message)); });
function pushTimerEdit() {
  if (!S.running) { setDraft("timer", timerWhat.value); return; }
  const description = timerWhat.value.trim(), contract_id = timerContract.value || null;
  saveLater("timer", async () => {
    await api("PUT", "/api/timer", { description, contract_id });
    if (S.running) { S.running.description = description; S.running.contract_id = contract_id ? Number(contract_id) : null; }
    renderTime();
  });
}
timerWhat.addEventListener("input", pushTimerEdit);
timerContract.addEventListener("change", () => { localStorage.setItem("freelance-last-contract", timerContract.value); pushTimerEdit(); });

// ---------- time: entries cache ----------
const entryCache = new Map(); // "from|to" -> entries
async function entriesBetween(from, to) {
  const key = isoDate(from) + "|" + isoDate(to);
  if (!entryCache.has(key)) entryCache.set(key, await api("GET", "/api/entries?from=" + isoDate(from) + "&to=" + isoDate(addDays(to, 1))));
  return entryCache.get(key);
}
function invalidateEntries() { entryCache.clear(); }
const entryEnd = (e) => (e.end ? parseLocal(e.end) : now());
const entryHours = (e) => hoursBetween(parseLocal(e.start), entryEnd(e));
function amountFor(contractId, hours) {
  const k = contractById(contractId);
  if (!k) return null;
  if (k.rate_type === "hourly") return hours * k.rate;
  return null;
}

// ---------- time: calendar ----------
// The calendar shows one date range: a week by default, anything picked in Date range otherwise.
// Up to two weeks is drawn hour by hour; anything longer as a grid of days.
let rangeFrom = monday(now());
let rangeTo = addDays(rangeFrom, 6);
let rangeIsDefault = true;
const ROW = 36;
const MAX_DAY_COLUMNS = 14;
const WORKDAY_START_H = 8; // the hour the day view opens scrolled to

function shownDays() {
  const n = Math.round((rangeTo - rangeFrom) / 86400000) + 1;
  return Array.from({ length: n }, (_, k) => addDays(rangeFrom, k));
}
function rangeLabel(f, t) {
  if (sameDay(f, t)) return DOW[f.getDay()] + " " + short(f) + (f.getFullYear() !== now().getFullYear() ? ", " + f.getFullYear() : "");
  if (f.getDate() === 1 && t.getDate() === new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate() && f.getMonth() === t.getMonth()) return f.toLocaleDateString("en-US", { month: "long", year: "numeric" });
  return short(f) + " - " + short(t) + (t.getFullYear() !== now().getFullYear() ? ", " + t.getFullYear() : "");
}
async function showRange(f, t, isDefault = false) {
  rangeFrom = startOfDay(f);
  rangeTo = startOfDay(t);
  rangeIsDefault = isDefault;
  await renderTime();
}

async function renderTime() {
  renderStats();
  $("#range-label").textContent = rangeIsDefault ? "This week" : rangeLabel(rangeFrom, rangeTo);
  const asColumns = shownDays().length <= MAX_DAY_COLUMNS;
  $("#time-week").hidden = !asColumns;
  $("#time-month").hidden = asColumns;
  if (asColumns) await buildWeek();
  else await buildMonth();
  if (!rangeIsDefault) await renderSummary();
  else $("#range-summary").hidden = true;
}

async function renderStats() {
  const today = startOfDay(now());
  const wk = monday(today);
  const mStart = new Date(today.getFullYear(), today.getMonth(), 1);
  const from = wk < mStart ? wk : mStart;
  const entries = await entriesBetween(from, today);
  const sum = (a, b) => entries.filter((e) => parseLocal(e.start) >= a && parseLocal(e.start) < addDays(b, 1)).reduce((t, e) => t + entryHours(e), 0);
  const nextRun = nextInvoiceDate();
  let preview = [];
  try { preview = await api("GET", "/api/invoices/preview?today=" + isoDate(today)); } catch (_) { /* leave empty */ }
  const toInvoice = preview.reduce((t, d) => t + d.total, 0);
  $("#time-stats").innerHTML =
    '<div class="stat"><div class="label">This week</div><div class="value">' + hrs(sum(wk, today)) + " h</div></div>" +
    '<div class="stat"><div class="label">This month</div><div class="value">' + hrs(sum(mStart, today)) + " h</div></div>" +
    '<div class="stat"><div class="label">To invoice ' + short(nextRun) + '</div><div class="value">' + moneyBig(toInvoice) + "</div></div>";
}

function nextInvoiceDate() {
  const day = Number(S.settings.invoice_day || 1);
  const t = now();
  const thisMonth = new Date(t.getFullYear(), t.getMonth(), day);
  return t.getDate() < day ? thisMonth : new Date(t.getFullYear(), t.getMonth() + 1, day);
}

function legend(clientIds) {
  const ids = [...new Set(clientIds)];
  $("#cal-legend").innerHTML = ids.map((id) => {
    const c = clientById(id);
    return '<span><i class="sw ' + colorOf(id) + '"></i>' + esc(c ? c.name : "No client") + "</span>";
  }).join("");
}

async function buildWeek() {
  const days = shownDays();
  const first = days[0], last = days[days.length - 1];
  const entries = (await entriesBetween(first, last)).slice();
  if (S.running && !entries.some((e) => e.id === S.running.id) && parseLocal(S.running.start) >= first && parseLocal(S.running.start) < addDays(last, 1)) entries.push({ ...S.running });
  const byDay = days.map((d) => entries.filter((e) => sameDay(parseLocal(e.start), d)));
  // The whole day is always drawn, so time can be dragged in at any hour; the grid scrolls inside its frame.
  const startH = 0, endH = 24;
  let html = '<div class="week" style="grid-template-columns:52px repeat(' + days.length + ', 1fr)"><div class="corner"></div>';
  days.forEach((d, i) => {
    const tot = byDay[i].reduce((a, e) => a + entryHours(e), 0);
    html += '<div class="head' + (sameDay(d, now()) ? " today" : "") + '"><span>' + DOW[d.getDay()] + " " + d.getDate() + '</span><span class="tot">' + (tot ? dur(tot) : "") + "</span></div>";
  });
  html += '<div class="hours">';
  for (let h = startH; h < endH; h++) html += "<div>" + (h === startH ? "" : fmtHour(h)) + "</div>";
  html += "</div>";
  days.forEach((d, i) => {
    const weekend = d.getDay() === 0 || d.getDay() === 6;
    html += '<div class="col' + (weekend ? " weekend" : "") + '" data-day="' + isoDate(d) + '" style="height:' + (endH - startH) * ROW + 'px">';
    byDay[i].forEach((e) => {
      const s = parseLocal(e.start), en = entryEnd(e);
      const sh = s.getHours() + s.getMinutes() / 60;
      const eh = sameDay(s, en) ? en.getHours() + en.getMinutes() / 60 : 24;
      const top = (sh - startH) * ROW + 1, height = Math.max((eh - sh) * ROW - 2, 14);
      const k = contractById(e.contract_id);
      const title = (e.description || "(no description)") + " — " + (clientById(e.client_id)?.name || "No client") + (k ? " / " + k.name : "");
      html += '<div class="blk ' + colorOf(e.client_id) + (e.end ? "" : " live") + (height < 30 ? " short" : "") + '" data-entry-id="' + e.id + '" style="top:' + top + "px;height:" + height + 'px" title="' + esc(title) + '">' +
        '<div class="t"><span>' + fmtHour(sh) + " - " + (e.end ? fmtHour(eh) : "now") + '</span><span class="blk-dur">' + dur(entryHours(e)) + "</span></div>" + (height >= 30 ? esc(e.description || clientById(e.client_id)?.name || "") : "") + "</div>";
    });
    if (sameDay(d, now())) { const n = now(); html += '<div class="now" style="top:' + (n.getHours() + n.getMinutes() / 60 - startH) * ROW + 'px"></div>'; }
    html += "</div>";
  });
  // Keep the scroll position across redraws of the same dates; on new dates open at the working morning
  // (or earlier, if something was logged before then).
  const host = $("#time-week");
  const rangeKey = isoDate(first) + "/" + isoDate(last);
  const oldScroller = host.querySelector(".week");
  const keepScroll = oldScroller && host.dataset.rangeKey === rangeKey ? oldScroller.scrollTop : null;
  host.innerHTML = html + "</div>";
  host.dataset.startH = startH;
  host.dataset.rangeKey = rangeKey;
  const scroller = host.querySelector(".week");
  if (keepScroll !== null) scroller.scrollTop = keepScroll;
  else {
    const earliest = entries.reduce((m, e) => Math.min(m, parseLocal(e.start).getHours()), WORKDAY_START_H);
    scroller.scrollTop = Math.max(0, earliest - 0.5) * ROW;
  }
  legend(entries.map((e) => e.client_id));
}

async function buildMonth() {
  const gridStart = monday(rangeFrom);
  const gridEnd = addDays(monday(rangeTo), 6);
  const cells = Math.round((gridEnd - gridStart) / 86400000) + 1;
  const entries = (await entriesBetween(rangeFrom, rangeTo)).slice();
  if (S.running && !entries.some((e) => e.id === S.running.id)) {
    const rs = parseLocal(S.running.start);
    if (rs >= rangeFrom && rs < addDays(rangeTo, 1)) entries.push({ ...S.running });
  }
  let html = '<div class="month">';
  ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].forEach((d) => (html += '<div class="dow">' + d + "</div>"));
  let total = 0, worked = 0;
  for (let i = 0; i < cells; i++) {
    const d = addDays(gridStart, i);
    const inRange = d >= rangeFrom && d <= rangeTo;
    const dayEntries = inRange ? entries.filter((e) => sameDay(parseLocal(e.start), d)) : [];
    const perClient = {};
    dayEntries.forEach((e) => (perClient[e.client_id ?? "none"] = (perClient[e.client_id ?? "none"] || 0) + entryHours(e)));
    const tot = Object.values(perClient).reduce((a, b) => a + b, 0);
    if (tot) { total += tot; worked++; }
    const label = d.getDate() === 1 || i === 0 ? d.toLocaleDateString("en-US", { month: "short" }) + " " + d.getDate() : d.getDate();
    html += '<div class="cell' + (inRange ? "" : " out") + (sameDay(d, now()) ? " today" : "") + '" data-date="' + isoDate(d) + '">' +
      '<div class="d"><span>' + label + '</span><span class="h">' + (tot ? dur(tot) : "") + '</span></div><div class="bars">' +
      Object.entries(perClient).map(([cid, h]) => '<div class="bar ' + (cid === "none" ? "c-none" : colorOf(Number(cid))) + '" style="width:' + Math.min(100, (h / 8) * 100) + '%"></div>').join("") +
      "</div></div>";
  }
  html += '<div class="foot">' + (worked
    ? "<span>Total <b>" + dur(total) + "</b></span><span>Days worked <b>" + worked + "</b></span><span>Avg per day <b>" + dur(total / worked) + "</b></span>"
    : "<span>No time logged in these dates</span>") + "</div>";
  $("#time-month").innerHTML = html + "</div>";
  legend(entries.map((e) => e.client_id));
}

$("#cal-today").addEventListener("click", () => showRange(monday(now()), addDays(monday(now()), 6), true));

// Drag down an empty part of a day to log that time; click a block to edit it. Both open the entry popover.
const SNAP = 0.25; // hours
let drag = null;
const hourAt = (col, clientY) => {
  const startH = Number($("#time-week").dataset.startH);
  const y = Math.max(0, Math.min(clientY - col.getBoundingClientRect().top, col.offsetHeight));
  return startH + y / ROW;
};
const snap = (h) => Math.round(h / SNAP) * SNAP;
const atHour = (day, h) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), Math.floor(h), Math.round((h % 1) * 60));
function placeGhost(ghost, from, to) {
  const startH = Number($("#time-week").dataset.startH);
  const lo = Math.min(from, to), hi = Math.max(from, to);
  ghost.style.top = (lo - startH) * ROW + 1 + "px";
  ghost.style.height = Math.max((hi - lo) * ROW - 2, 14) + "px";
  ghost.querySelector(".t").innerHTML = "<span>" + fmtHour(lo) + " - " + fmtHour(hi) + '</span><span class="blk-dur">' + dur(hi - lo) + "</span>";
}
$("#time-week").addEventListener("mousedown", (ev) => {
  if (ev.button !== 0 || ev.target.closest(".blk")) return;
  const col = ev.target.closest(".col");
  if (!col) return;
  ev.preventDefault();
  closeEntryPop();
  const h = snap(hourAt(col, ev.clientY) - SNAP / 2);
  const ghost = document.createElement("div");
  ghost.className = "blk ghost c-none";
  ghost.innerHTML = '<div class="t"></div>';
  col.appendChild(ghost);
  drag = { col, from: h, to: h + 1, moved: false, y0: ev.clientY, ghost };
  placeGhost(ghost, drag.from, drag.to);
});
document.addEventListener("mousemove", (ev) => {
  if (!drag) return;
  if (Math.abs(ev.clientY - drag.y0) > 4) drag.moved = true;
  if (!drag.moved) return;
  // Dragging near the top or bottom edge of the calendar scrolls it, so a drag can run past what is on screen.
  const scroller = drag.col.closest(".week");
  const box = scroller.getBoundingClientRect();
  const EDGE = 28;
  if (ev.clientY > box.bottom - EDGE) scroller.scrollTop += ROW / 2;
  else if (ev.clientY < box.top + EDGE + scroller.querySelector(".head").offsetHeight) scroller.scrollTop -= ROW / 2;
  let to = snap(hourAt(drag.col, ev.clientY));
  if (to === drag.from) to = drag.from + SNAP;
  drag.to = to;
  placeGhost(drag.ghost, drag.from, drag.to);
});
document.addEventListener("mouseup", () => {
  if (!drag) return;
  const d = drag;
  drag = null;
  const lo = Math.min(d.from, d.to), hi = Math.max(d.from, d.to);
  const day = parseLocal(d.col.dataset.day + "T00:00:00");
  openEntryPop(d.ghost, {
    description: "",
    contract_id: localStorage.getItem("freelance-last-contract") || "",
    start: atHour(day, lo),
    end: atHour(day, Math.min(hi, 24 - 1 / 60)),
  }, null);
});
$("#time-week").addEventListener("click", (ev) => {
  const blk = ev.target.closest(".blk:not(.ghost)");
  if (!blk) return;
  ev.stopPropagation();
  const id = Number(blk.dataset.entryId);
  if (S.running && S.running.id === id) { timerWhat.focus(); return; }
  const e = [...entryCache.values()].flat().find((x) => x.id === id);
  if (e) openEntryPop(blk, { description: e.description, contract_id: e.contract_id ?? "", start: parseLocal(e.start), end: entryEnd(e) }, e);
});

let entryPopEl = null;
function closeEntryPop() {
  if (!entryPopEl) return;
  entryPopEl.remove();
  entryPopEl = null;
  $$("#time-week .blk.ghost, #time-week .blk.editing").forEach((g) => (g.classList.contains("ghost") ? g.remove() : g.classList.remove("editing")));
}
const timeInput = (d) => pad(d.getHours()) + ":" + pad(d.getMinutes());
function openEntryPop(anchor, v, entry) {
  closeEntryPop();
  if (!entry) anchor.classList.add("ghost");
  else anchor.classList.add("editing");
  const el = document.createElement("div");
  el.className = "entry-pop";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", entry ? "Edit time" : "Log time");
  const day = startOfDay(v.start);
  el.innerHTML =
    '<input class="ep-desc" placeholder="What did you work on?" value="' + esc(v.description) + '">' +
    '<select class="ep-contract">' + contractOptions().map(([val, l]) => '<option value="' + val + '"' + (String(val) === String(v.contract_id) ? " selected" : "") + ">" + esc(l) + "</option>").join("") + "</select>" +
    '<div class="ep-times"><input type="time" class="ep-start" value="' + timeInput(v.start) + '"><span class="muted">to</span><input type="time" class="ep-end" value="' + timeInput(v.end) + '"></div>' +
    '<div class="form-error ep-error"></div>' +
    (entry && entry.has_raw ? '<button type="button" class="link-btn ep-raw">View the original ' + esc(entry.source === "toggl" ? "Toggl" : entry.source) + ' record</button><pre class="raw-json" hidden></pre>' : "") +
    '<div class="ep-actions"><div>' + (entry ? '<button class="btn small ghost-danger ep-delete">Delete</button>' : "") + '</div><div class="row"><button class="btn small ep-cancel">Cancel</button><button class="btn small primary ep-save">' + (entry ? "Save" : "Add time") + "</button></div></div>";
  document.body.appendChild(el);
  entryPopEl = el;
  // Beside the block: right if there's room, else left; kept on screen vertically.
  const r = anchor.getBoundingClientRect();
  const w = el.offsetWidth, hgt = el.offsetHeight;
  let left = r.right + 10;
  if (left + w > window.innerWidth - 12) left = r.left - w - 10;
  left = Math.max(12, left);
  const top = Math.max(12, Math.min(r.top, window.innerHeight - hgt - 12));
  el.style.left = left + "px";
  el.style.top = top + "px";

  const q = (s) => $(s, el);
  const readTimes = () => {
    const d = day;
    const [sh, sm] = q(".ep-start").value.split(":").map(Number);
    const [eh, em] = q(".ep-end").value.split(":").map(Number);
    const s = new Date(d.getFullYear(), d.getMonth(), d.getDate(), sh, sm);
    let e = new Date(d.getFullYear(), d.getMonth(), d.getDate(), eh, em);
    if (e <= s) e = addDays(e, 1); // past midnight
    return [s, e];
  };
  const save = async () => {
    const [s, e] = readTimes();
    const payload = { description: q(".ep-desc").value.trim(), contract_id: q(".ep-contract").value || null, start: isoLocal(s), end: isoLocal(e) };
    try {
      if (entry) await api("PUT", "/api/entries/" + entry.id, payload);
      else await api("POST", "/api/entries", payload);
      if (payload.contract_id) localStorage.setItem("freelance-last-contract", payload.contract_id);
      closeEntryPop();
      await refresh();
      toast(entry ? "Time updated" : "Time added");
    } catch (err) { q(".ep-error").textContent = err.message; }
  };
  q(".ep-save").addEventListener("click", save);
  // Clicking away saves: a new entry always (its times came from the drag), an existing one only if changed.
  const initial = () => [q(".ep-desc").value, q(".ep-contract").value, q(".ep-start").value, q(".ep-end").value].join("|");
  const before = initial();
  el._saveOnLeave = () => (!entry || initial() !== before ? save() : closeEntryPop());
  q(".ep-cancel").addEventListener("click", closeEntryPop);
  q(".ep-desc").addEventListener("keydown", (ev) => { if (ev.key === "Enter") save(); });
  q(".ep-delete")?.addEventListener("click", async () => {
    await api("DELETE", "/api/entries/" + entry.id);
    closeEntryPop();
    await refresh();
    toast("Time deleted");
  });
  q(".ep-raw")?.addEventListener("click", async () => {
    const pre = q(".raw-json");
    if (pre.hidden) pre.textContent = JSON.stringify((await api("GET", "/api/entries/" + entry.id + "/raw")).raw, null, 2);
    pre.hidden = !pre.hidden;
  });
  el.addEventListener("mousedown", (ev) => ev.stopPropagation());
  setTimeout(() => q(".ep-desc").focus(), 0);
}
document.addEventListener("mousedown", (ev) => {
  if (!entryPopEl || ev.target.closest(".entry-pop") || ev.target.closest(".sel-menu")) return;
  entryPopEl._saveOnLeave ? entryPopEl._saveOnLeave() : closeEntryPop();
});
document.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && entryPopEl && !document.querySelector(".sel-menu")) { ev.stopImmediatePropagation(); closeEntryPop(); } }, true);
window.addEventListener("scroll", () => { if (entryPopEl) (entryPopEl._saveOnLeave || closeEntryPop)(); }, { passive: true });

$("#time-month").addEventListener("click", (ev) => {
  const cell = ev.target.closest(".cell");
  if (!cell || cell.classList.contains("out")) return;
  const d = parseLocal(cell.dataset.date + "T00:00:00");
  showRange(d, d);
});

const toInputLocal = (d) => isoDate(d) + "T" + pad(d.getHours()) + ":" + pad(d.getMinutes());
const fromInputLocal = (v) => (v ? v + (v.length === 16 ? ":00" : "") : "");
function entryFields() {
  return [
    { name: "description", label: "What you worked on" },
    { name: "contract_id", label: "Contract", type: "select", options: contractOptions() },
    { name: "start", label: "Start", type: "datetime-local", half: true },
    { name: "end", label: "End", type: "datetime-local", half: true },
  ];
}
function addEntry(s, e) {
  const last = localStorage.getItem("freelance-last-contract") || "";
  openForm({
    title: "Add time",
    fields: entryFields(),
    values: { contract_id: last, start: toInputLocal(s || now()), end: toInputLocal(e || now()) },
    submitLabel: "Add time",
    onSubmit: async (d) => {
      await api("POST", "/api/entries", { description: d.description, contract_id: d.contract_id || null, start: fromInputLocal(d.start), end: fromInputLocal(d.end) });
      invalidateEntries();
    },
  });
}
$("#add-time").addEventListener("click", () => addEntry());

async function editEntry(id) {
  if (S.running && S.running.id === id) { timerWhat.focus(); return; }
  const all = [...entryCache.values()].flat();
  const e = all.find((x) => x.id === id);
  if (!e) return;
  const rawLink = e.has_raw ? '<div><button type="button" class="link-btn" id="show-raw">View the original ' + esc(e.source === "toggl" ? "Toggl" : e.source) + ' record</button><pre class="raw-json" id="raw-json" hidden></pre></div>' : "";
  const el = openForm({
    title: "Edit time",
    fields: entryFields(),
    values: { description: e.description, contract_id: e.contract_id ?? "", start: toInputLocal(parseLocal(e.start)), end: toInputLocal(entryEnd(e)) },
    extra: rawLink,
    onSubmit: async (d) => {
      await api("PUT", "/api/entries/" + id, { description: d.description, contract_id: d.contract_id || null, start: fromInputLocal(d.start), end: fromInputLocal(d.end) });
      invalidateEntries();
    },
    onDelete: async () => { await api("DELETE", "/api/entries/" + id); invalidateEntries(); },
    deleteLabel: "Delete entry",
  });
  if (e.has_raw) $("#show-raw", el).addEventListener("click", async () => {
    const pre = $("#raw-json", el);
    if (pre.hidden) pre.textContent = JSON.stringify((await api("GET", "/api/entries/" + id + "/raw")).raw, null, 2);
    pre.hidden = !pre.hidden;
  });
}

// ---------- time: date range summary ----------
let rangeEntries = [];
const pop = $("#range-pop");
const fromEl = $("#range-from"), toEl = $("#range-to");
function presetRange(name) {
  const t = startOfDay(now());
  return {
    "this-week": [monday(t), addDays(monday(t), 6)],
    "last-week": [addDays(monday(t), -7), addDays(monday(t), -1)],
    "this-month": [new Date(t.getFullYear(), t.getMonth(), 1), new Date(t.getFullYear(), t.getMonth() + 1, 0)],
    "last-month": [new Date(t.getFullYear(), t.getMonth() - 1, 1), new Date(t.getFullYear(), t.getMonth(), 0)],
    "last-30": [addDays(t, -29), t],
    "this-year": [new Date(t.getFullYear(), 0, 1), t],
  }[name];
}
$("#range-btn").addEventListener("click", (ev) => {
  ev.stopPropagation();
  fromEl.value = isoDate(rangeFrom); toEl.value = isoDate(rangeTo);
  pop.hidden = !pop.hidden;
});
pop.addEventListener("click", (ev) => ev.stopPropagation());
document.addEventListener("click", () => (pop.hidden = true));
$$("[data-preset]", pop).forEach((b) => b.addEventListener("click", () => {
  const [f, t] = presetRange(b.dataset.preset);
  fromEl.value = isoDate(f); toEl.value = isoDate(t);
  $$("[data-preset]", pop).forEach((x) => x.classList.toggle("active", x === b));
}));
[fromEl, toEl].forEach((el) => el.addEventListener("input", () => $$("[data-preset]", pop).forEach((x) => x.classList.remove("active"))));
$("#range-cancel").addEventListener("click", () => (pop.hidden = true));
$("#range-apply").addEventListener("click", () => {
  if (!fromEl.value || !toEl.value) return;
  let f = parseLocal(fromEl.value), t = parseLocal(toEl.value);
  if (f > t) [f, t] = [t, f];
  pop.hidden = true;
  showRange(f, t);
});
async function renderSummary() {
  const f = rangeFrom, t = rangeTo;
  rangeEntries = await entriesBetween(f, t);
  const byKey = {};
  const days = new Set();
  rangeEntries.forEach((e) => {
    const key = e.client_id ?? "none";
    byKey[key] = byKey[key] || { hours: 0, amount: 0, flat: false };
    const h = entryHours(e);
    byKey[key].hours += h;
    const a = amountFor(e.contract_id, h);
    if (a === null) byKey[key].flat = byKey[key].flat || !!contractById(e.contract_id); else byKey[key].amount += a;
    days.add(e.start.slice(0, 10));
  });
  const total = Object.values(byKey).reduce((a, b) => a + b.hours, 0);
  const amount = Object.values(byKey).reduce((a, b) => a + b.amount, 0);
  $("#rs-label").textContent = rangeLabel(f, t) + " · " + days.size + " day" + (days.size === 1 ? "" : "s") + " worked";
  $("#rs-hours").textContent = dur(total);
  $("#rs-amount").textContent = money(amount);
  $("#rs-table").innerHTML = Object.entries(byKey).sort((a, b) => b[1].hours - a[1].hours).map(([key, v]) => {
    const c = key === "none" ? null : clientById(Number(key));
    const cls = key === "none" ? "c-none" : colorOf(Number(key));
    return '<tr><td><i class="sw ' + cls + '"></i> ' + esc(c ? c.name : "No client") + '</td><td><div class="rs-share ' + cls + '" style="width:' + (total ? (v.hours / total) * 100 : 0) + '%"></div></td>' +
      '<td class="num" style="width:90px">' + dur(v.hours) + '</td><td class="num muted" style="width:140px">' + (v.amount ? money(v.amount) : v.flat ? "flat fee" : "no rate") + "</td></tr>";
  }).join("") || '<tr><td class="muted">No time logged in these dates.</td></tr>';
  $("#range-summary").hidden = false;
}
$("#rs-clear").addEventListener("click", () => showRange(monday(now()), addDays(monday(now()), 6), true));
$("#rs-export").addEventListener("click", () => {
  const rows = [["Date", "Start", "End", "Hours", "Client", "Contract", "Description"]];
  rangeEntries.forEach((e) => rows.push([e.start.slice(0, 10), e.start.slice(11, 16), e.end ? e.end.slice(11, 16) : "", entryHours(e).toFixed(2), clientById(e.client_id)?.name || "", contractById(e.contract_id)?.name || "", e.description]));
  const csv = rows.map((r) => r.map((v) => '"' + String(v ?? "").replace(/"/g, '""') + '"').join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = "time-" + fromEl.value + "-to-" + toEl.value + ".csv";
  a.click();
});

// ---------- clients ----------
function clientFields() {
  return [
    { name: "name", label: "Company name" },
    { name: "prefix", label: "Invoice prefix", help: "Three letters at the start of every invoice number. Leave blank to use the first three letters of the name." },
  ];
}
// Contacts (as many as needed, at least one) and a structured address, drawn under the plain fields.
const COUNTRIES = ["United States", "Canada", "United Kingdom", "Australia", "Germany", "France", "Netherlands", "Spain", "Italy", "Ireland", "Sweden", "Switzerland", "Japan", "Singapore", "India", "Brazil", "Mexico", "New Zealand", "Other"];
function contactRow(c = {}) {
  return '<div class="contact-row"><input data-c="name" placeholder="Name" value="' + esc(c.name || "") + '"><input data-c="email" type="email" placeholder="Email" value="' + esc(c.email || "") + '">' +
    '<button type="button" class="icon-btn" data-remove-contact title="Remove contact" aria-label="Remove contact"><svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg></button></div>';
}
function peopleFields(c = {}) {
  const contacts = c.contacts && c.contacts.length ? c.contacts : [{}];
  const a = c.address_parts || {};
  return '<div class="field-group"><div class="field-label">Contacts</div><div class="contacts">' + contacts.map(contactRow).join("") + "</div>" +
    '<button type="button" class="link-btn" data-add-contact>+ Add contact</button></div>' +
    '<div class="field-group"><div class="field-label">Address</div>' + addressForm(a) + "</div>";
}
function addressForm(a = {}) {
  const country = a.country || "United States";
  const inp = (k, ph, extra = "") => '<input data-a="' + k + '" placeholder="' + ph + '" value="' + esc(a[k] || "") + '" ' + extra + ">";
  return '<div class="address-form">' +
    inp("line1", "Street address", 'autocomplete="address-line1"') + inp("line2", "Apartment, suite, floor (optional)", 'autocomplete="address-line2"') +
    '<div class="addr-3">' + inp("city", "City", 'autocomplete="address-level2"') + inp("region", "State", 'autocomplete="address-level1"') + inp("postal", "ZIP code", 'autocomplete="postal-code"') + "</div>" +
    '<select data-a="country">' + COUNTRIES.map((n) => "<option" + (n === country ? " selected" : "") + ">" + n + "</option>").join("") + (COUNTRIES.includes(country) ? "" : "<option selected>" + esc(country) + "</option>") + "</select>" +
    "</div>";
}
// Labels follow the country: State and ZIP code, or Province and Postal code, and so on.
function wireAddress(root) {
  const country = $('[data-a="country"]', root);
  const relabel = () => {
    const names = { Canada: ["Province", "Postal code"], "United Kingdom": ["County (optional)", "Postcode"], Australia: ["State", "Postcode"], "United States": ["State", "ZIP code"] }[country.value] || ["State / region", "Postal code"];
    $('[data-a="region"]', root).placeholder = names[0];
    $('[data-a="postal"]', root).placeholder = names[1];
  };
  country.addEventListener("change", relabel);
  relabel();
}
function wirePeople(form) {
  const list = $(".contacts", form);
  const refreshRemove = () => $$("[data-remove-contact]", list).forEach((b) => (b.hidden = list.children.length < 2));
  list.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-remove-contact]");
    if (b && list.children.length > 1) { b.parentElement.remove(); form.dataset.dirty = "1"; refreshRemove(); }
  });
  $("[data-add-contact]", form).addEventListener("click", () => {
    list.insertAdjacentHTML("beforeend", contactRow());
    refreshRemove();
    $$(".contact-row", list).pop().querySelector("input").focus();
  });
  refreshRemove();
  wireAddress(form);
}
function readPeople(form) {
  const contacts = $$(".contact-row", form).map((r) => ({ name: $('[data-c="name"]', r).value.trim(), email: $('[data-c="email"]', r).value.trim() })).filter((c) => c.name || c.email);
  if (!contacts.length) throw new Error("Add at least one contact.");
  const address = {};
  $$("[data-a]", form).forEach((i) => (address[i.dataset.a] = i.value.trim()));
  return { contacts, address };
}
function clientForm(title, c, submitLabel, send) {
  const el = openForm({ title, fields: clientFields(), values: c || {}, submitLabel, extra: peopleFields(c || {}), onSubmit: (d, form) => send({ ...d, ...readPeople(form) }) });
  wirePeople($("form", el));
}
function addClient() {
  clientForm("Add client", null, "Add client", (d) => api("POST", "/api/clients", d));
}
$("#add-client").addEventListener("click", addClient);

function clientTotals(clientId) {
  const year = String(now().getFullYear());
  const inv = S.invoices.filter((i) => i.client_id === clientId);
  return {
    billed: inv.filter((i) => i.status !== "draft" && i.issued_date.startsWith(year)).reduce((a, i) => a + i.total, 0),
    unpaid: inv.filter((i) => i.status === "sent").reduce((a, i) => a + i.total, 0),
  };
}
const contractActive = (k, on = startOfDay(now())) => (!k.start_date || parseLocal(k.start_date) <= on) && (!k.end_date || parseLocal(k.end_date) >= on);

function renderClients() {
  // One list: each client, with its contracts underneath it.
  const el = $("#clients-list");
  if (!S.clients.length) {
    el.innerHTML = '<div class="empty-state"><p>No clients yet. Add your first one, or ask your assistant to bring them in from Toggl.</p><button class="btn primary" data-add-client>Add client</button></div>';
    $("[data-add-client]", el).addEventListener("click", addClient);
    return;
  }
  el.innerHTML = '<table class="client-tree"><tr><th>Client / contract</th><th>Contact / rate</th><th>Ends</th><th class="num">Billed this year</th><th class="num">Unpaid</th></tr>' +
    S.clients.map((c) => {
      const t = clientTotals(c.id);
      const contacts = c.contacts || [];
      const contracts = S.contracts.filter((k) => k.client_id === c.id).sort((a, b) => Number(contractActive(b)) - Number(contractActive(a)));
      return '<tr class="clickable client-row" data-client-id="' + c.id + '"><td><i class="dot ' + colorOf(c.id) + '"></i><strong>' + esc(c.name) + "</strong></td><td>" + esc(contacts[0]?.name || contacts[0]?.email || "") + (contacts.length > 1 ? ' <span class="muted">+' + (contacts.length - 1) + "</span>" : "") +
        '</td><td></td><td class="num">' + money(t.billed, false) + '</td><td class="num">' + (t.unpaid ? '<span class="tag warn">' + money(t.unpaid, false) + "</span>" : money(0, false)) + "</td></tr>" +
        contracts.map((k) => {
          const muted = contractActive(k) ? "" : " muted";
          return '<tr class="clickable contract-row" data-contract-id="' + k.id + '"><td class="sub' + muted + '">' + esc(k.name) + '</td><td class="' + muted + '">' + rateText(k) + '</td><td class="' + muted + '">' + (k.end_date ? longDate(k.end_date) : "Ongoing") + '</td><td colspan="2" class="num">' + statusTag(k) + "</td></tr>";
        }).join("") +
        '<tr class="add-row"><td class="sub" colspan="5"><button class="link-btn" data-add-contract-for="' + c.id + '">Add contract</button></td></tr>';
    }).join("") + "</table>";
  $$("tr[data-client-id]", el).forEach((r) => r.addEventListener("click", () => openClient(Number(r.dataset.clientId))));
  $$("tr[data-contract-id]", el).forEach((r) => r.addEventListener("click", () => openContract(Number(r.dataset.contractId))));
  $$("[data-add-contract-for]", el).forEach((b) => b.addEventListener("click", () => addContract(Number(b.dataset.addContractFor))));
}

function openClient(id) {
  openClientId = id;
  renderClientDrawer(id);
  openDrawer($("#client-drawer"));
}

function docRow(d, opts = {}) {
  const k = d.contract_id ? contractById(d.contract_id) : null;
  return '<div class="doc' + (opts.inherited ? " inherited" : "") + '" data-doc-id="' + d.id + '"><div><strong>' + esc(d.filename) + "</strong>" +
    (opts.inherited ? "" : '<div class="muted" style="font-size:0.85rem">' + esc([d.kind, "added " + longDate(d.uploaded_at.replace(" ", "T"))].filter(Boolean).join(" · ")) + "</div>") +
    '</div><div class="row">' + (opts.showContract && k ? '<span class="tag">' + esc(k.name) + "</span>" : "") +
    '<a class="btn small" href="/api/documents/' + d.id + '" target="_blank" rel="noopener">Open</a>' +
    (opts.inherited ? "" : '<button class="icon-btn" data-delete-doc="' + d.id + '" title="Delete document" aria-label="Delete document"><svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg></button>') + "</div></div>";
}
function dropzone(label, clientId, contractId) {
  return '<label class="dropzone" data-client="' + clientId + '" data-contract="' + (contractId || "") + '">' + esc(label) + ', or <span class="link-btn">choose files</span><input type="file" multiple hidden></label>';
}
function wireDocs(root) {
  $$(".dropzone", root).forEach((z) => {
    const upload = async (files) => {
      if (!files.length) return;
      const fd = new FormData();
      fd.append("client_id", z.dataset.client);
      fd.append("now", isoLocal(now()));
      if (z.dataset.contract) fd.append("contract_id", z.dataset.contract);
      [...files].forEach((f) => fd.append("file", f));
      try { await api("POST", "/api/documents", fd, true); toast(files.length === 1 ? "Document added" : files.length + " documents added"); await refresh(); }
      catch (e) { toast(e.message); }
    };
    $("input", z).addEventListener("change", (ev) => upload(ev.target.files));
    z.addEventListener("dragover", (ev) => { ev.preventDefault(); z.style.borderColor = "var(--accent)"; });
    z.addEventListener("dragleave", () => (z.style.borderColor = ""));
    z.addEventListener("drop", (ev) => { ev.preventDefault(); z.style.borderColor = ""; upload(ev.dataTransfer.files); });
  });
  $$("[data-delete-doc]", root).forEach((b) => b.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    if (!confirm("Delete this document? This can't be undone.")) return;
    await api("DELETE", "/api/documents/" + b.dataset.deleteDoc);
    await refresh();
  }));
}

function renderClientDrawer(id) {
  const c = clientById(id);
  const el = $("#client-drawer");
  if (!c) { closeDrawers(); return; }
  const contracts = S.contracts.filter((k) => k.client_id === id);
  const clientDocs = S.documents.filter((d) => d.client_id === id && !d.contract_id);
  const contractDocs = S.documents.filter((d) => d.client_id === id && d.contract_id);
  const notes = S.notes.filter((n) => n.client_id === id);
  const invoices = S.invoices.filter((i) => i.client_id === id);
  const people = (c.contacts || []).map((p) => esc(p.name || "") + (p.email ? (p.name ? " &middot; " : "") + '<a class="link-btn" href="mailto:' + esc(p.email) + '">' + esc(p.email) + "</a>" : "")).join("<br>");
  const dl = [[(c.contacts || []).length > 1 ? "Contacts" : "Contact", people, true], ["Address", esc(c.address).replace(/\n/g, "<br>"), true], ["Invoice prefix", esc(c.prefix), true]]
    .filter(([, v]) => v).map(([k, v]) => "<dt>" + k + "</dt><dd>" + v + "</dd>").join("");
  el.innerHTML = '<div class="drawer-head"><h1>' + esc(c.name) + '</h1><div class="row"><button class="btn small" data-edit>Edit</button><button class="icon-btn" data-close title="Close" aria-label="Close"><svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg></button></div></div>' +
    "<h2>Details</h2>" + (dl ? "<dl>" + dl + "</dl>" : '<p class="muted">No contact details yet.</p>') +
    '<div class="row between"><h2>Contracts</h2><button class="btn small" data-add-contract>Add contract</button></div>' +
    (contracts.length ? "<table>" + contracts.map((k) => '<tr class="clickable" data-contract-id="' + k.id + '"><td>' + esc(k.name) + "</td><td>" + rateText(k) + "</td><td>" + statusTag(k) + "</td></tr>").join("") + "</table>" : '<p class="muted">No contracts yet.</p>') +
    "<h2>Documents</h2>" + clientDocs.map((d) => docRow(d)).join("") + dropzone("Drop files here to add them for all " + c.name + " work", id) +
    (contractDocs.length ? '<div class="doc-group">From contracts</div>' + contractDocs.map((d) => docRow(d, { showContract: true })).join("") : "") +
    "<h2>Notes</h2>" + '<div class="notes"><textarea rows="2" style="width:100%;margin-bottom:8px" placeholder="Add a note" id="note-text"></textarea><div class="row" style="justify-content:flex-end;margin-bottom:6px"><button class="btn small" data-add-note>Add note</button></div>' +
    notes.map((n) => '<div class="note-row"><p><span class="when">' + esc(longDate(n.created_at)) + "</span><br>" + esc(n.body).replace(/\n/g, "<br>") + '</p><button class="icon-btn" data-delete-note="' + n.id + '" title="Delete note" aria-label="Delete note"><svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg></button></div>').join("") + "</div>" +
    "<h2>Invoices</h2>" + (invoices.length ? "<table>" + invoices.slice(0, 12).map((i) => '<tr class="clickable" data-invoice-id="' + i.id + '"><td>' + esc(i.number) + "</td><td>" + invoiceMonth(i) + '</td><td class="num">' + money(i.total) + "</td><td>" + invoiceTag(i) + "</td></tr>").join("") + "</table>" : '<p class="muted">No invoices yet.</p>') +
    '<div style="margin-top:28px"><button class="btn ghost-danger" data-delete-client>Delete client</button></div>';
  $("[data-close]", el).addEventListener("click", closeDrawers);
  $("[data-edit]", el).addEventListener("click", () => clientForm("Edit client", c, "Save", (d) => api("PUT", "/api/clients/" + id, d)));
  $("[data-add-contract]", el).addEventListener("click", () => addContract(id));
  $$("[data-contract-id]", el).forEach((r) => r.addEventListener("click", () => openContract(Number(r.dataset.contractId))));
  $$("[data-invoice-id]", el).forEach((r) => r.addEventListener("click", () => { closeDrawers(); showPage("invoices"); openInvoice(Number(r.dataset.invoiceId)); }));
  const noteBox = $("#note-text", el);
  noteBox.value = getDraft("note-" + id);
  noteBox.addEventListener("input", () => setDraft("note-" + id, noteBox.value));
  $("[data-add-note]", el).addEventListener("click", async () => {
    const text = noteBox.value.trim();
    if (!text) return;
    await api("POST", "/api/clients/" + id + "/notes", { body: text, now: isoLocal(now()) });
    setDraft("note-" + id, "");
    await refresh();
  });
  $$("[data-delete-note]", el).forEach((b) => b.addEventListener("click", async () => { await api("DELETE", "/api/notes/" + b.dataset.deleteNote); await refresh(); }));
  $("[data-delete-client]", el).addEventListener("click", async () => {
    if (!confirm("Delete " + c.name + " with all their contracts, documents, notes, and invoices? Their time entries stay, without a client. This can't be undone.")) return;
    await api("DELETE", "/api/clients/" + id);
    closeDrawers();
    invalidateEntries();
    await refresh();
  });
  wireDocs(el);
}

// ---------- contracts ----------
const monthName = (iso) => parseLocal(iso).toLocaleDateString("en-US", { month: "long", year: "numeric" });
// The month an invoice is for: its work dates, or the month it was issued when it has none (a blank invoice).
const invoiceMonth = (i) => monthName(i.period_start || i.issued_date);
function rateText(k) {
  if (k.rate_type === "hourly") return money(k.rate, k.rate % 1 !== 0) + " / hour" + (k.hour_cap ? ", " + k.hour_cap + " h/week cap" : "");
  if (k.rate_type === "monthly") return money(k.rate, false) + " / month";
  return money(k.rate, false) + " fixed";
}
function statusTag(k) {
  const t = startOfDay(now());
  if (k.start_date && parseLocal(k.start_date) > t) return '<span class="tag">Starts ' + short(parseLocal(k.start_date)) + "</span>";
  if (k.end_date && parseLocal(k.end_date) < t) return '<span class="tag">Ended</span>';
  if (k.end_date) {
    const days = Math.round((parseLocal(k.end_date) - t) / 86400000);
    if (days <= 60) return '<span class="tag warn">Ends in ' + (days < 14 ? days + " days" : Math.round(days / 7) + " weeks") + "</span>";
  }
  return '<span class="tag good">Active</span>';
}
function contractFields(isNew) {
  return [
    { name: "client_id", label: "Client", type: "select", options: S.clients.map((c) => [c.id, c.name]) },
    // A new contract is named "General" for you; rename it later from Edit terms if you like.
    ...(isNew ? [] : [{ name: "name", label: "Contract name" }]),
    { name: "item_title", label: "Invoice item", placeholder: "What you did, e.g. Design consultation", help: "The title in the invoice's Items column. Leave empty to use the contract name." },
    { name: "item_description", label: "Item description", type: "textarea", rows: 2, placeholder: "A sentence on the work, shown under the title" },
    { name: "rate_type", label: "How you bill", type: "select", options: [["hourly", "By the hour"], ["monthly", "Flat monthly fee"], ["fixed", "Fixed price (not invoiced monthly)"]], half: true },
    { name: "rate", label: "Rate", type: "number", step: "0.01", half: true },
    { name: "hour_cap", label: "Weekly hour cap (optional)", type: "number", step: "0.25", help: "The most hours you bill this contract in a week." },
    { name: "billing_email", label: "Invoice goes to", placeholder: "Type @ to pick one of the client's contacts" },
    { name: "cc_emails", label: "Also copy", placeholder: "Type @ to pick contacts; separate several with commas" },
    { name: "start_date", label: "Starts", type: "date", half: true },
    { name: "term", label: "Length", type: "select", options: [["ongoing", "Ongoing, no end date"], ["ends", "Has an end date"]], half: true },
    { name: "end_date", label: "Ends", type: "date" },
    { name: "notes", label: "Notes", type: "textarea", rows: 3 },
  ];
}
// Typing @ in an email field lists the chosen client's contacts; Enter or a click puts in the email.
function attachMentions(input, contacts) {
  let menu = null, items = [], active = 0, token = null;
  const close = () => { menu?.remove(); menu = null; };
  const tokenAtCaret = () => {
    const upto = input.value.slice(0, input.selectionStart);
    const start = Math.max(upto.lastIndexOf(","), upto.lastIndexOf(" ")) + 1;
    const word = upto.slice(start);
    return word.startsWith("@") ? { start, end: input.selectionStart, query: word.slice(1).toLowerCase() } : null;
  };
  const render = () => {
    menu.innerHTML = items.length
      ? items.map((c, i) => '<div class="sel-opt' + (i === active ? " active" : "") + '" data-i="' + i + '"><span>' + esc(c.name || c.email) + '</span><span class="muted">' + esc(c.name ? c.email : "") + "</span></div>").join("")
      : '<div class="sel-empty">' + (contacts().length ? "No contact matches" : "This client has no contacts with an email yet") + "</div>";
  };
  const pick = (c) => {
    const multi = input.name === "cc_emails";
    const before = input.value.slice(0, token.start), after = input.value.slice(token.end);
    input.value = (multi ? before : "") + c.email + (multi ? ", " : "") + (multi ? after.replace(/^[,\s]+/, "") : "");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    close();
    input.focus();
  };
  input.addEventListener("input", () => {
    token = tokenAtCaret();
    if (!token) { close(); return; }
    items = contacts().filter((c) => c.email && (c.name + " " + c.email).toLowerCase().includes(token.query));
    active = 0;
    if (!menu) {
      menu = document.createElement("div");
      menu.className = "sel-menu mention-menu";
      document.body.appendChild(menu);
      const r = input.getBoundingClientRect();
      menu.style.left = r.left + "px";
      menu.style.top = r.bottom + 4 + "px";
      menu.style.minWidth = r.width + "px";
      menu.addEventListener("mousedown", (ev) => { ev.preventDefault(); ev.stopPropagation(); const o = ev.target.closest(".sel-opt"); if (o) pick(items[Number(o.dataset.i)]); });
    }
    render();
  });
  input.addEventListener("keydown", (ev) => {
    if (!menu) return;
    if (ev.key === "ArrowDown") { ev.preventDefault(); active = Math.min(items.length - 1, active + 1); render(); }
    else if (ev.key === "ArrowUp") { ev.preventDefault(); active = Math.max(0, active - 1); render(); }
    else if (ev.key === "Enter" || ev.key === "Tab") { if (items[active]) { ev.preventDefault(); pick(items[active]); } }
    else if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); close(); }
  });
  input.addEventListener("blur", () => setTimeout(close, 100));
}
function wireContractForm(el) {
  const form = $("form", el);
  // Ongoing contracts have no end date: the Ends box only shows when you say there is one.
  const term = $('[name="term"]', form), ends = $('[name="end_date"]', form);
  term.value = ends.value ? "ends" : "ongoing";
  const showEnds = () => { ends.closest("label").hidden = term.value !== "ends"; if (term.value !== "ends") ends.value = ""; };
  term.addEventListener("change", showEnds);
  showEnds();
  const contacts = () => clientById(Number($('[name="client_id"]', form).value))?.contacts || [];
  ["billing_email", "cc_emails"].forEach((n) => attachMentions($('[name="' + n + '"]', form), contacts));
  // A new contract's invoices go to the client's first contact until you choose otherwise.
  const to = $('[name="billing_email"]', form);
  const fill = () => { if (!to.dataset.touched) to.value = contacts().find((c) => c.email)?.email || ""; };
  to.addEventListener("input", () => (to.dataset.touched = "1"));
  if (!to.value) fill();
  $('[name="client_id"]', form).addEventListener("change", fill);
}

function addContract(clientId) {
  if (!S.clients.length) { toast("Add a client first"); addClient(); return; }
  const el = openForm({ title: "Add contract", fields: contractFields(true), values: { client_id: clientId || S.clients[0].id, rate_type: "hourly" }, submitLabel: "Add contract", onSubmit: (d) => api("POST", "/api/contracts", d) });
  wireContractForm(el);
  // Describe it in words, and the form is filled in for you to check.
  const form = $("form", el);
  form.insertAdjacentHTML("afterbegin", '<div class="describe"><label class="field">Describe the contract<textarea id="describe-text" rows="3" placeholder="e.g. Acme Co, design work at $120 an hour, up to 20 hours a week, starting next Monday, invoices to Jordan and copy AP"></textarea></label><div class="row"><button type="button" class="btn small primary" id="describe-go">Fill in for me</button><span class="saved-note" id="describe-note"></span></div></div>');
  $("#describe-go", form).addEventListener("click", async () => {
    const text = $("#describe-text", form).value.trim();
    if (!text) { $("#describe-text", form).focus(); return; }
    const btn = $("#describe-go", form), note = $("#describe-note", form);
    btn.disabled = true; note.textContent = "Reading your description…";
    try {
      const d = await api("POST", "/api/contracts/draft", { text, today: isoDate(now()) });
      const set = (n, v) => { const i = $('[name="' + n + '"]', form); if (i && v !== null && v !== undefined && v !== "") { i.value = v; i.dispatchEvent(new Event("change", { bubbles: true })); } };
      set("client_id", d.client_id);
      set("rate_type", d.rate_type);
      set("rate", d.rate);
      set("hour_cap", d.hour_cap);
      set("billing_email", d.billing_email);
      if (d.billing_email) $('[name="billing_email"]', form).dataset.touched = "1";
      set("cc_emails", d.cc_emails);
      set("start_date", d.start_date);
      $('[name="term"]', form).value = d.end_date ? "ends" : "ongoing";
      $('[name="term"]', form).dispatchEvent(new Event("change", { bubbles: true }));
      set("end_date", d.end_date);
      set("notes", d.notes);
      // The name it suggests goes in with the rest (you can rename it later from Edit terms).
      let nameInput = $('input[name="name"]', form);
      if (!nameInput) { nameInput = document.createElement("input"); nameInput.type = "hidden"; nameInput.name = "name"; form.appendChild(nameInput); }
      nameInput.value = d.name || "";
      form.dataset.dirty = "1";
      note.textContent = d.client_id ? "Filled in. Check it over, then Add contract." : "Filled in, but no client matched; pick one above.";
    } catch (e) { note.textContent = e.message; }
    btn.disabled = false;
  });
  setTimeout(() => $("#describe-text", form).focus(), 60);
}

let openContractId = null;
let contractReturnsTo = null;
function openContract(id) {
  // Opened from a client's sheet, the contract takes its place and links back to it.
  const from = currentSheet();
  $$(".drawer.open").forEach((d) => d.classList.remove("open"));
  contractReturnsTo = from && from.kind === "client" ? from : null;
  openContractId = id;
  renderContractDetail(id);
  openDrawer($("#contract-drawer"));
}
async function renderContractDetail(id) {
  const k = contractById(id);
  const el = $("#contract-drawer");
  if (!k) { closeDrawers(); return; }
  const c = clientById(k.client_id);
  const t = startOfDay(now());
  const mStart = new Date(t.getFullYear(), t.getMonth(), 1);
  const monthEntries = (await entriesBetween(mStart, t)).filter((e) => e.contract_id === id);
  const mh = monthEntries.reduce((a, e) => a + entryHours(e), 0);
  const wk = monday(t);
  const weekHours = (await entriesBetween(wk, addDays(wk, 6))).filter((e) => e.contract_id === id).reduce((a, e) => a + entryHours(e), 0);
  const docs = S.documents.filter((d) => d.contract_id === id);
  const inherited = S.documents.filter((d) => d.client_id === k.client_id && !d.contract_id);
  const terms = [
    ["Rate", rateText(k)],
    ["Payment due", (k.payment_terms_days ?? S.settings.payment_terms_days) + " days after the invoice (set in Settings)"],
    ["Starts", k.start_date ? longDate(k.start_date) : "Not set"],
    ["Length", k.end_date ? "Ends " + longDate(k.end_date) : "Ongoing, no end date"],
    ["Invoice goes to", k.billing_email || c?.email || "Not set"],
    ["Also copy", k.cc_emails],
    ["Invoice item", [k.item_title, k.item_description].filter(Boolean).join(": ")],
    ["Hours this week", k.hour_cap ? dur(weekHours) + " of " + k.hour_cap + " h cap" + (weekHours > k.hour_cap ? " (over)" : "") : ""],
    ["Hours this month", dur(mh) + (k.rate_type === "hourly" ? " · " + money(mh * k.rate) + " so far" : "")],
    ["Notes", k.notes],
  ].filter(([, v]) => v);
  el.innerHTML = (contractReturnsTo ? '<button type="button" class="back" data-back-sheet>&larr; ' + esc(sheetName(contractReturnsTo) || "Back") + "</button>" : "") +
    '<div class="drawer-head"><h1>' + esc(k.name) + '</h1><div class="row"><button class="btn small" data-generate>Generate invoice</button><button class="btn small" data-edit>Edit terms</button><button class="icon-btn" data-close title="Close" aria-label="Close"><svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg></button></div></div>' +
    '<p class="sub" style="margin:0"><a href="#" data-client class="link-btn">' + esc(c?.name) + "</a> &middot; " + statusTag(k) + "</p>" +
    "<h2>Terms</h2><dl>" + terms.map(([a, b]) => "<dt>" + a + "</dt><dd>" + esc(b).replace(/\n/g, "<br>") + "</dd>").join("") + "</dl>" +
    "<h2>Documents</h2>" + docs.map((d) => docRow(d)).join("") + dropzone("Drop files here for this contract", k.client_id, id) +
    (inherited.length ? '<div class="doc-group">From ' + esc(c?.name) + ' <span class="muted" style="text-transform:none;letter-spacing:0">(apply to all their contracts)</span></div>' + inherited.map((d) => docRow(d, { inherited: true })).join("") : "") +
    '<div style="margin-top:28px"><button class="btn ghost-danger" data-delete>Delete contract</button></div>';
  $("[data-close]", el).addEventListener("click", closeDrawers);
  $("[data-generate]", el).addEventListener("click", () => generateInvoice(id));
  $("[data-back-sheet]", el)?.addEventListener("click", () => { const back = contractReturnsTo; contractReturnsTo = null; openContractId = null; el.classList.remove("open"); reopenSheet(back); });
  $("[data-client]", el).addEventListener("click", (ev) => { ev.preventDefault(); el.classList.remove("open"); contractReturnsTo = null; openContractId = null; openClient(k.client_id); });
  $("[data-edit]", el).addEventListener("click", () => {
    const f = openForm({ title: "Edit contract", fields: contractFields(), values: k, onSubmit: (d) => api("PUT", "/api/contracts/" + id, d) });
    $('[name="billing_email"]', f).dataset.touched = "1";
    wireContractForm(f);
  });
  $("[data-delete]", el).addEventListener("click", async () => {
    if (!confirm("Delete the " + k.name + " contract and its documents? Time logged to it stays, without a contract. This can't be undone.")) return;
    await api("DELETE", "/api/contracts/" + id);
    closeDrawers();
    invalidateEntries();
    await refresh();
  });
  wireDocs(el);
}

// ---------- invoices ----------
function invoiceTag(i) {
  if (i.status === "draft") return '<span class="tag warn">Ready to send</span>';
  if (i.status === "paid") return '<span class="tag good">Paid' + (i.paid_at ? " " + short(parseLocal(i.paid_at)) : "") + "</span>";
  const overdue = parseLocal(i.due_date) < startOfDay(now());
  return '<span class="tag ' + (overdue ? "warn" : "") + '">' + (overdue ? "Overdue" : "Sent") + "</span>";
}
// New invoice, two ways, switched at the top of the form: from the hours logged on a contract (covering
// last month unless you change the dates), or blank for a client, with no work dates, to type the lines in yourself.
function newInvoice(mode = "hours", picked = {}) {
  if (!S.clients.length) { toast("Add a client first"); return; }
  if (mode === "hours" && !S.contracts.length) { toast("Add a contract first"); addContract(); return; }
  const t = startOfDay(now());
  const from = new Date(t.getFullYear(), t.getMonth() - 1, 1), to = new Date(t.getFullYear(), t.getMonth(), 0);
  const dates = { period_start: picked.period_start || isoDate(from), period_end: picked.period_end || isoDate(to) };
  const hours = mode === "hours";
  const contract = contractById(Number(picked.contract_id)) || S.contracts[0];
  const clientId = picked.client_id || contract?.client_id || S.clients[0].id;
  const seg = '<div class="seg form-seg" role="tablist">' +
    '<button type="button" role="tab" data-mode="hours"' + (hours ? ' class="active" aria-selected="true"' : "") + ">From hours</button>" +
    '<button type="button" role="tab" data-mode="blank"' + (hours ? "" : ' class="active" aria-selected="true"') + ">Blank</button></div>";
  const el = openForm({
    title: "New invoice",
    lead: seg,
    fields: [
      hours
        ? { name: "contract_id", label: "Contract", type: "select", options: contractOptions(false) }
        : { name: "client_id", label: "Client", type: "select", options: S.clients.map((c) => [c.id, c.name]) },
      ...(hours ? [
        { name: "period_start", label: "Work from", type: "date", half: true },
        { name: "period_end", label: "Work to", type: "date", half: true },
      ] : []),
    ],
    values: { ...dates, contract_id: contract?.id, client_id: clientId },
    extra: '<p class="muted small-note" style="margin:0">' + (hours
      ? "It bills the hours logged on that contract in those dates (or its monthly or fixed fee), with an email draft, ready for you to check before sending."
      : "It starts empty, addressed to the client, with an email draft. You fill in what you did, the hours, rate and amounts.") + "</p>",
    submitLabel: "Make invoice",
    onSubmit: async (d) => {
      const r = await api("POST", hours ? "/api/invoices" : "/api/invoices/blank", { ...d, today: isoDate(now()) });
      await refresh();
      setTimeout(() => { showPage("invoices"); openInvoice(r.id); toast(hours ? "Invoice made" : "Blank invoice made"); }, 0);
    },
  });
  $$("[data-mode]", el).forEach((b) => b.addEventListener("click", () => {
    if (b.dataset.mode === mode) return;
    const form = $("form", el);
    const now_ = Object.fromEntries(new FormData(form).entries());
    // Carry the choice across: the contract's client when switching to blank, that client's first contract the other way.
    const carry = hours ? { period_start: now_.period_start, period_end: now_.period_end } : { ...dates };
    if (hours) carry.client_id = contractById(Number(now_.contract_id))?.client_id;
    else carry.contract_id = S.contracts.find((k) => String(k.client_id) === String(now_.client_id))?.id;
    newInvoice(b.dataset.mode, carry);
  }));
}
function generateInvoice(contractId) { newInvoice("hours", { contract_id: contractId }); }
$("#new-invoice").addEventListener("click", () => newInvoice());

// The lines and dates of a draft, typed in by hand. Saved as you type; the invoice preview reloads after each save.
const EMPTY_LINE = { description: "", details: "", hours: null, rate: null, amount: 0 };
function lineRowHtml(l) {
  const num = (v) => (v === null || v === undefined ? "" : String(v));
  return '<tr data-line>' +
    '<td><input data-l="description" placeholder="Item, e.g. Design consultation" value="' + esc(l.description) + '"></td>' +
    '<td><textarea data-l="details" rows="1" placeholder="Description (optional)">' + esc(l.details || "") + "</textarea></td>" +
    '<td><input data-l="hours" type="number" step="0.25" min="0" value="' + num(l.hours) + '"></td>' +
    '<td><input data-l="rate" type="number" step="0.01" min="0" value="' + num(l.rate) + '"></td>' +
    '<td><input data-l="amount" type="number" step="0.01" value="' + num(l.amount) + '"></td>' +
    '<td><button type="button" class="icon-btn" data-remove-line title="Remove line" aria-label="Remove line"><svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg></button></td></tr>';
}
function lineEditorHtml(i) {
  const date = (f, label) => '<label class="field-date"><span>' + label + '</span><input type="date" data-d="' + f + '" value="' + esc(i[f] || "") + '"></label>';
  return '<div class="line-editor"><div class="row between"><h2 style="margin:0">Invoice lines</h2></div>' +
    '<div class="row line-dates">' + date("issued_date", "Invoice date") + date("due_date", "Payment due") + (i.period_start ? date("period_start", "Work from") + date("period_end", "Work to") : "") + "</div>" +
    '<table class="lines-edit"><thead><tr><th>Item</th><th>Description</th><th>Hours</th><th>Rate</th><th>Amount</th><th></th></tr></thead><tbody>' +
    (i.lines.length ? i.lines : [EMPTY_LINE]).map(lineRowHtml).join("") +
    '</tbody></table><div class="row between" style="margin-top:10px"><button type="button" class="btn small" data-add-line>Add line</button>' +
    '<span>Total <strong id="lines-total">' + money(i.total) + "</strong></span></div>" +
    '<p class="muted small-note">Hours times rate fills in the amount. For a line without hours, type the amount yourself.</p></div>';
}
function wireLineEditor(i, el) {
  const box = $(".line-editor", el);
  if (!box) return;
  const frame = $(".invoice-frame", el);
  const reloadPreview = () => frame?.contentWindow?.location.reload();
  const read = () => $$("[data-line]", box).map((tr) => {
    const v = (f) => $('[data-l="' + f + '"]', tr).value;
    const n = (f) => (v(f) === "" ? null : Number(v(f)));
    return { description: v("description"), details: v("details"), hours: n("hours"), rate: n("rate"), amount: n("amount") || 0 };
  });
  const saveLines = () => {
    const lines = read();
    i.lines = lines;
    const sub = lines.reduce((a, l) => a + (l.amount || 0), 0);
    i.total = Math.round(sub * (1 + Number(S.settings.tax_rate || 0) / 100) * 100) / 100;
    $("#lines-total").textContent = money(i.total);
    saveLater("invoice-" + i.id + "-lines", async () => {
      await api("PUT", "/api/invoices/" + i.id, { lines });
      reloadPreview();
    });
  };
  const wireRow = (tr) => {
    $$("[data-l]", tr).forEach((inp) => inp.addEventListener("input", () => {
      if (inp.dataset.l === "hours" || inp.dataset.l === "rate") {
        const h = $('[data-l="hours"]', tr).value, r = $('[data-l="rate"]', tr).value;
        if (h !== "" && r !== "") $('[data-l="amount"]', tr).value = (Math.round(Number(h) * Number(r) * 100) / 100).toFixed(2);
      }
      saveLines();
    }));
    $("[data-remove-line]", tr).addEventListener("click", () => {
      tr.remove();
      if (!$$("[data-line]", box).length) addRow();
      saveLines();
    });
  };
  const addRow = () => {
    const holder = document.createElement("tbody");
    holder.innerHTML = lineRowHtml(EMPTY_LINE);
    const tr = holder.firstElementChild;
    $("tbody", box).appendChild(tr);
    wireRow(tr);
    $('[data-l="description"]', tr).focus();
  };
  $$("[data-line]", box).forEach(wireRow);
  $("[data-add-line]", box).addEventListener("click", addRow);
  $$("[data-d]", box).forEach((inp) => inp.addEventListener("change", () => {
    if (!inp.value) return;
    i[inp.dataset.d] = inp.value;
    saveLater("invoice-" + i.id + "-" + inp.dataset.d, async () => {
      await api("PUT", "/api/invoices/" + i.id, { [inp.dataset.d]: inp.value });
      reloadPreview();
    });
  }));
}

let previewDrafts = [];
let invoiceFilter = "all";
async function renderInvoices() {
  const el = $("#invoices-list");
  const next = nextInvoiceDate();
  try { previewDrafts = await api("GET", "/api/invoices/preview?today=" + isoDate(now())); } catch (_) { previewDrafts = []; }
  const thisMonth = now().toLocaleDateString("en-US", { month: "long" });
  const notice = previewDrafts.length
    ? '<div class="notice row between"><div><strong>' + previewDrafts.length + " invoice" + (previewDrafts.length === 1 ? "" : "s") + " for " + thisMonth + " will be ready on " + short(next) + '.</strong><span class="muted">' + money(previewDrafts.reduce((a, d) => a + d.total, 0)) + " so far from this month's hours.</span></div><button class=\"btn small\" data-preview>Preview</button></div>"
    : '<div class="notice"><strong>Next invoices are made on ' + short(next) + '.</strong><span class="muted">Nothing to bill for ' + thisMonth + " yet.</span></div>";
  const group = (title, list, cols) => list.length ? "<h2>" + title + "</h2><table><tr><th>Invoice</th><th>Client</th><th>For</th><th class=\"num\">Amount</th><th>Status</th><th>" + cols + "</th></tr>" +
    list.map((i) => '<tr class="clickable" data-invoice-id="' + i.id + '"><td><strong>' + esc(i.number) + "</strong></td><td>" + esc(clientById(i.client_id)?.name || "") + "</td><td>" + invoiceMonth(i) + '</td><td class="num">' + money(i.total) + "</td><td>" + invoiceTag(i) + "</td><td>" + (i.status === "draft" ? '<button class="btn small">Review</button>' : i.status === "paid" ? "" : esc(longDate(i.due_date))) + "</td></tr>").join("") + "</table>" : "";
  // One list, filtered by the toggle: drafts, paid, or everything.
  const filters = { draft: ["Draft", (i) => i.status === "draft"], paid: ["Paid", (i) => i.status === "paid"], all: ["All", () => true] };
  const shown = S.invoices.filter(filters[invoiceFilter][1]);
  const toggle = '<div class="seg invoice-filter">' + Object.entries(filters).map(([k, [label, test]]) => '<button data-filter="' + k + '"' + (k === invoiceFilter ? ' class="active"' : "") + ">" + label + ' <span class="seg-count">' + S.invoices.filter(test).length + "</span></button>").join("") + "</div>";
  const empty = { draft: "No drafts waiting to be sent.", paid: "No paid invoices yet.", all: "" }[invoiceFilter];
  el.innerHTML = notice + (S.invoices.length
    ? toggle + (shown.length ? group("", shown, "Due").replace("<h2></h2>", "") : '<p class="muted">' + empty + "</p>")
    : '<div class="empty-state"><p>No invoices yet. On ' + short(next) + " the app makes one for every contract with billable time last month, plus an email draft for each.</p></div>");
  $$("[data-filter]", el).forEach((b) => b.addEventListener("click", () => { invoiceFilter = b.dataset.filter; renderInvoices(); }));
  $$("tr[data-invoice-id]", el).forEach((r) => r.addEventListener("click", () => openInvoice(Number(r.dataset.invoiceId))));
  $("[data-preview]", el)?.addEventListener("click", showPreview);
}
function showPreview() {
  const el = $("#form-drawer");
  el.innerHTML = '<div class="drawer-head"><h1>Coming on ' + short(nextInvoiceDate()) + '</h1><button class="icon-btn" data-close aria-label="Close"><svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg></button></div><p class="muted">From this month\'s hours so far. These become real invoices on the day, using the hours as they stand then.</p>' +
    previewDrafts.map((d) => "<h2>" + esc(d.number) + " &middot; " + esc(d.client_name) + '</h2><table><tr><th>Work</th><th class="num">Hours</th><th class="num">Amount</th></tr>' +
      d.lines.map((l) => "<tr><td>" + esc(l.description) + '</td><td class="num">' + (l.hours ?? "") + '</td><td class="num">' + money(l.amount) + "</td></tr>").join("") +
      '<tr><td><strong>Total</strong></td><td></td><td class="num"><strong>' + money(d.total) + "</strong></td></tr></table>").join("");
  $("[data-close]", el).addEventListener("click", closeFormDrawer);
  openDrawer(el);
}

let openInvoiceId = null;
function openInvoice(id) {
  openInvoiceId = id;
  renderInvoiceDetail(id);
  showDetail("page-invoices", "invoice-detail");
}
// The invoice preview is the full-width page scaled down to the column, so it reads like the PDF instead of reflowing.
const INVOICE_PAGE_WIDTH = 760;
function fitInvoicePreview(wrap) {
  const frame = $("iframe", wrap);
  const fit = () => {
    const doc = frame.contentDocument;
    if (!doc || !doc.body || !wrap.clientWidth) return;
    const scale = wrap.clientWidth / INVOICE_PAGE_WIDTH;
    const height = doc.documentElement.scrollHeight;
    frame.style.height = height + "px";
    frame.style.transform = "scale(" + scale + ")";
    wrap.style.height = Math.ceil(height * scale) + "px";
  };
  frame.addEventListener("load", () => { fit(); frame.contentDocument.fonts?.ready.then(fit); });
  new ResizeObserver(fit).observe(wrap);
}

function renderInvoiceDetail(id) {
  const i = S.invoices.find((x) => x.id === id);
  const el = $("#invoice-detail");
  if (!i) { showDetail("page-invoices", "invoices-list-view"); return; }
  const c = clientById(i.client_id), k = contractById(i.contract_id);
  const actions = i.status === "draft"
    ? (i.contract_id ? '<button class="btn small" data-rebuild>Rebuild from hours</button>' : "") + '<button class="btn small" data-status="sent">Mark as sent</button>'
    : i.status === "sent" ? '<button class="btn small" data-status="paid">Mark as paid</button><button class="btn small" data-status="draft">Back to ready to send</button>'
    : '<button class="btn small" data-status="sent">Mark as unpaid</button>';
  el.innerHTML = '<button class="back" data-back>&larr; All invoices</button><div class="row between"><div><h1 style="margin:0">' + esc(i.number) + '</h1><p class="sub" style="margin-top:6px">' + esc(c?.name) + " &middot; " + invoiceMonth(i) + (k ? " &middot; " + esc(k.name) : "") + " &middot; " + invoiceTag(i) + '</p></div><div class="detail-actions">' + actions +
    '<a class="btn small" href="/invoices/' + i.id + '/pdf?download=1">Download PDF</a></div></div>' +
    (i.contract_id ? "" : '<label class="check repeat-toggle"><input type="checkbox" data-repeat' + (i.repeat_monthly ? " checked" : "") + '> Repeat every month' +
      '<span class="muted" data-repeat-note>' + (i.repeat_monthly ? " &middot; next copy " + short(nextInvoiceDate()) : "") + "</span></label>") +
    '<div class="split"><a class="invoice-open" href="/invoices/' + i.id + '/pdf" target="_blank" rel="noopener" title="Open ' + esc(i.number) + '.pdf"><iframe class="invoice-frame" src="/invoices/' + i.id + '/print?embed=1" title="Invoice ' + esc(i.number) + '" tabindex="-1"></iframe><span class="invoice-open-hint">Open PDF</span></a>' +
    '<div><div class="email email-fields">' +
    '<div class="field"><span>To</span><input data-f="email_to" value="' + esc(i.email_to) + '"></div>' +
    '<div class="field"><span>Cc</span><input data-f="email_cc" value="' + esc(i.email_cc) + '"></div>' +
    '<div class="field"><span>Subject</span><input data-f="email_subject" value="' + esc(i.email_subject) + '"></div>' +
    '<div class="body"><textarea data-f="email_body">' + esc(i.email_body) + "</textarea></div>" +
    '<span class="tag attach">Attach ' + esc(i.number) + '.pdf (use Download PDF)</span></div>' +
    '<div class="row" style="margin-top:14px"><button class="btn primary" data-mail>Open in my email</button><button class="btn" data-copy>Copy email</button></div>' +
    (i.status === "draft" ? '<div style="margin-top:22px"><button class="btn ghost-danger" data-delete>Delete invoice</button></div>' : "") + "</div></div>" +
    (i.status === "draft" ? lineEditorHtml(i) : "");
  wireLineEditor(i, el);
  $("[data-repeat]", el)?.addEventListener("change", async (ev) => {
    const on = ev.target.checked;
    await api("PUT", "/api/invoices/" + id, { repeat_monthly: on });
    i.repeat_monthly = on ? 1 : 0;
    $("[data-repeat-note]", el).innerHTML = on ? " &middot; next copy " + short(nextInvoiceDate()) : "";
    toast(on ? "A copy will be made on " + short(nextInvoiceDate()) + ", then every month" : "No longer repeats");
  });
  fitInvoicePreview($(".invoice-open", el));
  $("[data-back]", el).addEventListener("click", async () => { await flushSaves(); openInvoiceId = null; showDetail("page-invoices", "invoices-list-view"); await refresh(); });
  $$("[data-f]", el).forEach((inp) => inp.addEventListener("input", () => {
    const patch = { [inp.dataset.f]: inp.value };
    Object.assign(i, patch);
    saveLater("invoice-" + id + "-" + inp.dataset.f, async () => {
      await api("PUT", "/api/invoices/" + id, patch);
    });
  }));
  const val = (f) => $('[data-f="' + f + '"]', el).value;
  $("[data-mail]", el).addEventListener("click", () => {
    const params = [];
    if (val("email_cc")) params.push("cc=" + encodeURIComponent(val("email_cc")));
    if (S.settings.email_copy_me && S.settings.email) params.push("bcc=" + encodeURIComponent(S.settings.email));
    params.push("subject=" + encodeURIComponent(val("email_subject")));
    params.push("body=" + encodeURIComponent(val("email_body")));
    window.open("mailto:" + encodeURIComponent(val("email_to")).replace(/%40/g, "@").replace(/%2C/g, ",") + "?" + params.join("&"), "_blank");
  });
  $("[data-copy]", el).addEventListener("click", async () => {
    await navigator.clipboard.writeText("To: " + val("email_to") + (val("email_cc") ? "\nCc: " + val("email_cc") : "") + "\nSubject: " + val("email_subject") + "\n\n" + val("email_body"));
    toast("Email copied");
  });
  $$("[data-status]", el).forEach((b) => b.addEventListener("click", async () => {
    await flushSaves();
    await api("PUT", "/api/invoices/" + id, { status: b.dataset.status, today: isoDate(now()) });
    toast(b.dataset.status === "sent" ? "Marked as sent" : b.dataset.status === "paid" ? "Marked as paid" : "Moved back to ready to send");
    await refresh();
  }));
  $("[data-rebuild]", el)?.addEventListener("click", async () => {
    await flushSaves();
    const r = await api("POST", "/api/invoices/" + id + "/rebuild");
    await refresh();
    if (r.deleted) { toast("No billable time left, so the invoice was removed"); showDetail("page-invoices", "invoices-list-view"); }
    else { toast("Rebuilt from your hours"); openInvoice(r.id); }
  });
  $("[data-delete]", el)?.addEventListener("click", async () => {
    if (!confirm("Delete " + i.number + "? It won't be made again automatically. This can't be undone.")) return;
    await api("DELETE", "/api/invoices/" + id);
    openInvoiceId = null;
    showDetail("page-invoices", "invoices-list-view");
    await refresh();
  });
}

// ---------- scheduled ----------
// What the app will do on its own: on invoice day, make an invoice for every billable contract and draft the
// email that goes with it. Upcoming items come from this month's hours so far.
const ICON_INVOICE = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 1.5h9v13l-1.8-1.2-1.6 1.2-1.6-1.2-1.6 1.2-1.6-1.2-.8.5z"/><path d="M6 5.5h4M6 8h4"/></svg>';
const ICON_EMAIL = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="3.5" width="13" height="9" rx="1.5"/><path d="m2 4.5 6 4.5 6-4.5"/></svg>';
function relDay(d) {
  const days = Math.round((startOfDay(d) - startOfDay(now())) / 86400000);
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days > 1) return "In " + days + " days";
  if (days === -1) return "Yesterday";
  return -days + " days ago";
}
async function renderScheduled() {
  const el = $("#scheduled-list");
  const runDate = nextInvoiceDate();
  const period = new Date(runDate.getFullYear(), runDate.getMonth() - 1, 1);
  const periodName = period.toLocaleDateString("en-US", { month: "long" });
  const periodEnd = new Date(period.getFullYear(), period.getMonth() + 1, 0);
  // Contracts billed monthly that overlap the month being invoiced.
  const billable = S.contracts.filter((k) => k.rate_type !== "fixed" && (!k.start_date || parseLocal(k.start_date) <= periodEnd) && (!k.end_date || parseLocal(k.end_date) >= period));
  if (!S.contracts.length) {
    el.innerHTML = '<div class="empty-state"><p>Nothing scheduled yet. Once you add a contract, its monthly invoice and email draft show up here.</p><button class="btn primary" data-add>Add contract</button></div>';
    $("[data-add]", el).addEventListener("click", () => addContract());
    return;
  }
  let drafts = [];
  try { drafts = await api("GET", "/api/invoices/preview?today=" + isoDate(now())); } catch (_) { /* show without amounts */ }
  const draftFor = (k) => drafts.find((d) => d.contract_id === k.id);
  const row = (icon, title, sub, when, extra = "") =>
    '<div class="sched-row">' + '<span class="sched-icon">' + icon + "</span>" +
    '<div class="sched-main"><div class="sched-title">' + title + '</div><div class="sched-sub">' + sub + "</div></div>" +
    '<div class="sched-when">' + extra + when + "</div></div>";
  let up = "";
  billable.forEach((k) => {
    const c = clientById(k.client_id);
    const d = draftFor(k);
    const to = k.billing_email || c?.email || "";
    const name = esc(c?.name || "") + " / " + esc(k.name);
    const status = d ? "" : '<span class="tag">Skipped if no hours</span>';
    const invoiceSub = d
      ? "For " + periodName + " &middot; " + (k.rate_type === "hourly" ? dur(d.hours) + " h so far, " : "") + money(d.total) + (k.rate_type === "hourly" ? " so far" : "")
      : "For " + periodName + " &middot; no billable time yet";
    up += '<div class="sched-pair" data-contract-id="' + k.id + '">' +
      row(ICON_INVOICE, "Make invoice " + (d ? esc(d.number) + " " : "") + "&middot; " + name, invoiceSub, "", status) +
      row(ICON_EMAIL, "Draft invoice email &middot; " + name, to ? "To " + esc(to) + (k.cc_emails ? ", copy " + esc(k.cc_emails) : "") : '<span class="warn-text">No billing email on this contract yet</span>', "") +
      "</div>";
  });
  const skipped = S.contracts.filter((k) => k.rate_type === "fixed");
  el.innerHTML =
    '<div class="sched-day"><div class="sched-date"><strong>' + runDate.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }) + "</strong>" +
    '<span class="tag">' + relDay(runDate) + "</span></div>" +
    (up || '<p class="muted">No contracts to bill for ' + periodName + ".</p>") + "</div>" +
    (skipped.length ? '<p class="muted small-note" style="margin-top:10px">Fixed-price contracts aren\'t invoiced monthly: ' + skipped.map((k) => esc(k.name)).join(", ") + ".</p>" : "") +
    "";
  $$(".sched-pair[data-contract-id]", el).forEach((p) => p.addEventListener("click", () => openContract(Number(p.dataset.contractId))));
}

// ---------- settings ----------
let settingsRendered = false;
function renderSettings() {
  settingsRendered = true;
  const s = S.settings;
  const input = (key, type = "text", attrs = "") => '<input data-key="' + key + '" type="' + type + '" value="' + esc(s[key]) + '" ' + attrs + ">";
  const select = (key, opts) => '<select data-key="' + key + '">' + opts.map(([v, l]) => '<option value="' + v + '"' + (String(s[key]) === String(v) ? " selected" : "") + ">" + l + "</option>").join("") + "</select>";
  const method = (key, label, placeholder) => '<dt><label class="check"><input type="checkbox" data-method="' + key + '"' + (s[key]?.on ? " checked" : "") + "> " + label + '</label></dt><dd><input data-method-value="' + key + '" value="' + esc(s[key]?.value || "") + '" placeholder="' + placeholder + '"></dd>';
  const bank = s.pay_bank || {};
  const pick = localStorage.getItem("freelance-theme") || "dark";
  $("#settings-form").innerHTML =
    '<h2>Appearance</h2><div class="theme-pick" id="theme-pick">' +
    [["dark", "Dark"], ["light", "Light"], ["auto", "Match my computer"]].map(([v, l]) => '<button data-theme="' + v + '"' + (pick === v ? ' class="active"' : "") + '><span class="swatch ' + v + '"><i></i><i></i></span>' + l + "</button>").join("") + "</div>" +
    "<h2>Your business</h2><dl>" +
    "<dt>Profile photo</dt><dd><div class=\"row\"><span class=\"photo-preview\" id=\"photo-preview\"></span><label class=\"btn small\">" + (s.profile_image ? "Replace" : "Upload photo") + '<input type="file" id="photo-input" accept="image/png,image/jpeg,image/webp,image/gif" hidden></label>' + (s.profile_image ? '<button class="btn small" id="photo-remove">Remove</button>' : "") + "</div></dd>" +
    "<dt>Your name</dt><dd>" + input("your_name") + "</dd>" +
    "<dt>Legal business name</dt><dd>" + input("legal_name", "text", 'placeholder="As registered, like Jane Doe Studio LLC"') + "</dd>" +
    "<dt>Business name</dt><dd>" + input("business_name", "text", 'placeholder="The name you go by, if different"') + "</dd>" +
    "<dt>What you do</dt><dd>" + input("what_you_do") + "</dd>" +
    "<dt>Email</dt><dd>" + input("email", "email") + "</dd>" +
    "<dt>Phone</dt><dd>" + input("phone") + "</dd>" +
    "<dt>Website</dt><dd>" + input("website") + "</dd>" +
    "<dt>Address</dt><dd>" + addressForm(s.address_parts && Object.keys(s.address_parts).length ? s.address_parts : { line1: s.address || "" }) + "</dd>" +
    "<dt>Tax ID (EIN)</dt><dd>" + input("tax_id") + "</dd></dl>" +
    "<h2>Invoice defaults</h2><dl>" +
    "<dt>Make invoices on</dt><dd>" + select("invoice_day", [1, 2, 3, 5, 10, 15].map((d) => [d, "Day " + d + " of each month, for the month before"])) + "</dd>" +
    "<dt>Invoice numbers</dt><dd>First three letters of the company, then a number for that client, like ACM-001</dd>" +
    "<dt>Currency</dt><dd>" + select("currency", [["USD", "USD ($)"], ["EUR", "EUR (€)"], ["GBP", "GBP (£)"], ["CAD", "CAD ($)"]]) + "</dd>" +
    '<dt>Payment due</dt><dd>' + select("payment_terms_days", [[0, "On receipt"], [7, "7 days after the invoice"], [15, "15 days (Net 15)"], [30, "30 days (Net 30)"], [45, "45 days"], [60, "60 days"]]) + ' <span class="muted small-note">A contract can override this</span></dd>' +
    '<dt>Sales tax</dt><dd><div class="row">' + input("tax_rate", "number", 'step="0.01" style="width:90px"') + ' <span class="muted">%</span></div></dd>' +
    '<dt>Late fee</dt><dd><div class="row">' + input("late_fee", "number", 'step="0.1" style="width:90px"') + ' <span class="muted">% per month after the due date (0 for none)</span></div></dd>' +
    "<dt>Show hours as</dt><dd>" + select("hours_as", [["task", "One line per task, hours added up"], ["entry", "Every time entry"], ["contract", "A single line per contract"]]) + "</dd>" +
    "<dt>Round time</dt><dd>" + select("round_minutes", [[0, "Don't round"], [6, "Up to the next 6 minutes"], [15, "Up to the next 15 minutes"], [30, "Up to the next 30 minutes"]]) + "</dd>" +
    '<dt>Note at the bottom</dt><dd><textarea data-key="invoice_note" rows="2">' + esc(s.invoice_note) + "</textarea></dd></dl>" +
    "<h2>How clients can pay you</h2><dl>" +
    '<dt><label class="check"><input type="checkbox" data-method="pay_bank"' + (bank.on ? " checked" : "") + '> Bank transfer</label></dt><dd><div class="row"><input data-bank="bank" value="' + esc(bank.bank) + '" placeholder="Bank"><input data-bank="routing" value="' + esc(bank.routing) + '" placeholder="Routing"><input data-bank="account" value="' + esc(bank.account) + '" placeholder="Account"></div></dd>' +
    method("pay_zelle", "Zelle", "Email or phone") + method("pay_paypal", "PayPal", "PayPal email") + method("pay_venmo", "Venmo", "@username") + method("pay_card", "Card payment link", "https://buy.stripe.com/...") + method("pay_check", "Check", "Make checks payable to") +
    "</dl><h2>Invoice emails</h2><dl>" +
    '<dt>Subject</dt><dd>' + input("email_subject") + '<div class="muted small-note" style="margin-top:4px">{number} and {month} are filled in for you</div></dd>' +
    '<dt>Sign off</dt><dd><textarea data-key="email_signoff" rows="2">' + esc(s.email_signoff) + "</textarea></dd>" +
    '<dt>Copy me</dt><dd><label class="check"><input type="checkbox" data-bool="email_copy_me"' + (s.email_copy_me ? " checked" : "") + "> Send me a copy of every invoice email</label></dd></dl>" +
    '<h2>Your preferences</h2><p class="muted pref-help">Write anything about how you like invoices and emails handled. Your assistant reads this every time it makes an invoice or writes an email, and you can also tell it in chat to add something here.</p>' +
    '<textarea class="prefs" rows="12" id="prefs">' + esc(S.preferences) + '</textarea>';
  const root = $("#settings-form");
  $$("#theme-pick button", root).forEach((b) => b.addEventListener("click", () => applyTheme(b.dataset.theme)));
  const save = (patch) => {
    Object.assign(S.settings, patch);
    saveLater("settings", async () => {
      await api("PUT", "/api/settings", S.settings);
      $("#brand-name").textContent = S.settings.business_name || S.settings.legal_name || S.settings.your_name || "Margin";
      renderIdentity();
    }, 400);
  };
  $$("[data-key]", root).forEach((el) => el.addEventListener(el.tagName === "SELECT" ? "change" : "input", () => {
    const v = el.type === "number" ? Number(el.value || 0) : el.value;
    save({ [el.dataset.key]: el.tagName === "SELECT" && /^\d+$/.test(el.value) && el.dataset.key !== "invoice_day" ? Number(el.value) : v });
  }));
  $$("[data-bool]", root).forEach((el) => el.addEventListener("change", () => save({ [el.dataset.bool]: el.checked })));
  const preview = $("#photo-preview", root);
  preview.innerHTML = $("#avatar").innerHTML;
  const rerenderPhoto = async () => { await loadState(); settingsRendered = false; renderSettings(); };
  $("#photo-input", root).addEventListener("change", async (ev) => {
    const file = ev.target.files[0];
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) { toast("Choose an image under 8 MB"); return; }
    const fd = new FormData();
    fd.append("file", file);
    try { await api("POST", "/api/profile-image", fd, true); toast("Photo updated"); await rerenderPhoto(); }
    catch (e) { toast(e.message); }
  });
  $("#photo-remove", root)?.addEventListener("click", async () => { await api("DELETE", "/api/profile-image"); toast("Photo removed"); await rerenderPhoto(); });
  const addr = $(".address-form", root);
  wireAddress(addr);
  const saveAddress = () => { const parts = {}; $$("[data-a]", addr).forEach((i) => (parts[i.dataset.a] = i.value.trim())); save({ address_parts: parts }); };
  $$("[data-a]", addr).forEach((i) => i.addEventListener(i.tagName === "SELECT" ? "change" : "input", saveAddress));
  const methodPatch = (key) => {
    if (key === "pay_bank") return { pay_bank: { on: $('[data-method="pay_bank"]', root).checked, bank: $('[data-bank="bank"]', root).value, routing: $('[data-bank="routing"]', root).value, account: $('[data-bank="account"]', root).value } };
    return { [key]: { on: $('[data-method="' + key + '"]', root).checked, value: $('[data-method-value="' + key + '"]', root).value } };
  };
  $$("[data-method]", root).forEach((el) => el.addEventListener("change", () => save(methodPatch(el.dataset.method))));
  $$("[data-method-value]", root).forEach((el) => el.addEventListener("input", () => save(methodPatch(el.dataset.methodValue))));
  $$("[data-bank]", root).forEach((el) => el.addEventListener("input", () => save(methodPatch("pay_bank"))));
  $("#prefs", root).addEventListener("input", (ev) => {
    const text = ev.target.value;
    S.preferences = text;
    saveLater("preferences", async () => {
      await api("PUT", "/api/preferences", { text });
    }, 600);
  });
}

// ---------- command menu ----------
function commands() {
  const list = [
    { group: "Timer", label: S.running ? "Stop timer" : "Start timer", keys: "timer start stop", run: () => { showPage("time"); (S.running ? stopTimer() : startTimer()).then(() => toast(S.running ? "Timer started" : "Timer stopped")); } },
    { group: "Timer", label: "Add time by hand", keys: "log entry manual", run: () => { showPage("time"); addEntry(); } },
    { group: "Timer", label: "Show time for a date range", keys: "report total hours", run: () => { showPage("time"); setTimeout(() => $("#range-btn").click(), 0); } },
    { group: "Create", label: "Add client", keys: "new customer crm", run: () => { showPage("clients"); addClient(); } },
    { group: "Create", label: "Add contract", keys: "new agreement", run: () => { showPage("clients"); addContract(); } },
    { group: "Create", label: "New invoice", keys: "new invoice bill make generate", run: () => { showPage("invoices"); newInvoice(); } },
    { group: "Create", label: "Blank invoice", keys: "new invoice blank manual custom", run: () => { showPage("invoices"); newInvoice("blank"); } },
    { group: "Create", label: "Preview next month's invoices", keys: "invoice bill", run: () => { showPage("invoices"); setTimeout(showPreview, 300); } },
  ];
  S.contracts.filter((k) => contractActive(k)).forEach((k) => list.push({ group: "Start timer on", label: (clientById(k.client_id)?.name || "") + " / " + k.name, keys: "timer start track", run: async () => { showPage("time"); timerContract.value = k.id; await startTimer(); toast("Timer started"); } }));
  S.clients.forEach((c) => list.push({ group: "Clients", label: c.name, keys: "client open " + (c.contacts || []).map((p) => p.name + " " + p.email).join(" "), hint: "Open", run: () => { showPage("clients"); openClient(c.id); } }));
  S.contracts.forEach((k) => list.push({ group: "Contracts", label: k.name, keys: "contract open " + (clientById(k.client_id)?.name || ""), hint: "Open", run: () => { showPage("clients"); openContract(k.id); } }));
  S.invoices.slice(0, 30).forEach((i) => list.push({ group: "Invoices", label: i.number + " · " + (clientById(i.client_id)?.name || ""), keys: "invoice open", hint: "Open", run: () => { showPage("invoices"); openInvoice(i.id); } }));
  [["Time", "time"], ["Clients", "clients"], ["Invoices", "invoices"], ["Scheduled", "scheduled"], ["Settings", "settings"]].forEach(([l, p]) => list.push({ group: "Go to", label: l, keys: "page", hint: "Page", run: () => showPage(p) }));
  list.push(
    { group: "View", label: "Show this week", keys: "calendar today", run: () => { showPage("time"); showRange(monday(now()), addDays(monday(now()), 6), true); } },
    { group: "View", label: "Show this month", keys: "calendar", run: () => { showPage("time"); showRange(new Date(now().getFullYear(), now().getMonth(), 1), new Date(now().getFullYear(), now().getMonth() + 1, 0)); } },
    { group: "View", label: "Show last month", keys: "calendar", run: () => { showPage("time"); showRange(new Date(now().getFullYear(), now().getMonth() - 1, 1), new Date(now().getFullYear(), now().getMonth(), 0)); } },
    { group: "View", label: document.documentElement.classList.contains("light") ? "Switch to dark mode" : "Switch to light mode", keys: "theme appearance", run: () => applyTheme(document.documentElement.classList.contains("light") ? "dark" : "light") },
    { group: "View", label: layoutEl.classList.contains("collapsed") ? "Expand sidebar" : "Collapse sidebar", keys: "nav menu", run: () => setCollapsed(!layoutEl.classList.contains("collapsed")) },
  );
  return list;
}
let cmdkEl = null, cmdkActive = 0, cmdkShown = [], cmdkAll = [];
function renderCmdk(q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  cmdkShown = cmdkAll.filter((c) => { const hay = (c.label + " " + c.group + " " + c.keys).toLowerCase(); return words.every((w) => hay.includes(w)); });
  if (!words.length) cmdkShown = cmdkShown.filter((c) => !["Contracts", "Invoices", "Start timer on"].includes(c.group));
  cmdkActive = Math.min(cmdkActive, Math.max(cmdkShown.length - 1, 0));
  const list = $(".cmdk-list", cmdkEl);
  if (!cmdkShown.length) { list.innerHTML = '<div class="cmdk-empty">Nothing matches "' + esc(q) + '"</div>'; return; }
  let html = "", group = "";
  cmdkShown.forEach((c, i) => {
    if (c.group !== group) { group = c.group; html += '<div class="cmdk-group">' + esc(group) + "</div>"; }
    html += '<div class="cmdk-item' + (i === cmdkActive ? " active" : "") + '" data-i="' + i + '"><span>' + esc(c.label) + '</span><span class="hint">' + esc(c.hint || "") + "</span></div>";
  });
  list.innerHTML = html;
  $(".cmdk-item.active", list)?.scrollIntoView({ block: "nearest" });
}
function closeCmdk() { cmdkEl?.remove(); cmdkEl = null; }
function runCmd(i) { const c = cmdkShown[i]; closeCmdk(); if (c) c.run(); }
function openCmdk() {
  if (cmdkEl) return;
  cmdkAll = commands();
  cmdkEl = document.createElement("div");
  cmdkEl.className = "cmdk-scrim";
  cmdkEl.innerHTML = '<div class="cmdk" role="dialog" aria-label="Command menu"><div class="cmdk-input"><svg viewBox="0 0 16 16"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg><input placeholder="Type a command or search" autocomplete="off"></div><div class="cmdk-list"></div><div class="cmdk-foot"><span><kbd>&uarr;</kbd> <kbd>&darr;</kbd> to move</span><span><kbd>Enter</kbd> to run</span><span><kbd>Esc</kbd> to close</span></div></div>';
  document.body.appendChild(cmdkEl);
  const input = $("input", cmdkEl);
  cmdkActive = 0;
  renderCmdk("");
  input.focus();
  input.addEventListener("input", () => { cmdkActive = 0; renderCmdk(input.value); });
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowDown") { ev.preventDefault(); cmdkActive = (cmdkActive + 1) % Math.max(cmdkShown.length, 1); renderCmdk(input.value); }
    else if (ev.key === "ArrowUp") { ev.preventDefault(); cmdkActive = (cmdkActive - 1 + cmdkShown.length) % Math.max(cmdkShown.length, 1); renderCmdk(input.value); }
    else if (ev.key === "Enter") { ev.preventDefault(); runCmd(cmdkActive); }
    else if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); closeCmdk(); }
  });
  cmdkEl.addEventListener("mousedown", (ev) => { if (ev.target === cmdkEl) closeCmdk(); });
  $(".cmdk-list", cmdkEl).addEventListener("click", (ev) => { const it = ev.target.closest(".cmdk-item"); if (it) runCmd(Number(it.dataset.i)); });
}
document.addEventListener("keydown", (ev) => {
  if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "k") { ev.preventDefault(); cmdkEl ? closeCmdk() : openCmdk(); }
});
$("#cmdk-open").addEventListener("click", openCmdk);

// ---------- start ----------
(async function start() {
  await loadState();
  try {
    const made = await api("POST", "/api/invoices/generate", { today: isoDate(now()) });
    if (made.created.length) { toast("Made " + made.created.length + " invoice" + (made.created.length === 1 ? "" : "s") + ": " + made.created.join(", ")); await loadState(); }
  } catch (_) { /* generation retries on next load */ }
  renderAll();
  // Pick up timer changes made elsewhere (another window, the command menu, the menu bar).
  setInterval(async () => {
    const before = JSON.stringify(S.running);
    try { await loadState(); } catch (_) { return; }
    if (JSON.stringify(S.running) !== before) { invalidateEntries(); renderTimer(); renderTime(); }
  }, 15000);
})();
