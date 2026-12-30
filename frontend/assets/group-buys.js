import {
  ref,
  onValue,
  get,
  query,
  orderByChild,
  limitToLast,
  endBefore,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import {
  db,
  api,
  authenticate,
  authError,
  report,
  watchAuth,
  connectionState,
  onConnectionRestored,
  onTabResumed,
} from "./core.js";
import {
  esc,
  initials,
  bindActions,
  skeletonFeed,
  skeletonBubbles,
  confirmDialog,
  matchesSearch,
  paginate,
  createToast,
  groupProgress,
  membershipsFrom,
  missingMemberships,
  dedupeById,
  sortNewestFirst,
  pagingCursor,
  endBoundary,
} from "./utils.js";

/* ---------- state ---------- */
let groups = [];
let loaded = false;
let authReady = false; // false = still checking login (never treated as "logged out")
let loadError = "";
let user = null;
let joined = {}; // groupId -> true/false (am I a member?)
let filter = "all";
let pageIndex = 0; // "Load more" clicks
/* ?perPage=N overrides the page size, handy for QA and the e2e tests */
const PAGE_SIZE = Math.max(1, Number(new URLSearchParams(location.search).get("perPage")) || 10);
const delta = {}; // groupId -> {base, d}: member count change shown instantly, before the backend confirms
const busy = {}; // groupId -> true while its join/leave request runs
const $ = (id) => document.getElementById(id);

/* ---------- optional demand brief: read-only, bounded market signal ---------- */
const demandForm = $("demandForm");
const demandStatus = $("demandStatus");
const demandResult = $("demandResult");
let demandRequest = 0;
demandForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const product = $("demandProduct").value.trim();
  const location = $("demandLocation").value.trim();
  if (product.length < 2) return;
  const ticket = ++demandRequest;
  const button = $("demandCheck");
  button.disabled = true;
  button.textContent = "Checking…";
  demandStatus.textContent = "Reviewing recent buyer posts…";
  demandResult.hidden = true;
  demandResult.replaceChildren();
  try {
    const result = await api("/market/demand-forecast", { product, location });
    if (ticket !== demandRequest) return;
    const stats = document.createElement("div");
    stats.className = "demand-stats";
    const values = [
      ["Buyer posts · last 30 days", result.recent30Days ?? 0],
      ["Previous 30 days", result.previous30Days ?? 0],
      ["Directional next-30-day estimate", result.directionalNext30DayEstimate ?? 0],
    ];
    for (const [label, value] of values) {
      const item = document.createElement("div");
      const strong = document.createElement("strong");
      const small = document.createElement("span");
      strong.textContent = String(value);
      small.textContent = label;
      item.append(strong, small);
      stats.append(item);
    }
    const note = document.createElement("p");
    note.textContent = "Trend: " + (result.direction || "unknown") +
      " · Confidence: " + (result.confidence || "low") +
      " · Sample: " + (result.sampleCount ?? 0) + " buyer posts.";
    const disclaimer = document.createElement("p");
    disclaimer.className = "demand-disclaimer";
    disclaimer.textContent = result.disclaimer ||
      "This is a directional estimate from listing activity, not a guarantee or confirmed purchases.";
    demandResult.append(stats, note, disclaimer);
    demandResult.hidden = false;
    demandStatus.textContent = "Demand brief ready.";
  } catch (error) {
    demandStatus.textContent = error.message || "Demand data is temporarily unavailable.";
  } finally {
    if (ticket === demandRequest) {
      button.disabled = false;
      button.textContent = "Check demand";
    }
  }
});


