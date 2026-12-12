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
export function mergeOutbox(messages, outbox, senderUid = null) {
  const pending = (outbox || []).map((message) =>
    message && !message.from && senderUid ? { ...message, from: senderUid } : message,
  );
  return [...(messages || []), ...pending];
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

/* Plain string comparison, NOT localeCompare: the cursor below and the database both order keys
   by raw string, and a locale-aware compare puts "a" before "B" while the database does not. Two
   different ideas of "the next key" is how a row gets skipped at a page boundary. */
export function sortNewestFirst(list) {
  return [...(list || [])].sort((a, b) => {
    const byDate = (b.created || 0) - (a.created || 0);
    if (byDate !== 0) return byDate;
    const ax = String(a.id || "");
    const bx = String(b.id || "");
    return ax < bx ? 1 : ax > bx ? -1 : 0; // newest key first
  });
}

/* ---------- paging cursor ----------
   The feed runs newest-first. `orderByChild("created")` on the database sorts ASCENDING, so:
     * the first page is asked for with limitToLast(N)                      -> the N newest rows
     * the next page  is asked for with endBefore(boundary) + limitToLast(N) -> the N rows just
       older than what is already on screen

   `endBefore(value, key)` takes the ordering VALUE and the row KEY as two separate arguments.
   The SDK does the joining: over REST it serialises them as one `endBefore="value,key"` parameter,
   and over the websocket as two fields. So the key handed over here must be the raw row id - not a
   pre-joined string, which would be compared as a literal and stop the page advancing. (Probing the
   REST endpoint directly suggested otherwise; the SDK source settles it.) */

export function pageCursorAt(row) {
  if (!row || typeof row !== "object") return null;
  const created = row.created;
  if (typeof created !== "number") return null;
  return { created, id: String(row.id) };
}

/* The two arguments endBefore() wants, in one place so the pages cannot disagree. */
export function endBoundary(cursor) {
  return cursor ? { value: cursor.created, key: cursor.id } : null;
}

/* The oldest row of what is loaded: the boundary for the next older page. */
export function pagingCursor(list) {
  const rows = (list || []).filter((item) => item && typeof item.created === "number");
  if (!rows.length) return null;
  const oldest = rows.reduce((acc, item) => {
    if (item.created < acc.created) return item;
    if (item.created === acc.created && String(item.id) < String(acc.id)) return item;
    return acc;
  });
  return pageCursorAt(oldest);
}

/* Fold a live page into the list already on screen.

   `live` wins over a stale copy of the same row that was paged in earlier, which is why it comes
   first: dedupeById keeps the first occurrence. The result is sorted newest-first and de-duplicated,
   so a live update can neither duplicate a row nor drop one. */
export function mergePosts(live, paged) {
  return sortNewestFirst(dedupeById([...(live || []), ...(paged || [])]));
}

/* The boundary for the next older page.

   It is ALWAYS the oldest row of the complete merged list - never of the live window alone. When
   older pages are on screen and a new post arrives, the live window slides forward; taking its
   oldest row as the boundary would move the cursor backwards, re-reading pages that are already
   displayed and then declaring the list finished while older rows remain. `exhausted` is the only
   thing that clears the cursor: a read that returned a short page proved there is nothing older. */
export function boundaryFor(merged, exhausted) {
  return exhausted ? null : pagingCursor(merged);
}

/* After a page arrives: the next boundary, or null when the database returned a short page
   (nothing older exists, so the "load more" control should disappear honestly). */
export function nextCursor(list, pageSize) {
  const rows = list || [];
  if (rows.length < pageSize) return null;
  return pagingCursor(rows);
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

/* ---------- timeouts and the "did the tab come back?" decision ----------
   Both are pure helpers (no Firebase, no DOM) so they can be unit-tested: the resume logic used
   to live inline in core.js, where nothing could reach it. */

/* Resolve with `promise`, or reject with `Error(message)` after `ms`. The timer is always cleared,
   so a fast promise never leaves a pending timeout behind, and a promise that rejects after the
   deadline cannot become an unhandled rejection. */
export function withTimeout(promise, ms, message) {
  const limit = Number(ms) > 0 ? Number(ms) : 0;
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(message || `That took longer than ${limit / 1000}s.`));
    }, limit);
    Promise.resolve(promise).then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/* Thresholds for the tab-resume probe. Named so the tests assert on the same numbers the code uses. */
export const RESUME = {
  hiddenMsBeforeProbe: 15000, // a quick tab switch is not worth a round trip
  hiddenMsBeforeRefetch: 60000, // this stale, the on-screen data is assumed out of date
  hiddenMsBeforeTokenRefresh: 600000, // 10 minutes: long enough for a token to be worth re-reading
  debounceMs: 2000, // the same resume reported twice (visibility + pageshow) runs once
  /* A back/forward-cache restore or a wake from the freezer has NO known absence, so it is treated
     as at least this long: long enough to earn the probe and a refetch, short enough not to force a
     token refresh on a tab that was merely frozen for a moment. */
  restoreTrustMs: 60000,
};

/**
 * What should happen when the tab comes back? Pure: takes the numbers, returns the plan.
 *
 *   probe    - ask the database whether the socket is really alive (always, once awake)
 *   refetch  - re-ask for data EVEN IF something is on screen
 *   refresh  - re-read the login token (it may have expired while the tab slept)
 *
 * A connection that was already down counts as "hidden too long": nothing arrived while it was
 * down, so whatever is on screen is stale whatever the clock says.
 */
export function resumePlan({ hiddenMs = 0, healthy = true } = {}) {
  const slept = Number(hiddenMs) || 0;
  return {
    probe: slept >= RESUME.hiddenMsBeforeProbe,
    refetch: healthy === false || slept >= RESUME.hiddenMsBeforeRefetch,
    refresh: slept >= RESUME.hiddenMsBeforeTokenRefresh,
  };
}
