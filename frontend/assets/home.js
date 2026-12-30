import {
  signOut,
  updateProfile,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  ref,
  onValue,
  query,
  orderByChild,
  limitToLast,
  endBefore,
  get,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import {
  auth,
  db,
  api,
  apiRead,
  authenticate,
  authError,
  report,
  watchAuth,
  connectionState,
  onConnectionRestored,
  onTabResumed,
} from "./core.js";
import {
  isVerifiedDealer,
  esc as escapeHTML,
  initials,
  timeAgo,
  bindActions,
  skeletonFeed,
  categoryGroup,
  confirmDialog,
  matchesSearch,
  highlight,
  createToast,
  withTimeout,
  dedupeById,
  mergePosts,
  boundaryFor,
  endBoundary,
  verifiedBadge,
  roleLabel,
  applicationStatusText,
} from "./utils.js";

/* ---------- STATE ---------- */
let posts = []; // latest posts from Firebase
let recommendedItems = []; // bounded content-based recommendations
let postsLoaded = false;
let postsLoading = false; // true while the live listener has not answered yet
let postsFromCache = false; // true only when the slow-network fallback is on screen
let postsTimedOut = false; // the listener took too long: show an error, not a skeleton
let postsHung = false; // ...and nothing at all came back (a permissions problem looks like this)
const FEED_TIMEOUT_MS = 12000;
/* false = "still checking". We never show "guest" or "not logged in" until Firebase has answered. */
let pendingAction = null; // what the user clicked before being asked to log in; runs after login
let authFailed = false, // the login state could not be read (network / blocked SDK)
  authReady = false,
  profileReady = false,
  profileFailed = false,
  chatsReady = false;
let postsError = "";
let user = null; // Firebase user, or null for guests
let profile = {}; // /users/{uid}
let myChats = {}; // my inbox (userChats/{uid}): Chats count + unread badge
let showingMyPosts = false;
let activeCategory = "All";
/* id -> signature of the card as it was last drawn, so a live update can patch only what changed */
let rendered = new Map();

/* ---------- remembered feed: a fallback, never the first paint ----------
   The feed is live data. On load we ask the database and draw whatever it returns. The remembered
   copy (per browser, and only while someone is logged in) is used ONLY after FEED_SLOW_MS has
   passed with nothing back from the database - a slow or dropping connection - so a fast visitor
   never sees yesterday's posts, and a guest never uses it at all. */
const FEED_CACHE = "gn:feed:v1";
const FEED_SLOW_MS = 5000; // "very low internet": five seconds of silence before falling back

function cachedFeed() {
  /* the fallback belongs to a logged-in user only */
  if (!auth.currentUser) return null;
  try {
    const raw = localStorage.getItem(FEED_CACHE);
    const parsed = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) && parsed.length ? parsed : null;
  } catch {
    return null;
  }
}

function rememberFeed(list) {
  /* guests read live data only; nothing of theirs is written */
  if (!auth.currentUser) return;
  try {
    /* the newest page only: enough for a fallback, small enough to stay cheap */
    localStorage.setItem(FEED_CACHE, JSON.stringify(list.slice(0, 20)));
  } catch {
    /* storage full or blocked: the feed still works, it just will not fall back */
  }
}
/* The caller's own dealer row: drives the profile badge, the status tracker and the
   "Dealer" option when posting. Read once per login; guests never fetch it. */
let dealerStatus = { status: "none", verified: false, applied: false };
/* How many records one page asks the database for.
   ?perPage=N overrides it for QA and the e2e tests. */
const PAGE_SIZE = Math.max(1, Number(new URLSearchParams(location.search).get("perPage")) || 10);
/* true while an older page is on its way from the database */
let loadingOlder = false;
/* the boundary we ask "older than this" from; set from the oldest loaded post */
let cursor = null;
/* the listener for the newest page (live) and for older pages (one-shot reads) */
let stopNewest = null;
const optimistic = {}; // postId -> true/false: what the user just chose (shown instantly, before the backend answers)
const busy = {}; // postId -> true while its request is running

/* ---------- HELPERS ---------- */
const toast = createToast("toast");
function myName() {
  if (!user) return "Guest";
  return profile.name || user.displayName || (user.email ? user.email.split("@")[0] : "User");
}
function serverCount(post) {
  if (Number.isFinite(Number(post.interestCount))) return Math.max(0, Number(post.interestCount));
  return post.interests && typeof post.interests === "object" ? Object.keys(post.interests).length : 0;
}
function findPost(id) { return posts.find((item) => item.id === id) || recommendedItems.map((item) => item.post).find((item) => item.id === id); }

function serverInterested(post) {
  if (typeof post.interestedByMe === "boolean") return post.interestedByMe;
  return !!(user && post.interests && post.interests[user.uid]);
}
function isInterested(post) {
  return post.id in optimistic ? optimistic[post.id] : serverInterested(post);
}
function interestCount(post) {
  const base = serverCount(post);
  if (!(post.id in optimistic)) return base;
  const was = serverInterested(post),
    now = optimistic[post.id];
  return Math.max(0, base + (now && !was ? 1 : !now && was ? -1 : 0));
}
function isOwn(post) {
  return !!(user && post.uid && post.uid === user.uid);
}
function getField(post, names, fallback = "") {
  for (const name of names) {
    if (post[name] !== undefined && post[name] !== null && post[name] !== "") {
      return post[name];
    }
  }
  return fallback;
}

function setCategory(category, button) {
  activeCategory = category;
  resetPaging();
  document.querySelectorAll(".category-btn").forEach((btn) => btn.classList.remove("active"));
  button.classList.add("active");
  renderFeed();
}