/* ---------- helpers ---------- */
const toast = createToast("toast");
function isMine(g) {
  return !!(user && g.uid === user.uid);
}
function isMember(g) {
  return isMine(g) || !!joined[g.id];
}
function timeLeft(g) {
  const ms = Number(g.deadline || 0) - Date.now();
  if (ms <= 0) return "Ended";
  const d = Math.floor(ms / 86400000),
    h = Math.floor(ms / 3600000);
  return d >= 1 ? d + (d === 1 ? " day left" : " days left") : Math.max(1, h) + " hr left";
}
function countOf(g) {
  return Math.max(1, Number(g.memberCount || 1) + (delta[g.id] ? delta[g.id].d : 0));
}
function stateOf(g) {
  const count = countOf(g),
    min = Number(g.minMembers || 2),
    max = Number(g.maxMembers || 1000);
  if (g.status === "closed") return { key: "closed", label: "Closed" };
  if (Number(g.deadline || 0) <= Date.now()) return { key: "ended", label: "Ended" };
  if (count >= max) return { key: "full", label: "Full" };
  if (count >= min) return { key: "ready", label: "Ready to buy" };
  return { key: "open", label: "Open" };
}
const isOpen = (g) => ["open", "ready"].includes(stateOf(g).key);
function closeModal(id) {
  $(id).classList.remove("show");
}
function goProfile() {
  location.href = "home.html#profile";
}
function setFilter(f, btn) {
  filter = f;
  document.querySelectorAll(".chip").forEach((c) => c.classList.remove("active"));
  btn.classList.add("active");
  render();
}

/* ---------- live data (read only) ----------
   Newest page is live; older pages are real database range reads with
   endBefore(the oldest row on screen). Nothing is implied to be complete:
   the end-of-results line only appears when the database returns no older rows. */
/* orderByChild sorts ASCENDING on the database, so newest-first means limitToLast, and the next
   page is endBefore(oldest) + limitToLast - never limitToFirst, which returned the OLDEST groups
   and then walked towards newer ones that were already on screen. See the note in home.js. */
const groupsQuery = (size) =>
  query(ref(db, "groupBuys"), orderByChild("created"), limitToLast(size));
const olderGroupsQuery = (boundary, size) =>
  query(ref(db, "groupBuys"), orderByChild("created"), endBefore(boundary.value, boundary.key), limitToLast(size));

let cursor = null; // boundary for the next older page
let loadingOlder = false;
let stopNewest = null;
const LIST_TIMEOUT_MS = 12000;
let listTimer = null;

function applyGroups(snapshot) {
  const list = [];
  snapshot.forEach((child) => {
    const v = child.val();
    if (v && typeof v === "object") list.push({ ...v, id: child.key });
  });
  return list;
}

function mergeGroups(incoming) {
  groups = sortNewestFirst(dedupeById([...groups, ...incoming]));
  for (const g of groups) {
    if (delta[g.id] && !busy[g.id] && Number(g.memberCount || 1) !== delta[g.id].base)
      delete delta[g.id];
  }
}

/* `keep` = the list is already on screen (a resume), so it stays until the fresh answer arrives:
   no skeleton flash, and a re-ask that fails leaves the page readable. */
function startNewestListener(keep = false) {
  if (stopNewest) stopNewest();
  clearTimeout(listTimer);
  /* A read that never answers used to be indistinguishable from a slow one: this page had no
     deadline at all, so a silent database left "Loading group buys…" shimmering for ever. */
  listTimer = setTimeout(() => {
    if (loaded) return;
    loaded = true;
    if (groups.length) return; // something is on screen: do not replace it with an error
    loadError = "timeout";
    render();
  }, LIST_TIMEOUT_MS);
  if (!(keep === true && groups.length)) {
    groups = [];
    loaded = false;
  }
  cursor = null;
  stopNewest = onValue(
    groupsQuery(PAGE_SIZE),
    (snap) => {
      clearTimeout(listTimer);
      const newest = applyGroups(snap);
      const ids = new Set(newest.map((g) => g.id));
      const olderLoaded = groups.filter((g) => !ids.has(g.id)); // keep pages already fetched
      groups = [];
      mergeGroups([...newest, ...olderLoaded]);
      /* a short first page means there is nothing older to ask for */
      cursor = newest.length >= PAGE_SIZE ? pagingCursor(groups) : null;
      loaded = true;
      loadError = "";
      render();
      loadMembership();
    },
    (err) => {
      clearTimeout(listTimer);
      report("group buys: could not read groups", err);
      loaded = true;
      loadError = String((err && err.code) || "error")
        .toLowerCase()
        .includes("permission")
        ? "denied"
        : "error";
      render();
    },
  );
}

/* Fetches the next older page from the database. Returns how many new rows arrived. */
async function loadOlderGroups() {
  if (loadingOlder || !cursor) return 0;
  loadingOlder = true;
  try {
    const snap = await get(olderGroupsQuery(endBoundary(cursor), PAGE_SIZE));
    const older = applyGroups(snap);
    const before = groups.length;
    mergeGroups(older);
    const added = groups.length - before;
    /* short page = end of the list; a page of pure overlap must not loop for ever */
    cursor = older.length >= PAGE_SIZE && added > 0 ? pagingCursor(groups) : null;
    return added;
  } catch (err) {
    report("group buys: could not load older groups", err);
    toast("Couldn't load older groups. Check your connection and try again.", "error");
    return 0;
  } finally {
    loadingOlder = false;
  }
}

