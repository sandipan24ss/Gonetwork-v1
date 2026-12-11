/* Small shared helpers with no Firebase or page dependencies (unit-tested in /tests). */
const HTML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" };

export function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
}

export function initials(name) {
  return (
    String(name || "U")
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0] || "")
      .join("")
      .toUpperCase() || "U"
  );
}

export function timeAgo(timestamp, now = Date.now()) {
  const seconds = Math.floor((now - Number(timestamp || now)) / 1000);
  if (seconds < 60) return "Just now";
  if (seconds < 3600) return Math.floor(seconds / 60) + " min ago";
  if (seconds < 86400) return Math.floor(seconds / 3600) + " hr ago";
  const days = Math.floor(seconds / 86400);
  return days + (days === 1 ? " day ago" : " days ago");
}

/* One click listener for the whole page: <button data-action="join" data-arg="abc">
   calls handlers.join("abc", button, event). Replaces inline onclick="..." attributes. */
export function bindActions(handlers) {
  /* tells assets/session.js that this page's module really ran, so a tap on a dead button can be
     explained instead of silently ignored */
  if (window.GNSession && window.GNSession.actionsReady) window.GNSession.actionsReady();
  document.addEventListener("click", (event) => {
    const target = /** @type {Element} */ (event.target);
    const el = /** @type {HTMLElement} */ (target.closest("[data-action]"));
    if (!el || /** @type {HTMLButtonElement} */ (el).disabled) return;
    const handler = handlers[el.dataset.action];
    if (handler) handler(el.dataset.arg, el, event);
  });
}

/* Maps a post category (e.g. "Bikes & Bike Accessories") to a feed filter chip. */
export function categoryGroup(category) {
  const c = String(category || "")
    .toLowerCase()
    .trim();
  if (!c) return "Other";
  const has = (...words) => words.some((w) => c.includes(w));
  if (has("electronic", "mobile", "computer", "appliance")) return "Electronics";
  if (has("bike")) return "Bikes";
  if (has("car")) return "Cars";
  if (has("furniture")) return "Furniture";
  if (has("construction", "cement", "steel")) return "Construction";
  if (has("cloth", "apparel", "fashion")) return "Clothing";
  if (has("agri", "farm", "crop", "seed")) return "Agriculture";
  return "Other";
}

/* Loading placeholders. They use only the classes defined in a11y.css. */
export function skeletonFeed(label = "Loading…", cards = 2) {
  const card = `
    <div class="skel-card" aria-hidden="true">
      <span class="skel skel-title"></span>
      <span class="skel skel-line"></span>
      <span class="skel skel-line" style="width:70%"></span>
      <div style="display:flex;gap:10px;margin-top:16px">
        <span class="skel skel-btn"></span><span class="skel skel-btn"></span>
      </div>
    </div>`;
  return `<div class="skel-stack" role="status" aria-label="${esc(label)}">${card.repeat(Math.max(1, cards))}</div>`;
}

export function skeletonRows(rows = 6) {
  const row = `
    <div class="skel-row" aria-hidden="true">
      <span class="skel skel-circle" style="width:44px;height:44px"></span>
      <div style="flex:1">
        <span class="skel skel-line" style="width:45%;margin:0 0 8px"></span>
        <span class="skel skel-line" style="width:70%;margin:0"></span>
      </div>
    </div>`;
  return `<div role="status" aria-label="Loading conversations">${row.repeat(Math.max(1, rows))}</div>`;
}

export function skeletonBubbles(count = 4) {
  let html = "";
  for (let i = 0; i < Math.max(1, count); i++) {
    html += `<span class="skel skel-bubble${i % 3 === 2 ? " me" : ""}"></span>`;
  }
  return `<div aria-live="off">${html}</div>`;
}

/**
 * Asks the user to confirm a destructive action. Returns Promise<boolean>.
 * Reuses the .modal-overlay/.modal markup so a11y.js applies its focus trap.
 * @param {{title?: string, body?: string, confirmLabel?: string, cancelLabel?: string, danger?: boolean}} [options]
 * @returns {Promise<boolean>}
 */