/* ---------- content-based recommendations ---------- */
document.getElementById("refreshRecommendations")?.addEventListener("click", loadRecommendations);
async function loadRecommendations() {
  if (!user) { recommendedItems = []; renderRecommendations(); return; }
  const note = document.getElementById("recommendationsNote");
  if (note) note.textContent = "Finding listings that match your saved interests…";
  try {
    const result = await apiRead("/market/recommendations", {});
    recommendedItems = Array.isArray(result.items) ? result.items.filter((item) => item?.post?.id) : [];
    if (note) note.textContent = recommendedItems.length
      ? "Ranked from your saved interests and recent listings. " + (result.note || "")
      : (result.note || "Show interest in listings to build your recommendations.");
  } catch (_) {
    recommendedItems = [];
    if (note) note.textContent = "Recommendations are temporarily unavailable.";
  }
  renderRecommendations();
}
function renderRecommendations() {
  const panel = document.getElementById("recommendationsPanel"), feed = document.getElementById("recommendationsFeed");
  if (!panel || !feed) return;
  panel.hidden = !user || recommendedItems.length === 0;
  if (panel.hidden) { feed.replaceChildren(); return; }
  const labels = {similar_product:"Similar product",category_match:"Matching category",location_match:"Matching location",recent_listing:"Recently listed"};
  feed.innerHTML = recommendedItems.slice(0, 3).map((item) => {
    const post = item.post;
    const reasons = (Array.isArray(item.reasons) ? item.reasons : []).map((code) => labels[code] || "Relevant match").join(" · ");
    return `<div class="recommendation-item"><p class="recommendation-reason">${escapeHTML(reasons)}</p>${cardHTML(post, "", isOwn(post), isInterested(post))}</div>`;
  }).join("");
}
/* ---------- FIREBASE: POSTS ----------
   Newest page: one live listener on the newest PAGE_SIZE posts, so new posts appear
   without a refresh.
   Older pages: one-shot reads with endBefore(the oldest row on screen), which is a real
   database range query — not a slice of an already downloaded list.

   DIRECTION MATTERS. orderByChild("created") sorts ASCENDING on the database, so:
     newest page  = limitToLast(N)                              (the N most recent)
     next page    = endBefore(oldest) + limitToLast(N)           (the N just older than that)
   The earlier code used limitToFirst for both, which returned the N OLDEST posts and then
   walked towards newer rows that were already on screen: "load more" added nothing, for ever.

   endBefore(value, key) takes the ordering VALUE and the row KEY as two separate arguments, and
   the SDK does the joining itself: over REST it sends endBefore="value,key", over the websocket it
   sends two fields. So the second argument is the RAW row id. A pre-joined `${created}_${id}`
   string is compared as a literal key that matches nothing, and paging stops dead. */
const postsQuery = (size) => query(ref(db, "posts"), orderByChild("created"), limitToLast(size));
const olderQuery = (boundary, size) =>
  query(ref(db, "posts"), orderByChild("created"), endBefore(boundary.value, boundary.key), limitToLast(size));

function applyPosts(snapshot) {
  const list = [];
  snapshot.forEach((child) => {
    const value = child.val();
    if (value && typeof value === "object") list.push({ ...value, id: child.key });
  });
  return list;
}

function reconcileOptimistic(list) {
  for (const p of list) {
    if (p.id in optimistic && !busy[p.id] && serverInterested(p) === optimistic[p.id])
      delete optimistic[p.id];
  }
}

/* The feed listener is started once, at module load, and was never started again. If that first
   attempt failed - the connection came up before the socket did, the tab was asleep, a read was
   denied and then allowed - the page stayed dead for the life of the tab, even after the network
   came back. This retries only when nothing is showing, never on a healthy page. */
let hungRetry = null;
const PROFILE_TIMEOUT_MS = 12000;
let profileTimer = null;
function retryFeedIfHung(delay) {
  clearTimeout(hungRetry);
  if (postsLoaded && posts.length) return; // something is on screen: nothing to retry
  hungRetry = setTimeout(() => {
    if (postsLoaded && posts.length) return;
    /* the SDK reuses the existing subscription, so this is a re-ask, not a second one */
    startNewestListener();
  }, delay);
}

/* `keep` = the person is already looking at posts (a resume, not a first paint). The old rows stay
   on screen until the fresh snapshot replaces them: no skeleton, no flash, and a failed re-ask
   leaves a readable page instead of an empty one. Only an explicit Reload/Reconnect clears it. */
function startNewestListener(keep = false) {
  if (stopNewest) stopNewest();
  clearTimeout(hungRetry);
  cursor = null;
  const keeping = keep === true && posts.length > 0;
  if (!keeping) {
    /* first paint: the skeleton shows while the live data is on its way */
    posts = [];
    postsLoaded = false;
    postsLoading = true;
  }
  postsFromCache = false;
  postsTimedOut = false;
  postsHung = false;
  let answered = false;
  /* the database can be silent (blocked, offline, rules denied without an error callback): after
     FEED_TIMEOUT_MS the page stops pretending it is still loading */
  const deadline = setTimeout(() => {
    if (answered) return;
    postsTimedOut = true;
    postsHung = true;
    postsLoading = false;
    postsLoaded = true;
    /* a resume that never answered: keep the rows that are already on screen and stop pretending
       they are being refreshed */
    if (posts.length) postsTimedOut = false;
    renderFeed();
  }, FEED_TIMEOUT_MS);
  /* the slow-network fallback: only after FEED_SLOW_MS of silence, and only for a logged-in user */
  const slowTimer = setTimeout(() => {
    if (answered || posts.length) return;
    const cached = cachedFeed();
    if (!cached) return;
    posts = dedupeById(cached);
    postsFromCache = true;
    postsLoaded = true;
    postsLoading = true; // still waiting for the real data; the notice says so
    renderFeed();
  }, FEED_SLOW_MS);
  stopNewest = onValue(
    postsQuery(PAGE_SIZE),
    (snapshot) => {
      answered = true;
      clearTimeout(deadline);
      clearTimeout(slowTimer);
      const newest = applyPosts(snapshot);
      reconcileOptimistic(newest);
      /* keep anything we paged in that is older than this window, so a live
         update does not throw away pages the user already loaded */
      const newestIds = new Set(newest.map((p) => p.id));
      const older = posts.filter((p) => !newestIds.has(p.id));
      /* The live window wins over a stale copy of the same row; sortNewestFirst + dedupeById mean
         a live update can neither duplicate a row nor drop one. */
      posts = mergePosts(newest, older);
      /* The boundary is the OLDEST row of the whole merged list, not of the live window. When older
         pages are on screen and a new post arrives, the live window slides forward; taking its
         oldest row would move the cursor backwards, re-read pages that are already displayed and
         then stop while older rows remain. Only a short first read means "nothing older exists". */
      cursor = boundaryFor(posts, newest.length < PAGE_SIZE && older.length === 0);
      postsLoaded = true;
      postsLoading = false;
      postsTimedOut = false;
      postsHung = false;
      postsError = "";
      rememberFeed(posts);
      renderFeed();
      renderProfile();
    },
    (error) => {
      answered = true;
      clearTimeout(deadline);
      clearTimeout(slowTimer);
      report("home: could not read posts", error);
      postsLoaded = true;
      postsLoading = false;
      /* a cached list is still usable, so a failed live read is not an error screen */
      postsError = posts.length ? "" : String((error && error.code) || "error");
      renderFeed();
    },
  );
}