startNewestListener();

/* Retry only when nothing is on screen: a recovered connection should recover the page. */
function retryListIfHung() {
  if (loaded && groups.length) return;
  startNewestListener();
}
if (typeof window !== "undefined" && window.addEventListener) {
  window.addEventListener("online", retryListIfHung);
}
/* the socket, not the network: same recovery path, see the note in core.js */
onConnectionRestored(retryListIfHung);

/* The tab came back, or the browser came back online. This is NOT the "nothing loaded" case above:
   after a sleep the list on screen is stale even though the socket may claim to be up, so the list
   is re-asked whenever core.js says the data is out of date (unhealthy socket, or hidden > 1 min).
   The rows already on screen stay until the fresh snapshot arrives. */
onTabResumed((plan) => {
  /* never loaded (or loaded with an error and nothing to show): any return is a reason to try
     again, however short the absence was - waiting for a 60 s absence left a stuck page stuck */
  if (!loaded || (loadError && !groups.length)) startNewestListener();
  else if (plan && plan.refetch) startNewestListener(true);
  // the "which groups am I in?" index is a one-shot read and goes stale the same way
  loadMembership();
});

/* Membership resolution.
   - Preferred: one read of the /userGroups/{uid} index (the backend already writes it).
   - Fallback: per-group probe, but only for groups we do not know yet AND that are
     currently visible, so the cost stays proportional to the page.
   - `membershipReady` is set once every visible group has an answer, so the
     "Loading your groups…" skeleton can never hang. */
let membershipRequest = 0;
let membershipReady = false;
const probing = new Set();

function visibleGroups() {
  const q = $("search").value.trim();
  let list = groups.slice();
  if (filter === "open") list = list.filter(isOpen);
  if (filter === "mine") list = list.filter(isMine);
  if (q)
    list = list.filter((g) => matchesSearch(q, [g.product, g.location, g.category, g.organizer]));
  return list;
}

function unresolvedIds() {
  const needs = missingMemberships(visibleGroups(), new Set(Object.keys(joined)));
  return needs.filter((id) => !probing.has(id));
}

async function loadMembership() {
  if (!user) {
    membershipReady = true;
    return;
  }
  const me = user.uid;
  const ticket = ++membershipRequest;

  /* 1. everything at once, if the index is readable */
  try {
    const snap = await get(ref(db, "userGroups/" + me));
    if (ticket !== membershipRequest) return;
    const set = membershipsFrom(snap.val());
    /* An EMPTY index is not proof of "member of nothing": a user who joined before the index was
       maintained has no rows yet. Only an index with entries is trusted; anything else falls
       through to the per-group probe, which is always correct. */
    if (set && set.size > 0) {
      for (const g of groups) if (!isMine(g) && !(g.id in joined)) joined[g.id] = set.has(g.id);
      membershipReady = true;
      render();
      return;
    }
  } catch {
    /* index missing or not readable: fall back below */
  }

  /* 2. fallback: resolve every loaded group in bounded batches. */
  while (ticket === membershipRequest && user && user.uid === me) {
    const ids = unresolvedIds().slice(0, PAGE_SIZE);
    if (!ids.length) break;
    ids.forEach((id) => probing.add(id));
    await Promise.all(ids.map(async (id) => {
      try {
        const s = await get(ref(db, "groupMembers/" + id + "/" + me));
        joined[id] = s.val() != null;
      } catch {
        joined[id] = false;
      } finally {
        probing.delete(id);
      }
    }));
  }
  if (ticket !== membershipRequest || !user || user.uid !== me) return;
  membershipReady = groups.every((g) => isMine(g) || g.id in joined);
  render();
}

/* Called after every successful join/leave so the filters and buttons agree. */
function setJoined(id, value) {
  joined[id] = value;
  membershipReady = true;
}

