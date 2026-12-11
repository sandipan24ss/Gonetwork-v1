/* GoNetwork accessibility layer, shared by every page.
   Adds names/labels, dialog behaviour (focus trap, inert background, focus return)
   and keeps keyboard focus when a list is re-rendered. It never touches data or the backend. */
(() => {
  "use strict";
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const TABBABLE =
    'a[href],button,input:not([type=hidden]),select,textarea,[tabindex]:not([tabindex="-1"])';
  const visible = (el) => !el.disabled && el.offsetParent !== null;
  let uid = 0;

  /* ---------- names, labels, states ---------- */
  function decorate() {
    $$(
      ".nav-icon,.search-icon,.brand-mark,.create-circle,.profile-avatar,.empty .ring,.location-chip > span:first-child,.profile-option > span:last-child",
    ).forEach((el) => el.setAttribute("aria-hidden", "true"));
    $$("label:not([for])").forEach((label) => {
      if (label.querySelector("input,select,textarea")) return;
      const field = label.closest(".form-group,.fg,.field")?.querySelector("input,select,textarea");
      if (!field) return;
      field.id ||= "gn-field-" + ++uid;
      label.htmlFor = field.id;
    });
    $$(".close-btn,.close").forEach(
      (b) => b.hasAttribute("aria-label") || b.setAttribute("aria-label", "Close"),
    );
    $$("input[type=search]:not([aria-label])").forEach((i) =>
      i.setAttribute("aria-label", i.placeholder || "Search"),
    );
    $$(".categories,.chips").forEach((g) => {
      g.setAttribute("role", "group");
      g.setAttribute("aria-label", "Filters");
    });
    $$(".category-btn,.chip").forEach((b) =>
      b.setAttribute("aria-pressed", String(b.classList.contains("active"))),
    );
    $$(".bottom-nav").forEach((n) => n.setAttribute("aria-label", "Main navigation"));
    $$(".nav-btn").forEach((b) =>
      b.classList.contains("active")
        ? b.setAttribute("aria-current", "page")
        : b.removeAttribute("aria-current"),
    );
  }

  /* ---------- dialogs ---------- */
  const DIALOGS = [
    {
      host: ".modal-overlay,.overlay",
      panel: ".modal",
      isOpen: (h) => h.classList.contains("show"),
    },
    { host: ".chat", panel: null, isOpen: (h) => h.classList.contains("show") },
    { host: "#sheet", panel: null, isOpen: () => document.body.classList.contains("sheet-open") },
  ];
  let active = null;

  function findOpen() {
    for (const d of DIALOGS) {
      for (const host of $$(d.host)) {
        if (d.isOpen(host)) return { host, panel: d.panel ? host.querySelector(d.panel) : host };
      }
    }
    return null;
  }
  function activate({ host, panel }) {
    active = { host, panel, trigger: document.activeElement, inerted: [] };
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    const heading = panel.querySelector("h2");
    if (heading) {
      heading.id ||= "gn-dialog-" + ++uid;
      panel.setAttribute("aria-labelledby", heading.id);
    }
    for (const el of document.body.children) {
      if (
        el === host ||
        el.contains(host) ||
        el.id === "toast" ||
        el.tagName === "SCRIPT" ||
        el.inert
      )
        continue;
      el.inert = true;
      active.inerted.push(el);
    }
    requestAnimationFrame(() => {
      const first =
        $$("input,select,textarea", panel).find(visible) || $$(TABBABLE, panel).find(visible);
      if (first) first.focus();
      else {
        panel.tabIndex = -1;
        panel.focus();
      }
    });
  }
  function deactivate() {
    const { trigger, inerted } = active;
    active = null;
    inerted.forEach((el) => {
      el.inert = false;
    });
    if (trigger && trigger !== document.body && document.contains(trigger)) trigger.focus();
  }
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Tab" || !active) return;
    const items = $$(TABBABLE, active.panel).filter(visible);
    if (!items.length) return;
    const first = items[0],
      last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });

  /* ---------- keep keyboard focus when a list re-renders ---------- */
  const KEEP = "#feed,#membersView,#chatList";
  const sig = (el) =>
    el.dataset.action
      ? el.dataset.action + ":" + (el.dataset.arg || "")
      : el.dataset.id || el.textContent.trim();
  let kept = null;
  document.addEventListener("focusin", (e) => {
    const host = e.target.closest && e.target.closest(KEEP);
    kept = host && e.target !== host ? { host: "#" + host.id, key: sig(e.target) } : null;
  });
  document.addEventListener("pointerdown", (e) => {
    if (!e.target.closest(KEEP)) kept = null;
  });
  function restoreFocus() {
    if (!kept || document.activeElement !== document.body) return;
    const match = $$(kept.host + " button," + kept.host + " a").find((el) => sig(el) === kept.key);
    if (match) match.focus({ preventScroll: true });
  }

  /* ---------- announce loading states ---------- */
  const BUSY = "#feed,#chatList,#membersView";
  const busyState = new WeakMap();
  function announceBusy() {
    $$(BUSY).forEach((host) => {
      const busy = !!host.querySelector(".skel, .skel-card, .skel-row");
      if (busyState.get(host) === busy) return;
      busyState.set(host, busy);
      host.setAttribute("aria-busy", busy ? "true" : "false");
    });
  }

  /* ---------- run on every DOM change (idempotent, one per frame) ---------- */
  let queued = false;
  function sync() {
    queued = false;
    decorate();
    announceBusy();
    const open = findOpen();
    if (open && (!active || active.host !== open.host)) {
      if (active) deactivate();
      activate(open);
    } else if (!open && active) deactivate();
    restoreFocus();
  }
  new MutationObserver(() => {
    if (!queued) {
      queued = true;
      requestAnimationFrame(sync);
    }
  }).observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["class"],
  });
  sync();
})();