/* Asks the database for the next older page. Returns how many new rows arrived. */
async function loadOlderPage() {
  if (loadingOlder || !cursor) return 0;
  loadingOlder = true;
  try {
    /* A read with no deadline was the other half of "Load more" getting stuck: the socket dies,
       get() never settles, the flag stays set and every later tap is refused. The `finally` below
       resets it either way, so the button comes back. */
    const snap = await withTimeout(
      get(olderQuery(endBoundary(cursor), PAGE_SIZE)),
      10000,
      "The database did not answer. Check your connection and try again.",
    );
    const older = applyPosts(snap);
    const before = posts.length;
    reconcileOptimistic(older);
    posts = mergePosts(posts, older);
    /* A short page is the end of the list: stop offering "load more" instead of letting it sit
       there adding zero rows for ever. Anything that arrived but was already on screen must not
       count as progress, or a page of pure overlap would loop. */
    const added = posts.length - before;
    cursor = boundaryFor(posts, older.length < PAGE_SIZE || added === 0);
    return added;
  } catch (error) {
    report("home: could not load older posts", error);
    toast(error && error.message ? error.message : "Couldn't load older posts. Try again.", "error");
    return 0;
  } finally {
    loadingOlder = false;
  }
}

startNewestListener();

/* The browser tells us when it gets its connection back; a page that died quietly should wake up. */
if (typeof window !== "undefined" && window.addEventListener) {
  window.addEventListener("online", () => retryFeedIfHung(0));
}
/* The socket coming back is not the same event as the browser coming back online: a phone that
   never left Wi-Fi can still lose the database connection. The SDK replays the listen itself, so
   this only covers the case where the page had already given up and stopped listening. */
onConnectionRestored(() => retryFeedIfHung(0));

/* The tab came back. `.info/connected` can still say "true" after a phone sleeps, so core.js has
   already probed the socket for real and tells us here what it found.
   * unhealthy socket, or hidden longer than a minute: re-ask for the feed EVEN IF posts are on
     screen - that is the stale-content case the user actually sees. What is on screen stays on
     screen until the fresh snapshot arrives (startNewestListener(true)), so nothing flashes.
   * the profile badge and the dealer status are cheap one-shot reads that go stale the same way. */
onTabResumed((plan) => {
  if (!plan || plan.refetch) startNewestListener(true);
  renderProfile();
  loadDealerStatus();
});

/* ---------- FIREBASE: LOGIN STATE + PROFILE ---------- */
let stopProfileListener = null;
let stopChatsListener = null;
/* watchAuth (core.js) is the same listener, with a deadline: if the answer never arrives the page
   is told, so it can stop showing "Checking your login" forever. */
watchAuth((current) => {
  if (!current && GNSession.status.auth === "failed") {
    /* the login state could not be read: say so instead of pretending this is a guest */
    authFailed = true;
    authReady = true;
    profileReady = true;
    chatsReady = true;
    renderProfile();
    renderFeed();
    return;
  }
  authFailed = false;
  user = current;
  authReady = true;
  profileReady = !current;
  profileFailed = false;
  clearTimeout(profileTimer);
  if (current) {
    loadRecommendations();
    /* The profile row is a second, independent read. It had no deadline, so a silent database
       left the three shimmer lines on the Profile tab for ever. */
    profileTimer = setTimeout(() => {
      if (profileReady) return;
      profileFailed = true;
      profileReady = true;
      renderProfile();
    }, PROFILE_TIMEOUT_MS);
  }
  chatsReady = !current;
  profile = {};
  if (stopProfileListener) {
    stopProfileListener();
    stopProfileListener = null;
  }
  if (stopChatsListener) {
    stopChatsListener();
    stopChatsListener = null;
  }
  myChats = {};
  renderBadge();
  loadDealerStatus(); // badge + tracker; guests get the empty state without a request
  if (current) {
    stopChatsListener = onValue(
      ref(db, "userChats/" + current.uid),
      (snapshot) => {
        myChats = snapshot.val() || {};
        chatsReady = true;
        renderBadge();
        renderProfile();
      },
      (error) => {
        console.error(error);
        chatsReady = true;
        renderProfile();
      },
    );
    stopProfileListener = onValue(
      ref(db, "users/" + current.uid),
      (snapshot) => {
        clearTimeout(profileTimer);
        profile = snapshot.val() || {};
        profileReady = true;
        renderProfile();
        renderFeed();
      },
      (error) => {
        clearTimeout(profileTimer);
        console.error(error);
        profileReady = true;
        renderProfile();
      },
    );
  } else {
    showingMyPosts = false;
    recommendedItems = [];
    renderRecommendations();
  }
  renderProfile();
  renderFeed();
  /* auth resolved but the feed produced nothing: one more ask now that the page can identify itself */
  if (current && !posts.length) retryFeedIfHung(0);
  if (current && pendingAction && document.getElementById("authModal").classList.contains("show")) {
    const resume = pendingAction;
    pendingAction = null;
    resume(); // finish what they were doing
  } else if (current) pendingAction = null;
});

/* ---------- FEED ---------- */
// post.html has detailed categories (e.g. "Cars & Car Accessories"); the chips are broader groups