watchAuth((current) => {
  user = current;
  authReady = true;
  if (!current && window.GNSession && GNSession.status.auth === "failed") {
    /* "Loading your groups…" would never end: say what actually happened */
    authReady = true;
    membershipReady = true;
    $("avatar").setAttribute("aria-label", "Couldn't check your login");
    render();
    GNSession.showError(
      "We couldn't check your login",
      "The login service did not answer, so we can't tell which group buys are yours. The list itself still works.",
    );
  }
  joined = {};
  membershipReady = !current; // guests have nothing to resolve
  probing.clear();
  if (!current && chatId) closeChat();
  $("avatar").setAttribute("aria-label", "Your profile");
  $("avatar").textContent = current
    ? initials(current.displayName || (current.email || "U").split("@")[0])
    : "?";
  render();
  loadMembership();
});

/* ---------- list ---------- */
function render() {
  const feed = $("feed");
  if (!loaded) {
    feed.innerHTML = skeletonFeed("Loading group buys…");
    return;
  }
  if (loadError) {
    feed.innerHTML =
      '<div class="empty"><h3>Couldn\'t load group buys</h3><p>' +
      (loadError === "denied"
        ? "The database is not allowing reads yet. Check the Firebase database rules."
        : loadError === "timeout"
          ? connectionState() === "down"
            ? "The connection to the database dropped. Reconnect to load the group buys again."
            : "The database did not answer in time. Check your internet connection and try again."
          : "Check your internet connection and refresh the page.") +
      '</p><button type="button" class="btn btn-main" data-action="' +
      ("retryList") +
      '">' +
      "Try again" +
      "</button></div>";
    return;
  }
  const needsUser = filter === "joined" || filter === "mine"; // these views depend on who you are
  if (needsUser && (!authReady || (user && !membershipReady))) {
    feed.innerHTML = skeletonFeed("Loading your groups…");
    return;
  }
  const q = $("search").value.trim().toLowerCase();
  let list = groups.slice();
  if (filter === "open") list = list.filter(isOpen);
  if (filter === "joined") list = list.filter((g) => isMember(g));
  if (filter === "mine") list = list.filter(isMine);
  if (q)
    list = list.filter((g) => matchesSearch(q, [g.product, g.location, g.category, g.organizer]));
  if (!list.length) {
    const none = !groups.length && !q && filter === "all";
    feed.innerHTML =
      '<div class="empty"><h3>' +
      (none ? "No group buys yet" : "Nothing found") +
      "</h3><p>" +
      (none
        ? "Start a group buy, set a target price and bring together people nearby who want the same product."
        : "Try another search or filter, or switch back to All to explore every group.") +
      "</p>" +
      (none ? '<button type="button" class="btn btn-main" data-action="openCreate">Start a group</button>' : "") +
      "</div>";
    return;
  }
  feed.innerHTML = list.map(card).join("") + loadMoreControl(list.length);
}

function card(g) {
  const st = stateOf(g);
  const prog = groupProgress(countOf(g), g.minMembers || 2, g.maxMembers || 1000);
  const { count, min, max, percent: pct } = prog;
  const pn = esc(g.product || "group"),
    id = esc(g.id),
    mine = isMine(g),
    member = isMember(g),
    open = isOpen(g);
  const pend = busy[g.id] ? " pending" : "";
  const known = authReady && (!user || mine || g.id in joined); // membership still loading -> placeholder buttons, not "Join"
  const chatBtn = `<button class="btn btn-main" data-action="openChat" data-arg="${id}" aria-label="Open chat: ${pn}">Open chat</button>`;
  let buttons = "";
  if (!known) {
    buttons = '<span class="skel skel-btn"></span><span class="skel skel-btn"></span>';
  } else if (mine) {
    buttons =
      chatBtn +
      (open
        ? `<button class="btn btn-danger" data-action="closeGroup" data-arg="${id}" aria-label="Close group: ${pn}">Close group</button>`
        : "");
  } else if (member) {
    buttons =
      chatBtn +
      `<button class="btn btn-done${pend}" data-action="leave" data-arg="${id}" aria-label="Leave group: ${pn}">✓ Joined · Leave</button>`;
  } else {
    buttons =
      `<button class="btn btn-soft" data-action="messageOrganizer" data-arg="${id}" aria-label="Message organizer: ${pn}">Message organizer</button>` +
      (open
        ? `<button class="btn btn-main${pend}" data-action="join" data-arg="${id}" aria-label="Join group: ${pn}">Join group</button>`
        : "");
  }
  return `<article class="card">
   <div class="card-top"><span class="who">by ${esc(g.organizer || "GoNetwork user")}</span><span class="tag ${st.key === "ready" ? "ready" : ["closed", "ended", "full"].includes(st.key) ? "off" : ""}">${esc(st.label)}</span></div>
   <div class="meta">${esc(g.category || "General")} • ${esc(g.location || "")}</div>
   <h2 class="name">${esc(g.product || "Product")}</h2>
   <div class="grid">
    <div class="box"><small>Target price</small><strong>${esc(g.targetPrice || "-")}</strong></div>
    <div class="box"><small>Time</small><strong>${esc(timeLeft(g))}</strong></div>
   </div>
   <div class="progress">
    <div class="bar" role="progressbar" aria-label="Members joined" aria-valuemin="0" aria-valuemax="${min}" aria-valuenow="${Math.min(
      count,
      min,
    )}" aria-valuetext="${esc(prog.spoken)}"><i style="width:${pct}%"></i></div>
    <p class="progress-line"><span>${count} joined · needs ${min} · up to ${max}</span>
      <span class="progress-state ${prog.isReady ? "ready" : ""}">${esc(prog.label)}</span></p>
   </div>
   <div class="details">${esc(g.details || "")}</div>
   ${buttons ? `<div class="actions">${buttons}</div>` : ""}
  </article>`;
}

