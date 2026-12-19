"use strict";
// App-styled dropdown menus. Every <select> on the page gets a button and a menu drawn in the app's own look;
// the real <select> stays in the page, hidden, as the source of truth, so forms, values, and change events
// work exactly as before.
(function () {
  const CHEVRON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 6.5 8 10l3.5-3.5"/></svg>';
  const CHECK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5 6.5 11.5 12.5 4.5"/></svg>';
  const SEARCH_AFTER = 8; // options before the menu gets a filter box
  let openMenu = null;

  function labelOf(select) {
    const opt = select.options[select.selectedIndex];
    return opt ? opt.textContent : "";
  }
  function sync(select) {
    const w = select._sel;
    if (!w) return;
    w.label.textContent = labelOf(select);
    w.button.disabled = select.disabled;
  }

  function enhance(select) {
    if (select._sel || select.multiple) return;
    const wrap = document.createElement("span");
    wrap.className = "sel";
    if (select.getAttribute("style")) wrap.setAttribute("style", select.getAttribute("style"));
    if (select.id) wrap.dataset.for = select.id;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "sel-btn";
    button.setAttribute("aria-haspopup", "listbox");
    if (select.title) button.title = select.title;
    button.innerHTML = '<span class="sel-label"></span>' + CHEVRON;
    select.parentNode.insertBefore(wrap, select);
    wrap.appendChild(button);
    wrap.appendChild(select);
    select.classList.add("sel-native");
    select._sel = { wrap, button, label: button.querySelector(".sel-label") };
    sync(select);
    button.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (openMenu && openMenu.select === select) close();
      else open(select);
    });
    button.addEventListener("keydown", (ev) => {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(ev.key)) { ev.preventDefault(); open(select); }
    });
    new MutationObserver(() => sync(select)).observe(select, { childList: true, subtree: true, attributes: true });
  }

  function close() {
    if (!openMenu) return;
    openMenu.el.remove();
    openMenu.select._sel.button.classList.remove("open");
    openMenu.select._sel.button.setAttribute("aria-expanded", "false");
    openMenu = null;
  }

  function choose(select, value) {
    if (select.value !== value) {
      select.value = value;
      select.dispatchEvent(new Event("input", { bubbles: true }));
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }
    close();
    select._sel.button.focus();
  }

  function open(select) {
    close();
    const btn = select._sel.button;
    const el = document.createElement("div");
    el.className = "sel-menu";
    el.setAttribute("role", "listbox");
    const options = [...select.options].map((o) => ({ value: o.value, label: o.textContent, disabled: o.disabled }));
    const withSearch = options.length > SEARCH_AFTER;
    el.innerHTML = (withSearch ? '<input class="sel-search" placeholder="Search" autocomplete="off">' : "") + '<div class="sel-list"></div>';
    document.body.appendChild(el);
    openMenu = { el, select };
    btn.classList.add("open");
    btn.setAttribute("aria-expanded", "true");
    const list = el.querySelector(".sel-list");
    let shown = options, active = Math.max(0, options.findIndex((o) => o.value === select.value));
    const render = () => {
      list.innerHTML = shown.length
        ? shown.map((o, i) => '<div class="sel-opt' + (i === active ? " active" : "") + (o.value === select.value ? " selected" : "") + (o.disabled ? " disabled" : "") + '" role="option" data-i="' + i + '"><span>' + escapeHtml(o.label) + "</span>" + (o.value === select.value ? CHECK : "") + "</div>").join("")
        : '<div class="sel-empty">No matches</div>';
      list.querySelector(".sel-opt.active")?.scrollIntoView({ block: "nearest" });
    };
    render();
    // Under the button, or above it when there isn't room below; never narrower than the button.
    const r = btn.getBoundingClientRect();
    el.style.minWidth = r.width + "px";
    el.style.left = Math.min(r.left, window.innerWidth - el.offsetWidth - 8) + "px";
    const below = window.innerHeight - r.bottom - 8;
    if (el.offsetHeight > below && r.top > below) el.style.top = Math.max(8, r.top - el.offsetHeight - 4) + "px";
    else el.style.top = r.bottom + 4 + "px";

    const keyTarget = withSearch ? el.querySelector(".sel-search") : el;
    if (!withSearch) el.tabIndex = -1;
    keyTarget.focus();
    let typed = "", typedAt = 0;
    keyTarget.addEventListener("keydown", (ev) => {
      if (ev.key === "ArrowDown") { ev.preventDefault(); active = Math.min(shown.length - 1, active + 1); render(); }
      else if (ev.key === "ArrowUp") { ev.preventDefault(); active = Math.max(0, active - 1); render(); }
      else if (ev.key === "Enter") { ev.preventDefault(); if (shown[active] && !shown[active].disabled) choose(select, shown[active].value); }
      else if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); close(); btn.focus(); }
      else if (ev.key === "Tab") close();
      else if (!withSearch && ev.key.length === 1) {
        typed = Date.now() - typedAt > 700 ? ev.key.toLowerCase() : typed + ev.key.toLowerCase();
        typedAt = Date.now();
        const i = shown.findIndex((o) => o.label.toLowerCase().startsWith(typed));
        if (i >= 0) { active = i; render(); }
      }
    });
    if (withSearch) keyTarget.addEventListener("input", () => {
      const words = keyTarget.value.toLowerCase().split(/\s+/).filter(Boolean);
      shown = options.filter((o) => words.every((w) => o.label.toLowerCase().includes(w)));
      active = 0;
      render();
    });
    list.addEventListener("mousedown", (ev) => ev.preventDefault());
    list.addEventListener("click", (ev) => {
      const opt = ev.target.closest(".sel-opt");
      if (opt && !opt.classList.contains("disabled")) choose(select, shown[Number(opt.dataset.i)].value);
    });
    list.addEventListener("mousemove", (ev) => {
      const opt = ev.target.closest(".sel-opt");
      if (opt && Number(opt.dataset.i) !== active) { active = Number(opt.dataset.i); list.querySelectorAll(".sel-opt").forEach((o) => o.classList.toggle("active", o === opt)); }
    });
    el.addEventListener("mousedown", (ev) => ev.stopPropagation());
  }

  function escapeHtml(v) {
    return String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  // Setting .value from code changes no event, so keep the label in step through the property itself.
  const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
  Object.defineProperty(HTMLSelectElement.prototype, "value", {
    get() { return desc.get.call(this); },
    set(v) { desc.set.call(this, v); sync(this); },
    configurable: true,
  });
  const idx = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "selectedIndex");
  Object.defineProperty(HTMLSelectElement.prototype, "selectedIndex", {
    get() { return idx.get.call(this); },
    set(v) { idx.set.call(this, v); sync(this); },
    configurable: true,
  });

  document.addEventListener("mousedown", (ev) => { if (openMenu && !ev.target.closest(".sel-menu")) close(); });
  window.addEventListener("resize", close);
  document.addEventListener("scroll", (ev) => { if (openMenu && !openMenu.el.contains(ev.target)) close(); }, true);
  document.addEventListener("change", (ev) => { if (ev.target.tagName === "SELECT") sync(ev.target); }, true);

  const enhanceAll = (root) => root.querySelectorAll?.("select").forEach(enhance);
  new MutationObserver((records) => records.forEach((r) => r.addedNodes.forEach((n) => {
    if (n.nodeType !== 1) return;
    if (n.tagName === "SELECT") enhance(n);
    else enhanceAll(n);
  }))).observe(document.documentElement, { childList: true, subtree: true });
  enhanceAll(document);
})();