function renderFeed() {
  const feed = document.getElementById("feed");
  const query = document.getElementById("searchInput").value.trim().toLowerCase();

  if (!postsLoaded) {
    feed.innerHTML = postsTimedOut
      ? `<div class="empty-state"><h3>Couldn't load posts</h3>
         <p>${postsHung ? "The connection to the database did not answer. Check your internet connection and tap reload." : "Check your internet connection and refresh the page."}</p>
         <button type="button" class="btn btn-main" data-action="reloadPage">Reload</button></div>`
      : skeletonFeed("Loading posts…");
    return;
  }
  /* A silent database used to mean an empty feed forever. Now it says so, with a way to retry. */
  if (postsTimedOut && !posts.length) {
    /* A dead socket is the usual cause, and it is recoverable without a reload: say so and offer
       the one action that actually fixes it. */
    const linkDown = connectionState() === "down";
    feed.innerHTML = `<div class="empty-state"><h3>Couldn't load posts</h3>
      <p>${
        linkDown
          ? "The connection to the database dropped. Reconnect to load your posts again — nothing is lost."
          : postsHung
            ? "The database did not answer. Check your internet connection and try again."
            : "Something went wrong while loading posts."
      }</p>
      <button type="button" class="btn btn-main" data-action="retryFeed">Try again</button>
      <button type="button" class="btn" data-action="reloadPage">Reload</button></div>`;
    return;
  }
  if (postsError) {
    const denied = postsError.toLowerCase().includes("permission");
    feed.innerHTML = `<div class="empty-state"><h3>Couldn't load posts</h3><p>${
      denied
        ? "The database is not allowing reads yet. Check the Firebase database rules."
        : "Check your internet connection and refresh the page."
    }</p></div>`;
    return;
  }

  /* Shown only when the 5-second slow-connection fallback is what is on screen. */
  const cachedNote = postsFromCache
    ? `<p class="feed-note" role="status">Showing saved posts while the connection catches up…</p>`
    : "";

  let list = [...posts].sort((a, b) => (b.created || 0) - (a.created || 0));

  if (showingMyPosts) {
    list = list.filter(isOwn);
  }

  if (activeCategory === "Buyer") {
    list = list.filter((post) => post.type === activeCategory);
  } else if (activeCategory !== "All") {
    list = list.filter((post) => categoryGroup(post.category) === activeCategory);
  }

  if (query) {
    list = list.filter((post) =>
      matchesSearch(query, [
        post.author,
        post.product,
        post.location,
        post.details,
        post.category,
        post.targetPrice,
        post.unit,
      ]),
    );
  }

  /* every post in `posts` has been fetched; there is nothing to slice here */
  const shown = list.length;
  document.getElementById("feedStatus").textContent =
    (postsLoading ? "Refreshing… " : "") +
    "Showing " +
    shown +
    (query ? " matching posts" : shown === 1 ? " post" : " posts") +
    (query ? " for \u201C" + query + "\u201D" : "") +
    " in " +
    activeCategory +
    (cursor ? ", more available" : "");
  if (!list.length) {
    const nothingYet = !posts.length && !query && activeCategory === "All" && !showingMyPosts;
    feed.innerHTML = `
   <div class="empty-state">
    <h3>${nothingYet ? "No posts yet" : showingMyPosts && !query ? "You haven't posted yet" : "No posts found"}</h3>
    <p>${nothingYet ? "Be the first to start a conversation. Share what you want to buy and connect with others nearby." : showingMyPosts && !query ? "Create your first post to let the community know what you're looking for." : "Try a different product, location or category."}</p>
    ${nothingYet || (showingMyPosts && !query) ? '<a class="btn btn-main" href="post.html">Create a post</a>' : ""}
   </div>`;
    return;
  }

  const views = list.map((post) => cardView(post, query));
  /* Fast path: same posts in the same order, and only some of them changed (an interest count, a
     new top post added). Patch just those cards instead of re-parsing the whole feed. */
  const sameOrder =
    feed.dataset.ids === list.map((post) => post.id).join(",") && feed.querySelector(".post-card");
  if (sameOrder && views.every((view) => rendered.get(view.id) !== undefined)) {
    let patched = 0;
    for (const view of views) {
      if (rendered.get(view.id) === view.key) continue;
      const card = feed.querySelector(`.post-card[data-post="${CSS.escape(view.id)}"]`);
      if (!card) continue;
      card.outerHTML = view.html;
      patched += 1;
    }
    if (patched < list.length) {
      const staleNotice = [...feed.querySelectorAll(".feed-note")].find((node) => node.textContent.includes("Showing saved posts"));
      if (staleNotice) staleNotice.remove();
      rendered = new Map(views.map((view) => [view.id, view.key]));
      document.getElementById("feedStatus").setAttribute("data-patched", String(patched));
      return; // the "load more" control and the count did not change
    }
  }

  feed.innerHTML =
    cachedNote +
    views.map((view) => view.html).join("") +
    loadMoreControl(list.length) +
    (query && (cursor || posts.length >= 100)
      ? '<p class="feed-note" role="status">Search covers posts currently loaded in the feed. Load older posts to expand your search.</p>'
      : "");
  feed.dataset.ids = list.map((post) => post.id).join(",");
  /* Remember what each card looked like, so a later snapshot can patch only what changed. */
  rendered = new Map(views.map((view) => [view.id, view.key]));
}

/* The card markup for one post, plus a signature: if the signature is unchanged, the card does
   not need to be rebuilt. This is what keeps a live update cheap - one new post no longer throws
   away (and re-parses) the twenty cards around it. */
function cardView(post, query) {
  const own = isOwn(post);
  const interested = isInterested(post);
  const html = cardHTML(post, query, own, interested);
  const count = interestCount(post);
  return {
    id: post.id,
    html,
    key: [html.length, count, post.created, interested ? 1 : 0, busy[post.id] ? 1 : 0, own ? 1 : 0].join(
      ":",
    ),
  };
}