function needLogin(note) {
  openAuth(note);
}

function loadMoreControl(shownCount) {
  if (loadingOlder)
    return `<div class="load-more-wrap">
      <button class="load-more" disabled aria-busy="true">Loading older groups…</button>
    </div>`;
  if (cursor)
    return `<div class="load-more-wrap">
      <button class="load-more" data-action="loadMore" aria-label="Load older groups, ${PAGE_SIZE} at a time from the database">Load older groups</button>
      <span class="sr-only">${shownCount} groups shown so far</span>
    </div>`;
  return shownCount
    ? `<p class="feed-note">You've reached the oldest group (${shownCount} shown).</p>`
    : "";
}
async function loadMore() {
  /* same trap as the feed: loadOlderGroups() refuses the call if `loadingOlder` is already set,
     so the caller must not set it first. */
  if (!cursor || loadingOlder) return;
  const pending = loadOlderGroups(); // sets loadingOlder before its first await
  render(); // "Loading older groups…"
  await pending;
  loadingOlder = false;
  render();
  loadMembership(); // newly revealed groups have no membership answer yet
  const next = document.querySelector('[data-action="loadMore"]');
  if (next) next.focus({ preventScroll: true });
}
function keepDelta(id) {
  setTimeout(() => {
    if (!busy[id] && delta[id]) {
      delete delta[id];
      render();
    }
  }, 8000);
} // safety: drop the temporary count later
async function join(id) {
  if (!user) return needLogin("Log in to join this group buy.");
  const g = groups.find((x) => x.id === id);
  if (!g || busy[id]) return;
  busy[id] = true;
  setJoined(id, true);
  delta[id] = { base: Number(g.memberCount || 1), d: 1 }; // show it instantly
  render();
  try {
    const r = await api("/group-buys/join", { id });
    toast(r.ready ? "Joined! The group has enough people." : "You joined the group.");
    keepDelta(id);
  } catch (e) {
    setJoined(id, false);
    delete delta[id];
    toast(e.message, "error"); // undo
  }
  delete busy[id];
  render();
}
async function leave(id) {
  if (!user) return;
  const g = groups.find((x) => x.id === id);
  if (!g || busy[id]) return;
  const yes = await confirmDialog({
    title: "Leave this group buy?",
    body: "You will lose access to its group chat and your seat will be released.",
    confirmLabel: "Leave",
  });
  if (!yes) return;
  if (chatId === id) closeChat();
  busy[id] = true;
  setJoined(id, false);
  delta[id] = { base: Number(g.memberCount || 1), d: -1 };
  render();
  try {
    await api("/group-buys/leave", { id });
    toast("You left the group.");
    keepDelta(id);
  } catch (e) {
    setJoined(id, true);
    delete delta[id];
    toast(e.message, "error");
  }
  delete busy[id];
  render();
}
async function closeGroup(id) {
  const yes = await confirmDialog({
    title: "Close this group buy?",
    body: "Nobody else will be able to join once it is closed.",
    confirmLabel: "Close group",
  });
  if (!yes) return;
  try {
    await api("/group-buys/close", { id });
    toast("Group closed.");
  } catch (e) {
    toast(e.message, "error");
  }
}
function messageOrganizer(id) {
  if (!user) return needLogin("Log in to message the organizer.");
  const g = groups.find((x) => x.id === id);
  if (!g || !g.uid) return;
  location.href = "messages.html?to=" + encodeURIComponent(g.uid);
}