export function confirmDialog({
  title,
  body,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  danger = true,
} = {}) {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay show";
    overlay.innerHTML = `
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-header"><h2>${esc(title || "Are you sure?")}</h2></div>
        <p class="confirm-body">${esc(body || "")}</p>
        <div class="confirm-actions">
          <button type="button" class="confirm-cancel">${esc(cancelLabel)}</button>
          <button type="button" class="confirm-ok${danger ? " danger" : ""}">${esc(confirmLabel)}</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    const ok = overlay.querySelector(".confirm-ok");
    const cancel = overlay.querySelector(".confirm-cancel");
    const done = (answer) => {
      overlay.remove();
      document.removeEventListener("keydown", onKey, true);
      resolve(answer);
    };
    const onKey = (event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        done(false);
      }
    };
    ok.addEventListener("click", () => done(true));
    cancel.addEventListener("click", () => done(false));
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) done(false);
    });
    document.addEventListener("keydown", onKey, true);
    requestAnimationFrame(() => /** @type {HTMLElement} */ (ok).focus());
  });
}

/* ---------- searching and filtering (pure, unit-tested) ---------- */

/* Splits a query into words. Every word must be present for a match. */
export function searchWords(query) {
  return String(query || "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

/* Word-boundary match on a single token: "car" matches "Cars & Car Accessories"
   and "car" but not "carton", "scar" or "macaroni". */
function tokenMatches(text, word) {
  if (!word) return true;
  let from = 0;
  while (true) {
    const at = text.indexOf(word, from);
    if (at === -1) return false;
    const before = at === 0 ? " " : text[at - 1];
    const afterAt = at + word.length;
    const after = afterAt >= text.length ? " " : text[afterAt];
    if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) return true;
    from = at + 1;
  }
}

/* True when every word of the query appears as a whole word in one of the fields. */
export function matchesSearch(query, fields) {
  const words = searchWords(query);
  if (!words.length) return true;
  const text = fields.filter(Boolean).join(" • ").toLowerCase();
  return words.every((word) => tokenMatches(text, word));
}

/* Wraps the matched words of a string in <mark>, escaping everything first. */
export function highlight(text, query) {
  const safe = esc(text);
  const words = searchWords(query);
  if (!words.length) return safe;
  const unique = [...new Set(words)].sort((a, b) => b.length - a.length);
  let out = safe;
  for (const word of unique) {
    const escapedWord = esc(word).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (!escapedWord) continue;
    out = out.replace(
      new RegExp("(" + escapedWord + ")", "gi"),
      '<mark class="search-hit">$1</mark>',
    );
  }
  return out;
}

/* ---------- pagination ---------- */

/* Returns the slice to show and the counts a "Load more" control needs. */
export function paginate(list, pageSize, pageIndex) {
  const total = list.length;
  const shown = Math.min(total, Math.max(0, pageIndex + 1) * pageSize);
  return {
    items: list.slice(0, shown),
    shown,
    total,
    hasMore: shown < total,
    remaining: total - shown,
  };
}

/* ---------- message send state ---------- */

/* A message that is still being sent or failed to send, kept out of the
   server list so a live update can never drop it silently. */
export function mergeOutbox(messages, outbox) {
  return [...messages, ...outbox];
}

/* ---------- toast ---------- */

/* One toast implementation for every page. `kind` is "info" (polite) or "error"
   (assertive, announced immediately). Returns a function you call with (message, kind). */
export function createToast(elementId = "toast") {
  /** @type {{(message: string, kind?: "info"|"error"): void, timer?: any}} */
  const toast = function (message, kind = "info") {
    const element = document.getElementById(elementId);
    if (!element) return;
    element.textContent = message;
    element.setAttribute("role", kind === "error" ? "alert" : "status");
    element.setAttribute("aria-live", kind === "error" ? "assertive" : "polite");
    element.classList.toggle("toast-error", kind === "error");
    element.classList.add("show");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => element.classList.remove("show"), 5000);
  };
  return toast;
}

/* ---------- group-buy progress ---------- */

/* Turns a group buy into the numbers the card and screen readers need. */
export function groupProgress(memberCount, minMembers, maxMembers) {
  const count = Math.max(0, Number(memberCount) || 0);
  const min = Math.max(1, Number(minMembers) || 2);
  const max = Math.max(min, Number(maxMembers) || min);
  const needed = Math.max(0, min - count);
  return {
    count,
    min,
    max,
    needed,
    percent: Math.min(100, Math.round((count / min) * 100)),
    isReady: count >= min,
    isFull: count >= max,
    label:
      count >= min
        ? "Ready to buy"
        : needed + (needed === 1 ? " more member needed" : " more members needed"),
    spoken:
      count +
      " of " +
      min +
      " members joined, " +
      (count >= min ? "the group is ready" : needed + " more needed"),
  };
}

/* ---------- message outbox (scoped per conversation) ---------- */

/* Every outbox entry knows which conversation and recipient it belongs to, so a
   pending message can never appear in, or be sent to, another chat.
   entry = { id, chatId, toUid, text, created, postId, re, state } */

export function outboxForChat(outbox, chatId) {
  return (outbox || []).filter((m) => m && m.chatId === chatId);
}

export function addOutbox(outbox, entry) {
  return [...(outbox || []), entry];
}

export function setOutboxState(outbox, id, patch) {
  return (outbox || []).map((m) => (m.id === id ? { ...m, ...patch } : m));
}

export function dropOutbox(outbox, id) {
  return (outbox || []).filter((m) => m.id !== id);
}

/* The recipient a message must be sent to: the one captured when it was written,
   never whoever happens to be on screen now. */
export function recipientOf(entry) {
  return entry && entry.toUid ? entry.toUid : null;
}

/* ---------- group-buy membership ---------- */

/* Ids the membership index says you belong to. */
export function membershipsFrom(index) {
  if (!index || typeof index !== "object") return null;
  return new Set(Object.keys(index));
}

/* Groups whose membership is still unknown. `known` is a Set of ids already resolved. */
export function missingMemberships(list, known) {
  return (list || []).filter((g) => g && g.id && !(known && known.has(g.id))).map((g) => g.id);
}

/* ---------- database cursor paging ---------- */

export function dedupeById(list) {
  const seen = new Set();
  const out = [];
  for (const item of list || []) {
    if (!item || item.id == null) continue;
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

export function sortNewestFirst(list) {
  return [...(list || [])].sort((a, b) => {
    const byDate = (b.created || 0) - (a.created || 0);
    if (byDate !== 0) return byDate;
    return String(b.id || "").localeCompare(String(a.id || "")); // stable tiebreak
  });
}

/* The (created, id) pair to pass to endBefore() when asking for the next older page. */
export function pagingCursor(list) {
  const oldest = (list || []).reduce((acc, item) => {
    if (!acc) return item;
    if ((item.created || 0) < (acc.created || 0)) return item;
    if ((item.created || 0) === (acc.created || 0) && String(item.id) < String(acc.id)) return item;
    return acc;
  }, null);
  return oldest ? { created: oldest.created, id: oldest.id } : null;
}

/* ---------- dealer badge + image helpers (added with the dealer system) ---------- */

/* A post or profile is "verified" only when the backend says so. Anything else is a buyer. */
export function isVerifiedDealer(record) {
  return !!record && record.verified === true;
}

/* One label for the badge, used on cards and profiles so the words never drift apart. */
export function roleLabel(record) {
  if (isVerifiedDealer(record)) return "VERIFIED DEALER";
  return String((record && record.type) || "Buyer").toUpperCase();
}

/* The badge markup: text plus a tick that screen readers get as words, not as an emoji. */
export function verifiedBadge(record) {
  if (!isVerifiedDealer(record)) return "";
  return '<span class="verified-badge"><span aria-hidden="true">✓</span><span class="sr-only">Verified dealer</span></span>';
}

/* Keep only real https image links, at most `max`, without repeats.
   The backend checks ownership again; this is only here to fail fast in the UI. */
export function cleanImageLinks(list, max = 6) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    const url = typeof item === "string" ? item.trim() : "";
    if (!/^https:\/\/[^\s]+$/i.test(url)) continue;
    if (url.length > 300) continue;
    if (!out.includes(url)) out.push(url);
    if (out.length >= max) break;
  }
  return out;
}

/* 5 MB: the same limit the backend enforces, in one place so the UI and the tests agree. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/* Is this file worth offering to the uploader? Type and size are checked before any network use. */
export function imageFileProblem(
  file,
  maxBytes = MAX_IMAGE_BYTES,
  accept = "image/jpeg,image/png,image/webp,image/gif",
) {
  if (!file) return "Choose a picture first.";
  const types = accept.split(",").map((t) => t.trim());
  if (!types.includes(file.type)) return "Use a JPG, PNG, WebP or GIF picture.";
  if (file.size > maxBytes) return "That picture is too large. The limit is 5 MB.";
  if (file.size === 0) return "That file is empty.";
  return null;
}

/* "3 pictures" / "1 picture" - used in the uploader and by screen readers. */
export function imageCountLabel(count) {
  const n = Math.max(0, Number(count) || 0);
  return n === 1 ? "1 picture" : n + " pictures";
}

/* ---------- admin dashboard ---------- */

/* The statuses the dashboard can show, in the order the tabs appear. */
export const APPLICATION_STATUSES = ["pending", "approved", "rejected", "withdrawn"];

/* A dashboard tile's caption: the numbers, already formatted, with no plural bugs. */
export function statLabel(value, singular, plural) {
  const n = Math.max(0, Number(value) || 0);
  return n + " " + (n === 1 ? singular : plural);
}

/* What an admin may do with an application, given its current state. */
export function applicationActions(state) {
  if (!state || !state.uid) return [];
  if (state.status === "pending") return ["approve", "reject"];
  if (state.status === "approved") return ["reject"];
  if (state.status === "rejected") return ["approve"];
  return [];
}

/* Short, human text for every application state. */
export function applicationStatusText(status) {
  return (
    {
      pending: "Waiting for review",
      approved: "Approved",
      rejected: "Not approved",
      withdrawn: "Withdrawn",
      none: "Not applied",
    }[status] || "Unknown"
  );
}

/* Progress of a dealer application as a percentage, for the status tracker. */
export function applicationProgress(status) {
  return { none: 0, withdrawn: 0, pending: 50, rejected: 100, approved: 100 }[status] ?? 0;
}