function cardHTML(post, query, own, interested) {
  const id = escapeHTML(post.id);
  const price = getField(post, ["targetPrice", "price", "startingPrice"], "Not specified");
  const category = getField(post, ["category"], "General");
  const details = getField(
    post,
    ["details", "description", "shortDescription"],
    "No additional details provided.",
  );
  const offerType = getField(post, ["offerType"], "");
  const count = interestCount(post);

  return `
  <article class="post-card" data-post="${id}">
   <div class="post-header">
    <div class="author">
     <div class="author-avatar">${escapeHTML(initials(post.author))}</div>
     <div>
      <div class="author-name">${escapeHTML(post.author || "GoNetwork user")}</div>
      <div class="author-time">${escapeHTML(timeAgo(post.created))}</div>
     </div>
    </div>
    <span class="role-tag ${isVerifiedDealer(post) ? "dealer" : ""}">${escapeHTML(roleLabel(post))}${verifiedBadge(post)}</span>
   </div>

   <div class="post-meta">
    <span class="meta-text">${highlight(category, query)}</span>
    <span class="meta-dot">•</span>
    <span class="meta-text">${highlight(post.location || "Location not specified", query)}</span>
   </div>

   <h3 class="product-name">${highlight(post.product || "Product not specified", query)}</h3>
   ${postImages(post)}

   <div class="info-grid">
    <div class="info-box">
     <span class="info-label">Target Price</span>
     <span class="info-value">${escapeHTML(price)}</span>
    </div>

    ${
      offerType
        ? `
    <div class="info-box">
     <span class="info-label">Offer Type</span>
     <span class="info-value small">${escapeHTML(offerType)}</span>
    </div>`
        : ""
    }

    <div class="info-box">
     <span class="info-label">Category</span>
     <span class="info-value small">${escapeHTML(category)}</span>
    </div>
   </div>

   <div class="details-box">
    <div class="details-heading">Post Details</div>
    <div class="details-text">${escapeHTML(details)}</div>
   </div>

   <div class="post-footer">
    <span class="interest-count">${count} interested</span>
    <div class="post-actions"${authReady ? "" : ' aria-busy="true"'}>
     ${
       !authReady
         ? '<span class="skel skel-btn"></span><span class="skel skel-btn"></span>'
         : own
           ? `<button class="message-btn delete-btn" data-action="deletePost" data-arg="${id}" aria-label="Delete post: ${escapeHTML(post.product || "")}">Delete</button>`
           : `<button class="message-btn" data-action="startConversation" data-arg="${id}" aria-label="Message ${escapeHTML(post.author || "this buyer")} about ${escapeHTML(post.product || "this post")}">Message</button>
        <button class="interest-btn ${interested ? "selected" : ""} ${busy[post.id] ? "pending" : ""}" data-action="toggleInterest" data-arg="${id}" aria-pressed="${interested}" aria-label="I'm interested in ${escapeHTML(post.product || "this post")}">${interested ? "✓ Interested" : "I'm interested"}</button>
        <button class="message-btn" data-action="openReport" data-arg="${id}" aria-label="Report post: ${escapeHTML(post.product || "this post")}">Report</button>`
     }
    </div>
   </div>
  </article>`;
}

/* "Load more" is a real button, so it is keyboard reachable and announced as a control rather
   than a link. With database paging the number of posts left is NOT known - only the database can
   say - so the button no longer promises a count it cannot know. It disappears exactly when the
   cursor runs out, which happens only when the database returned a short page. */
function loadMoreControl(shownCount) {
  if (!cursor) {
    return shownCount > PAGE_SIZE
      ? `<p class="feed-note">That's every post (${shownCount} shown).</p>`
      : "";
  }
  return `<div class="load-more-wrap">
    <button class="load-more" data-action="loadMore" aria-label="Load older posts">
      Load older posts
    </button>
    <span class="sr-only">${shownCount} posts shown so far</span>
  </div>`;
}

/* Filters and search work on what is loaded; resetting the data means going back to
   the newest page so the cursor always matches the list on screen. */
function resetPaging() {
  /* nothing to reset now that paging is database-side; kept so callers stay explicit */
}

/* ---------- PAGINATION (database) ---------- */
async function loadMore(arg, button) {
  /* One guard, in ONE place. This used to set `loadingOlder = true` and then call
     loadOlderPage(), whose first line is `if (loadingOlder || !cursor) return 0` - so the fetch
     it asked for was refused by its own flag and "Load more" never added a single row, whatever
     the query looked like. The button is disabled here, so a second tap cannot start a second
     read; loadOlderPage sets and clears the flag around the actual read. */
  if (loadingOlder || !cursor) return;
  if (button) button.disabled = true; // no double fetch before the state updates
  renderFeed(); // shows the "Loading older posts…" state
  await loadOlderPage();
  renderFeed();
  /* after the re-render the old button is gone, so put focus on its replacement */
  const next = document.querySelector('[data-action="loadMore"]');
  if (next) next.focus({ preventScroll: true });
  else document.getElementById("feedStatus").focus?.({ preventScroll: true });
}

/* ---------- INTEREST (saved in Firebase, needs login) ---------- */
async function toggleInterest(id) {
  const post = findPost(id);
  if (!post) return;
  if (!user) {
    openAuth("Log in to show interest in a post.", () => toggleInterest(id));
    return;
  }
  if (busy[id]) return; // one request per post at a time
  const before = id in optimistic ? optimistic[id] : undefined;
  optimistic[id] = !isInterested(post); // show the change instantly
  busy[id] = true;
  renderFeed(); // patches only this card
  renderProfile();
  try {
    const result = await api("/home/interest", { id });
    optimistic[id] = !!result.interested; // the backend's answer is the truth
    const fresh = posts.find((item) => item.id === id);
    if (fresh && serverInterested(fresh) === optimistic[id])
      delete optimistic[id]; // Firebase already caught up
    else
      setTimeout(() => {
        if (!busy[id]) {
          delete optimistic[id];
          renderFeed();
          renderProfile();
        }
      }, 30000); // safety net only
  } catch (e) {
    if (before === undefined) delete optimistic[id];
    else optimistic[id] = before;
    toast(e.message || "Couldn't save that. Please try again.", "error"); // change is undone
  }
  delete busy[id];
  renderFeed();
  renderRecommendations();
  renderProfile();
}

async function deletePost(id) {
  const post = posts.find((item) => item.id === id);
  if (!post || !isOwn(post)) return;
  const yes = await confirmDialog({
    title: "Delete this post?",
    body: "Your post will be removed from the feed. This cannot be undone.",
    confirmLabel: "Delete",
  });
  if (!yes) return;
  try {
    await api("/home/delete-post", { id });
    toast("Post deleted");
  } catch (e) {
    toast(e.message, "error");
  }
}

/* ---------- MESSAGES (own page: messages.html) ---------- */

let reportTargetId = "";

function openReport(postId) {
  if (!user) {
    openAuth("Log in to report a post.", () => openReport(postId));
    return;
  }
  const post = findPost(postId);
  if (!post || isOwn(post)) return;
  reportTargetId = postId;
  document.getElementById("reportPostLabel").textContent =
    "Reporting: " + (post.product || "this post");
  document.getElementById("reportReason").value = "";
  document.getElementById("reportDetails").value = "";
  document.getElementById("reportError").textContent = "";
  document.getElementById("reportModal").classList.add("show");
}