/* ---------- start a group ---------- */
function openCreate() {
  if (!user) return needLogin("Log in to start a group buy.");
  $("gErr").textContent = "";
  $("gHint").classList.remove("show");
  $("createModal").classList.add("show");
}
function priceValue() {
  return Number(String($("gPrice").value).replace(/[,\s₹]/g, ""));
}
function formValues() {
  return {
    category: $("gCategory").value,
    product: $("gProduct").value.trim(),
    location: $("gLocation").value.trim(),
    price: priceValue(),
    details: $("gDetails").value.trim(),
    minMembers: Number($("gMin").value),
    maxMembers: Number($("gMax").value),
    deadlineDays: Number($("gDays").value),
  };
}
$("gCheck").addEventListener("click", async () => {
  const v = formValues(),
    hint = $("gHint"),
    btn = $("gCheck");
  $("gErr").textContent = "";
  if (v.product.length < 2) {
    $("gErr").textContent = "Type the product name first.";
    return;
  }
  btn.disabled = true;
  hint.textContent = "Finding and ranking relevant open groups…";
  hint.classList.add("show");
  try {
    const body = { product: v.product, location: v.location };
    if (v.price > 0) body.price = v.price;
    const result = await api("/group-buys/optimise", body);
    const rows = (result.opportunities || []).slice(0, 3);
    const lines = rows.map((row) => {
      const s = row.signals || {};
      return `${row.product} · ${row.location} · match ${Math.round(row.score)}% · ${row.membersNeeded} more needed (product ${Math.round((s.productSimilarity || 0) * 100)}%, location ${Math.round((s.locationFit || 0) * 100)}%, price ${Math.round((s.priceFit || 0) * 100)}%, readiness ${Math.round((s.readiness || 0) * 100)}%)`;
    });
    hint.textContent = rows.length
      ? `Top matching groups:\n${lines.join("\n")}\nSuggested minimum group size: ${result.suggestedMinimumMembers}. Rankings are suggestions; existing group terms are unchanged.`
      : `No suitable open group found. Suggested minimum group size: ${result.suggestedMinimumMembers}. You could start a new group.`;
    hint.style.whiteSpace = "pre-line";
  } catch (e) {
    $("gErr").textContent = e.message || "Couldn't rank group matches.";
  } finally {
    btn.disabled = false;
  }
});
$("createForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const v = formValues(),
    btn = $("gGo");
  $("gErr").textContent = "";
  if (!(v.price > 0)) {
    $("gErr").textContent = "Enter a valid price.";
    return;
  }
  if (v.minMembers > v.maxMembers) {
    $("gErr").textContent = "Minimum people can't be more than maximum.";
    return;
  }
  btn.disabled = true;
  btn.innerHTML = '<span class="spin"></span>Starting…';
  try {
    const g = await api("/group-buys/create", v);
    joined[g.id] = true;
    closeModal("createModal");
    $("createForm").reset();
    $("gMin").value = 5;
    $("gMax").value = 20;
    $("gDays").value = 14;
    toast("Your group buy is live.");
  } catch (e) {
    $("gErr").textContent = e.message;
  }
  btn.disabled = false;
  btn.textContent = "Start group";
});

/* ---------- group chat + members (read live from Firebase, send through the backend) ---------- */
let chatReady = false,
  chatId = null,
  stopMsgs = null,
  stopMembers = null,
  chatMsgs = [],
  pending = [],
  members = {},
  showMembers = false;