const reportForm = document.getElementById("reportForm");
reportForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!reportTargetId || !user) return;
  const button = document.getElementById("submitReport");
  const reason = document.getElementById("reportReason").value.trim();
  const details = document.getElementById("reportDetails").value.trim();
  const error = document.getElementById("reportError");
  if (reason.length < 3) {
    error.textContent = "Choose a reason before submitting.";
    return;
  }
  button.disabled = true;
  button.textContent = "Submitting…";
  error.textContent = "";
  try {
    await api("/post/report", {
      id: reportTargetId,
      reason: (details ? reason + ": " + details : reason).slice(0, 300),
    });
    document.getElementById("reportModal").classList.remove("show");
    toast("Report submitted. Thank you for helping keep GoNetwork safe.");
    reportTargetId = "";
  } catch (e) {
    error.textContent = e.message || "Couldn't submit your report. Please try again.";
  } finally {
    button.disabled = false;
    button.textContent = "Submit report";
  }
});

function startConversation(postId, button) {
  if (!user) {
    openAuth("Log in to message this person.", () => startConversation(postId, button));
    return;
  }
  const post = findPost(postId);
  if (!post) return;
  if (isOwn(post)) {
    toast("This is your own post.");
    return;
  }
  if (!post.uid) {
    toast("This older post can't receive messages.");
    return;
  }
  if (button) {
    button.disabled = true;
    button.innerHTML = '<span class="spin"></span>Opening…';
  } // instant feedback while the chat page loads
  window.location.href =
    "messages.html?to=" + encodeURIComponent(post.uid) + "&post=" + encodeURIComponent(post.id);
}

/* Take back a dealer application that has not been decided yet. */
async function withdrawDealer(button) {
  if (!user) {
    openAuth("Log in to manage your dealer application.", () => withdrawDealer(button));
    return;
  }
  const sure = await confirmDialog({
    title: "Withdraw your dealer application?",
    body: "The application will be cancelled and you can apply again later.",
    confirmLabel: "Withdraw",
    cancelLabel: "Keep it",
  });
  if (!sure) return;
  if (button) button.disabled = true;
  try {
    await api("/dealer/withdraw", {});
    toast("Application withdrawn.");
    await loadDealerStatus();
  } catch (e) {
    toast(e.message || "Could not withdraw that application.", "error");
    if (button) button.disabled = false;
  }
}

function renderBadge() {
  const unread = Object.values(myChats).filter((c) => c && c.unread).length;
  const badge = document.getElementById("msgBadge");
  badge.textContent = unread > 9 ? "9+" : unread;
  badge.style.display = unread ? "block" : "none";
  document
    .getElementById("navMessages")
    .setAttribute("aria-label", unread ? "Messages, " + unread + " unread" : "Messages");
}

/* ---------- PROFILE ---------- */
/* The dealer status tracker on the profile page: apply, wait, re-apply or manage listings.
   It reads only the shared dealerStatus state, so it always matches the badge above it. */
function renderDealerTracker() {
  const box = document.getElementById("dealerTracker");
  if (!box) return;
  const status = dealerStatus.status || "none";
  const label = applicationStatusText(status);
  const cta =
    status === "approved" && dealerStatus.verified
      ? `<a class="dealer-cta" href="dealer.html">Open your dealer dashboard</a>`
      : status === "approved"
        ? `<a class="dealer-cta ghost" href="dealer.html">Dealer account needs attention</a>`
        : status === "pending"
          ? `<button type="button" class="dealer-cta ghost" data-action="withdrawDealer">Withdraw application</button>`
          : `<a class="dealer-cta" href="dealer.html">${status === "rejected" ? "See the reason and re-apply" : "Apply to become a dealer"}</a>`;
  box.innerHTML = `
    <div class="tracker-head">
      <span class="tracker-dot ${escapeHTML(status)}" aria-hidden="true"></span>
      <strong>Dealer status:</strong> <span>${escapeHTML(label)}</span>
    </div>
    ${status === "pending" ? '<p class="tracker-note">We usually review applications within two working days.</p>' : ""}
    ${cta}`;
}

/* One read per login. A failure is not fatal: the profile simply stays a buyer profile. */
async function loadDealerStatus() {
  if (!user) {
    dealerStatus = { status: "none", verified: false, applied: false };
    return;
  }
  try {
    const data = await api("/dealer/me", {});
    dealerStatus = {
      status: data.status || "none",
      verified: data.verified === true,
      applied: data.applied === true,
      note: data.note || "",
    };
  } catch (e) {
    report("home: could not read the dealer status", e);
    /* A transient failure must not erase the last successful dealer status. */
    if (!dealerStatus) dealerStatus = { status: "none", verified: false, applied: false };
  }
  renderProfile();
}

/* A feed tile is ~200px wide, but the stored link is the full upload (older ones can be several
   MB each). Loading six of those per card made the whole page crawl. The tile asks an image
   resizer for a small WebP copy instead (a few KB) and only falls back to the original if the
   resizer is unreachable. The link on the tile still opens the full picture. */
function thumbURL(url) {
  return "https://wsrv.nl/?url=" + encodeURIComponent(url) + "&w=400&h=300&fit=cover&output=webp&q=70";
}

/* One delegated pair of listeners for every product picture on the page: no inline handlers
   (the CSP forbids them) and no per-card wiring. A tile that fails shows a neutral placeholder
   instead of a broken-image icon; a tile that loads fades in, so the grey placeholder never
   flashes into a half-painted picture. */
addEventListener(
  "error",
  (event) => {
    const img = event.target;
    if (!(img instanceof HTMLImageElement)) return;
    const tile = img.closest(".post-image");
    if (!tile) return;
    /* resizer down or blocked: show the original once, then give up with the neutral placeholder */
    const full = img.dataset.full;
    if (full && img.getAttribute("src") !== full) {
      img.src = full;
      return;
    }
    tile.classList.add("broken");
  },
  true, // image errors do not bubble
);
addEventListener(
  "load",
  (event) => {
    const img = event.target;
    if (img instanceof HTMLImageElement) img.closest(".post-image")?.classList.add("loaded");
  },
  true,
);

/* Product pictures: one row of thumbnails, keyboard reachable, no layout shift.
   Links open in a new tab; the alt text says what the picture is, not "image". */
const FEED_TILES = 3; // more than this would be a wall of pictures; the rest are one tap away

function postImages(post) {
  const all = Array.isArray(post.images) ? post.images.slice(0, 6) : [];
  if (!all.length) return "";
  const shown = all.slice(0, FEED_TILES);
  const extra = all.length - shown.length;
  return `<div class="post-images" role="list">
    ${shown
      .map((url, index) => {
        const more = extra > 0 && index === shown.length - 1 ? `<span class="post-image-more">+${extra}</span>` : "";
        return `<a class="post-image" role="listitem" href="${escapeHTML(url)}" target="_blank" rel="noopener noreferrer"
             aria-label="Open product picture ${index + 1} of ${all.length} for ${escapeHTML(post.product || "this post")}">
             <img src="${escapeHTML(thumbURL(url))}" data-full="${escapeHTML(url)}" alt="Product picture ${index + 1}"
                  loading="lazy" decoding="async" fetchpriority="low" width="320" height="240">${more}
           </a>`;
      })
      .join("")}
  </div>`;
}

function detailRow(label, value) {
  return `<div class="pd-row"><span>${label}</span><span class="${value ? "" : "empty"}">${value ? escapeHTML(value) : "Not added"}</span></div>`;
}

function renderProfile() {
  const loggedIn = !!user;
  document.getElementById("profileChecking").style.display = authReady ? "none" : "block";
  document.getElementById("profileGuest").style.display = authReady && !loggedIn ? "block" : "none";
  /* the guest card would be wrong when the login state itself could not be read */
  const guestNote = document.getElementById("profileGuestNote");
  if (guestNote) {
    if (!guestNote.dataset.defaultText) guestNote.dataset.defaultText = guestNote.textContent;
    guestNote.textContent = authFailed
      ? "We couldn't reach the login service, so we can't tell whether you're logged in. Reload, or log in again."
      : guestNote.dataset.defaultText;
  }
  document.getElementById("profileUser").style.display = loggedIn ? "block" : "none";

  const name = myName();
  const avatar = document.getElementById("headerAvatar");
  avatar.textContent = !authReady ? "…" : authFailed ? "!" : loggedIn ? initials(name) : "?";
  avatar.setAttribute(
    "aria-label",
    !authReady ? "Checking your login" : authFailed ? "Couldn't check your login" : "Your profile",
  );
  document.getElementById("headerLocation").textContent = !authReady
    ? "Checking…"
    : authFailed
      ? "Offline"
      : loggedIn
        ? profileReady
          ? profile.location || "Set location"
          : "Loading…"
        : "Guest";
  document.getElementById("headerLocation").classList.toggle("is-error", authFailed);

  if (!loggedIn) return;

  document.getElementById("profileName").textContent = name;
  document.getElementById("profileAvatar").textContent = initials(name);
  document.getElementById("profileMeta").textContent = !profileReady
    ? "Loading…"
    : dealerStatus.verified
      ? profile.business || "Verified dealer"
      : profile.business || "Individual buyer";
  /* the profile badge only appears when the backend has approved this dealer */
  const badgeSlot = document.getElementById("profileBadge");
  if (badgeSlot) {
    badgeSlot.innerHTML = dealerStatus.verified
      ? `<span class="verified-badge"><span aria-hidden="true">✓</span></span> Verified dealer`
      : "";
    badgeSlot.hidden = !dealerStatus.verified;
  }
  renderDealerTracker();
  document.getElementById("profileDetails").innerHTML = !profileReady
    ? '<span class="skel skel-line"></span><span class="skel skel-line"></span><span class="skel skel-line"></span>'
    : profileFailed
    ? '<p class="feed-note">Your profile details could not be loaded. Check your connection and refresh.</p>'
    : detailRow("Business name", profile.business) +
      detailRow("Phone number", profile.phone) +
      detailRow("Location", profile.location) +
      detailRow("Email", user.email);

  document.getElementById("myPostCount").textContent = postsLoaded
    ? posts.filter(isOwn).length
    : "–";
  document.getElementById("myInterestCount").textContent = postsLoaded
    ? posts.filter(isInterested).length
    : "–";
  document.getElementById("myMessageCount").textContent = chatsReady
    ? Object.keys(myChats).length
    : "–";
}

function editProfile() {
  if (!user) {
    openAuth("Log in to set up your profile.", () => editProfile());
    return;
  }
  document.getElementById("editName").value = profile.name || user.displayName || "";
  document.getElementById("editPhone").value = profile.phone || "";
  document.getElementById("editBusiness").value = profile.business || "";
  document.getElementById("editLocation").value = profile.location || "";
  document.getElementById("profileModal").classList.add("show");
}

function closeModal(id) {
  document.getElementById(id).classList.remove("show");
}

document.getElementById("profileForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!user) return;
  const button = event.target.querySelector("button[type=submit]");
  const values = {
    name: document.getElementById("editName").value.trim(),
    phone: document.getElementById("editPhone").value.trim(),
    business: document.getElementById("editBusiness").value.trim(),
    location: document.getElementById("editLocation").value.trim(),
    email: user.email || "",
  };
  if (!values.name) return;
  if (values.phone.replace(/\D/g, "").length < 7 || values.phone.replace(/\D/g, "").length > 15) {
    toast("Enter a valid phone number");
    return;
  }
  button.disabled = true;
  try {
    await api("/home/profile", values);
    try {
      await updateProfile(user, { displayName: values.name });
    } catch (e) {
      report("profile: display name was not saved", e); // profile is saved; the token name was not refreshed
    }
    closeModal("profileModal");
    toast("Profile saved");
  } catch (e) {
    toast(e.message, "error");
  }
  button.disabled = false;
});