function timeShort(ms) {
  const d = new Date(Number(ms || Date.now()));
  return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
function joinedAgo(ms) {
  const s = Math.floor((Date.now() - Number(ms || 0)) / 1000);
  if (!ms || s < 0) return "";
  if (s < 3600) return "Joined " + Math.max(1, Math.floor(s / 60)) + " min ago";
  if (s < 86400) return "Joined " + Math.floor(s / 3600) + " hr ago";
  const d = Math.floor(s / 86400);
  return "Joined " + d + (d === 1 ? " day ago" : " days ago");
}
function openChat(id) {
  if (!user) return needLogin("Log in to open the group chat.");
  const g = groups.find((x) => x.id === id);
  if (!g) return;
  closeChat();
  chatId = id;
  chatMsgs = [];
  pending = [];
  members = {};
  showMembers = false;
  renderChat.lastId = null;
  chatReady = false;
  $("chatTitle").textContent = g.product || "Group chat";
  $("chatSub").textContent = "Loading…";
  $("chat").classList.add("show");
  document.body.style.overflow = "hidden";
  setMembersView(false);
  renderChat();
  stopMsgs = onValue(
    query(ref(db, "groupChats/" + id + "/messages"), orderByChild("created"), limitToLast(100)),
    (snap) => {
      if (chatId !== id) return;
      const list = [];
      snap.forEach((child) => {
        const v = child.val();
        if (v && typeof v === "object") list.push({ ...v, id: child.key });
      });
      chatMsgs = list.sort((a, b) => (a.created || 0) - (b.created || 0));
      chatReady = true;
      renderChat();
    },
    (err) => {
      if (chatId !== id) return;
      console.error(err);
      toast("You can't open this chat. Join the group first.");
      closeChat();
    },
  );
  stopMembers = onValue(
    ref(db, "groupMembers/" + id),
    (snap) => {
      if (chatId !== id) return;
      members = snap.val() || {};
      const n = Object.keys(members).length;
      $("chatSub").textContent = n + (n === 1 ? " member" : " members");
      if (showMembers) renderMembers();
    },
    (err) => console.error(err),
  );
  setTimeout(() => {
    if (chatId === id) $("chatInput").focus();
  }, 50);
}
function closeChat() {
  if (stopMsgs) {
    stopMsgs();
    stopMsgs = null;
  }
  if (stopMembers) {
    stopMembers();
    stopMembers = null;
  }
  chatId = null;
  pending = [];
  $("chat").classList.remove("show");
  document.body.style.overflow = "";
}
function renderChat() {
  const body = $("chatBody");
  const near = body.scrollHeight - body.scrollTop - body.clientHeight < 120;
  const shown = pending.filter((p) => !(p.serverId && chatMsgs.some((m) => m.id === p.serverId)));
  if (!chatReady && !shown.length) {
    body.innerHTML = skeletonBubbles();
    return;
  }
  if (!chatMsgs.length && !shown.length) {
    body.innerHTML =
      '<div class="chat-empty">No messages yet.<br>Say hello and plan the purchase together.</div>';
    return;
  }
  const lastM = chatMsgs[chatMsgs.length - 1]; // announce new incoming messages only
  if (lastM && lastM.id !== renderChat.lastId) {
    if (renderChat.lastId && !(user && lastM.from === user.uid))
      $("liveMsg").textContent = (lastM.name || "Member") + ": " + lastM.text;
    renderChat.lastId = lastM.id;
  }
  const mine = (m) => user && m.from === user.uid;
  body.innerHTML =
    chatMsgs
      .map(
        (m) =>
          `<div class="bubble ${mine(m) ? "me" : "them"}">${mine(m) ? '<span class="sr-only">You: </span>' : `<span class="who">${esc(m.name || "Member")}</span>`}${esc(m.text)}<time>${esc(timeShort(m.created))}</time></div>`,
      )
      .join("") +
    shown
      .map((p) => `<div class="bubble me sending">${esc(p.text)}<time>Sending…</time></div>`)
      .join("");
  if (near || shown.length) body.scrollTop = body.scrollHeight;
}
function memberRows() {
  const g = groups.find((x) => x.id === chatId) || {};
  return Object.entries(members)
    .map(([uid, v]) => {
      const name = (v && typeof v === "object" && v.name) || "Member";
      const joinedAt = v && typeof v === "object" ? v.joined : v;
      return { uid, name, joinedAt, organizer: uid === g.uid, you: !!(user && uid === user.uid) };
    })
    .sort(
      (a, b) =>
        b.organizer - a.organizer || b.you - a.you || String(a.name).localeCompare(String(b.name)),
    );
}
function renderMembers() {
  const g = groups.find((x) => x.id === chatId) || {};
  const rows = memberRows();
  const leaveBlock =
    g.uid === (user && user.uid)
      ? '<p class="note-line">You started this group. To end it, tap Close group on the group card.</p>'
      : `<div class="leave-wrap"><button class="btn btn-danger" data-action="leave" data-arg="${esc(chatId)}">Leave this group</button></div>`;
  $("membersView").innerHTML =
    rows
      .map(
        (r) =>
          `<div class="member"><div class="av">${esc(initials(r.name))}</div><div class="nm">${esc(r.name)}<small>${esc(joinedAgo(r.joinedAt))}</small></div>${r.organizer ? '<span class="tag ready">Organizer</span>' : r.you ? '<span class="tag">You</span>' : ""}</div>`,
      )
      .join("") + leaveBlock;
}
function setMembersView(on) {
  showMembers = on;
  $("membersView").style.display = on ? "block" : "none";
  $("chatBody").style.display = on ? "none" : "flex";
  $("chatForm").style.display = on ? "none" : "flex";
  $("chatTab").textContent = on ? "Chat" : "Members";
  if (on) renderMembers();
}
function toggleMembers() {
  setMembersView(!showMembers);
}
$("chatForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = $("chatInput"),
    text = input.value.trim(),
    id = chatId;
  if (!text || !id) return;
  input.value = ""; // clear and show the message at once
  const tmp = { text, serverId: null };
  pending.push(tmp);
  renderChat();
  try {
    const r = await api("/group-buys/chat/send", { id, text });
    tmp.serverId = r.id;
    if (chatId === id) renderChat();
    setTimeout(() => {
      pending = pending.filter((p) => p !== tmp);
      if (chatId === id) renderChat();
    }, 10000);
  } catch (e) {
    pending = pending.filter((p) => p !== tmp); // undo the instant message
    if (chatId === id) {
      renderChat();
      if (!input.value) input.value = text;
    }
    toast(e.message || "Couldn't send. Please try again.", "error");
  }
});