function showMyPosts() {
  resetPaging();
  if (!user) {
    openAuth("Log in to see your posts.", () => showMyPosts());
    return;
  }
  showingMyPosts = true;
  activeCategory = "All";
  document.querySelectorAll(".category-btn").forEach((btn) => btn.classList.remove("active"));
  document.querySelector(".category-btn").classList.add("active");
  document.getElementById("searchInput").value = "";
  document.getElementById("homePage").classList.add("active");
  document.getElementById("profilePage").classList.remove("active");
  document.querySelectorAll(".nav-btn").forEach((btn) => btn.classList.remove("active"));
  document.getElementById("navHome").classList.add("active");
  renderFeed();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

async function logout() {
  try {
    await signOut(auth);
    showPage("home");
    toast("Logged out");
  } catch {
    toast("Couldn't log out. Please try again.", "error");
  }
}

/* ---------- LOGIN / SIGN UP ---------- */
const authForm = document.getElementById("authForm");
const authErr = document.getElementById("authErr");
const authGo = document.getElementById("authGo");
let authMode = "login";

function setAuthMode(mode) {
  authMode = mode;
  const signup = mode === "signup";
  authForm.classList.toggle("is-signup", signup);
  document.getElementById("authName").required = signup;
  document.getElementById("authPass").autocomplete = signup ? "new-password" : "current-password";
  document.getElementById("authTitle").textContent = signup ? "Create account" : "Log in";
  authGo.textContent = signup ? "Create account" : "Log in";
  authErr.textContent = "";
  document.getElementById("authSwitch").innerHTML = signup
    ? 'Already have an account? <button type="button" data-m="login">Log in</button>'
    : 'New here? <button type="button" data-m="signup">Create an account</button>';
}
document.getElementById("authSwitch").addEventListener("click", (event) => {
  const mode = event.target.dataset && event.target.dataset.m;
  if (mode) setAuthMode(mode);
});

function openAuth(note, resume) {
  pendingAction = typeof resume === "function" ? resume : null;
  setAuthMode("login");
  document.getElementById("authNote").textContent = note || "";
  document.getElementById("authModal").classList.add("show");
}

authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  authErr.textContent = "";
  const signup = authMode === "signup";
  const label = authGo.textContent;
  authGo.disabled = true;
  authGo.textContent = "Please wait…";
  try {
    const email = document.getElementById("authEmail").value.trim();
    const password = document.getElementById("authPass").value;
    const name = signup ? document.getElementById("authName").value.trim() : "";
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

/* ---------- PAGES ---------- */
function showPage(page, fromHistory) {
  if (fromHistory !== true && (history.state && history.state.page) !== page) {
    history.pushState(
      { page },
      "",
      page === "profile" ? "#profile" : location.pathname + location.search,
    );
  }
  ["home", "profile"].forEach((name) => {
    document.getElementById(name + "Page").classList.toggle("active", name === page);
  });
  document.querySelectorAll(".nav-btn").forEach((btn) => btn.classList.remove("active"));
  const nav = { home: "navHome", profile: "navProfile" }[page];
  if (nav) document.getElementById(nav).classList.add("active");

  if (page === "home") {
    showingMyPosts = false;
    resetPaging();
    /* Coming back from the profile is not a data change: the cards on screen are already
       correct, so keep them (and their scroll/picture state) and only re-filter if needed. */
    if (
      !showingMyPosts &&
      activeCategory === "All" &&
      !document.getElementById("searchInput").value.trim()
    ) {
      const cards = document.querySelectorAll("#feed .post-card").length;
      if (cards && cards === posts.length) {
        window.scrollTo({ top: 0, behavior: "smooth" });
        const heading = document.querySelector("#homePage h1");
        if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
        document.title = "GoNetwork";
        return;
      }
    }
    renderFeed();
  }
  if (page === "profile") renderProfile();
  window.scrollTo({ top: 0, behavior: "smooth" });
  const heading = document.querySelector("#" + page + "Page h1"); // move keyboard/screen-reader focus to the new view
  if (heading) {
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }
  document.title = page === "profile" ? "Profile - GoNetwork" : "GoNetwork";
}

document.querySelectorAll(".modal-overlay").forEach((overlay) => {
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) overlay.classList.remove("show");
  });
});
addEventListener("keydown", (event) => {
  if (event.key === "Escape")
    document.querySelectorAll(".modal-overlay.show").forEach((o) => o.classList.remove("show"));
});

bindActions({
  loadMore,
  reloadPage: () => location.reload(),
  retryFeed: () => {
    postsLoaded = false;
    postsTimedOut = false;
    postsHung = false;
    postsLoading = true;
    postsError = "";
    startNewestListener();
  },
  showPage,
  setCategory,
  openAuth,
  editProfile,
  closeModal,
  showMyPosts,
  logout,
  startConversation,
  openReport,
  toggleInterest,
  deletePost,
  withdrawDealer,
});
let searchTimer;
document.getElementById("searchInput").addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    resetPaging();
    renderFeed();
  }, 150);
});
/* Keeps "5 min ago" fresh. Only the time labels are rewritten, so this no longer re-renders the
   feed (and re-fetches every picture) once a minute. */
setInterval(() => {
  if (document.hidden || !postsLoaded) return;
  for (const card of document.querySelectorAll(".post-card[data-post]")) {
    const post = posts.find((item) => item.id === card.dataset.post);
    const label = card.querySelector(".author-time");
    if (post && label) label.textContent = timeAgo(post.created);
  }
}, 60000);

addEventListener("pageshow", (event) => {
  if (event.persisted) renderFeed();
});
setAuthMode("login");
history.replaceState({ page: location.hash === "#profile" ? "profile" : "home" }, "");
if (location.hash === "#profile") showPage("profile", true);
addEventListener("popstate", (event) =>
  showPage((event.state && event.state.page) || "home", true),
);
renderFeed();
renderProfile();


/* Nearby discovery: invite signed-in users to save a location, with a dismiss option. */
const nearbyNudge = document.getElementById("nearbyNudge");
if (nearbyNudge) {
  watchAuth((current) => {
    nearbyNudge.hidden = true;
    if (!current) return;
    const dismissedKey = "gn:nearby-nudge-dismissed:" + current.uid;
    if (localStorage.getItem(dismissedKey) === "1") return;
    api("/nearby/location", { action: "status" })
      .then((result) => {
        if (auth.currentUser && auth.currentUser.uid === current.uid && !result.saved &&
            localStorage.getItem(dismissedKey) !== "1") {
          nearbyNudge.hidden = false;
        }
      })
      .catch((error) => report("home: nearby location status", error));
  });
  document.getElementById("skipNearbyNudge")?.addEventListener("click", () => {
    const current = auth.currentUser;
    if (current) localStorage.setItem("gn:nearby-nudge-dismissed:" + current.uid, "1");
    nearbyNudge.hidden = true;
  });
}