/* ---------- login / sign up ---------- */
const authForm = $("authForm"),
  authErr = $("authErr"),
  authGo = $("authGo");
let authMode = "login";
function setAuthMode(mode) {
  authMode = mode;
  const signup = mode === "signup";
  authForm.classList.toggle("is-signup", signup);
  $("authName").required = signup;
  $("authPass").autocomplete = signup ? "new-password" : "current-password";
  $("authTitle").textContent = signup ? "Create account" : "Log in";
  authGo.textContent = signup ? "Create account" : "Log in";
  authErr.textContent = "";
  $("authSwitch").innerHTML = signup
    ? 'Already have an account? <button type="button" data-m="login">Log in</button>'
    : 'New here? <button type="button" data-m="signup">Create an account</button>';
}
$("authSwitch").addEventListener("click", (e) => {
  const m = e.target.dataset && e.target.dataset.m;
  if (m) setAuthMode(m);
});
function openAuth(note) {
  setAuthMode("login");
  $("authNote").textContent = note || "";
  $("authModal").classList.add("show");
}
authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  authErr.textContent = "";
  const signup = authMode === "signup",
    label = authGo.textContent;
  authGo.disabled = true;
  authGo.textContent = "Please wait…";
  try {
    const email = $("authEmail").value.trim(),
      password = $("authPass").value;
    const name = signup ? $("authName").value.trim() : "";
    await authenticate(authMode, { name, email, password });
    toast(signup ? "Account created. Add your details in Profile." : "Welcome back");
    authForm.reset();
    closeModal("authModal");
  } catch (e) {
    authErr.textContent = authError(e);
    authGo.textContent = label;
  }
  authGo.disabled = false;
});

document.querySelectorAll(".overlay").forEach((o) =>
  o.addEventListener("click", (e) => {
    if (e.target === o) o.classList.remove("show");
  }),
);
addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (chatId) closeChat();
    document.querySelectorAll(".overlay.show").forEach((o) => o.classList.remove("show"));
  }
});

bindActions({
  loadMore,
  retryList: () => startNewestListener(),
  setFilter,
  openCreate,
  closeModal,
  join,
  leave,
  closeGroup,
  messageOrganizer,
  goProfile,
  openChat,
  closeChat,
  toggleMembers,
});
let searchTimer;
$("search").addEventListener("input", () => {
  pageIndex = 0;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(render, 150);
});
setAuthMode("login");
render();
