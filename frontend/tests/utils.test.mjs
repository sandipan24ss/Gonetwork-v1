/**
 * Unit tests for the pure helpers. No DOM, no Firebase, no network.
 * Run with: npm test
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  esc,
  initials,
  timeAgo,
  categoryGroup,
  skeletonFeed,
  skeletonRows,
  skeletonBubbles,
  confirmDialog,
  searchWords,
  matchesSearch,
  highlight,
  paginate,
  mergeOutbox,
  groupProgress,
  outboxForChat,
  addOutbox,
  setOutboxState,
  dropOutbox,
  recipientOf,
  membershipsFrom,
  missingMemberships,
  dedupeById,
  sortNewestFirst,
  pagingCursor,
  isVerifiedDealer,
  roleLabel,
  verifiedBadge,
  cleanImageLinks,
  imageFileProblem,
  imageCountLabel,
  statLabel,
  applicationActions,
  applicationStatusText,
  applicationProgress,
} from "../assets/utils.js";

test("esc escapes HTML and handles null", () => {
  assert.equal(
    esc(`<img src=x onerror="a('b')">&`),
    "&lt;img src=x onerror=&quot;a(&#039;b&#039;)&quot;&gt;&amp;",
  );
  assert.equal(esc(null), "");
  assert.equal(esc(undefined), "");
  assert.equal(esc(42), "42");
});

test("initials", () => {
  assert.equal(initials("ravi kumar sharma"), "RK");
  assert.equal(initials("  asha "), "A");
  assert.equal(initials(""), "U");
  assert.equal(initials(null), "U");
});

test("timeAgo wording and pluralisation", () => {
  const now = 1_000_000_000_000,
    ago = (s) => now - s * 1000;
  assert.equal(timeAgo(ago(30), now), "Just now");
  assert.equal(timeAgo(ago(120), now), "2 min ago");
  assert.equal(timeAgo(ago(7200), now), "2 hr ago");
  assert.equal(timeAgo(ago(86400), now), "1 day ago");
  assert.equal(timeAgo(ago(3 * 86400), now), "3 days ago");
});

test("categoryGroup maps every chip category", () => {
  assert.equal(categoryGroup("Bikes & Bike Accessories"), "Bikes");
  assert.equal(categoryGroup("Cars & Car Accessories"), "Cars");
  assert.equal(categoryGroup("Mobile Phones & Accessories"), "Electronics");
  assert.equal(categoryGroup("Computers & Accessories"), "Electronics");
  assert.equal(categoryGroup("Home Appliances"), "Electronics");
  assert.equal(categoryGroup("Furniture"), "Furniture");
  assert.equal(categoryGroup("Construction Materials"), "Construction");
  assert.equal(categoryGroup("Clothing"), "Clothing");
  assert.equal(categoryGroup("Agriculture"), "Agriculture");
  assert.equal(categoryGroup("Quantum Widgets"), "Other");
  assert.equal(categoryGroup(""), "Other");
  assert.equal(categoryGroup(null), "Other");
  assert.equal(categoryGroup(undefined), "Other");
});

test("skeletons render markup with the shared classes and escape labels", () => {
  const feed = skeletonFeed("<script>x</script>", 3);
  assert.match(feed, /class="skel-stack"/);
  assert.match(feed, /class="skel skel-title"/);
  assert.equal((feed.match(/skel-card/g) || []).length, 3, "one card per requested skeleton");
  assert.ok(!feed.includes("<script>"), "label must be escaped");

  const rows = skeletonRows(4);
  assert.match(rows, /class="skel-row"/);
  assert.equal((rows.match(/skel-row/g) || []).length, 4);

  const bubbles = skeletonBubbles(6);
  assert.match(bubbles, /skel-bubble/);
  assert.equal((bubbles.match(/skel-bubble(?![\w-])/g) || []).length, 6);
  assert.match(bubbles, /skel-bubble me/, "every third bubble is the user's own");
});

test("confirmDialog resolves false on cancel and true on confirm", async () => {
  /* minimal DOM stand-in: enough for confirmDialog's create/append/query/addEventListener calls */
  const makeEl = () => {
    const el = {
      className: "",
      innerHTML: "",
      children: [],
      listeners: {},
      appendChild(child) {
        this.children.push(child);
      },
      remove() {},
      focus() {},
      setAttribute() {},
      addEventListener(type, fn) {
        this.listeners[type] = fn;
      },
      querySelector(sel) {
        if (!this._q) this._q = {};
        if (!this._q[sel]) this._q[sel] = makeEl();
        return this._q[sel];
      },
    };
    return el;
  };
  /** @type {any} */ (globalThis).document = {
    body: makeEl(),
    createElement: makeEl,
    addEventListener() {},
    removeEventListener() {},
  };
  /* Both globals are restored in a `finally`: on the success path they used to be restored by the
     last line of the test, so a single failing assertion left a fake `document` and a synchronous
     `requestAnimationFrame` behind for every test that ran afterwards in the same process. */
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "document");
  const startRaf = Object.getOwnPropertyDescriptor(globalThis, "requestAnimationFrame");
  try {
    /** @type {any} */ (globalThis).requestAnimationFrame = (fn) => fn();

    const first = confirmDialog({ title: "Delete?", body: "Sure?" });
    const overlay = globalThis.document.body.children.at(-1);
    overlay.querySelector(".confirm-cancel").listeners.click();
    assert.equal(await first, false);

    const second = confirmDialog({ title: "Delete?", body: "Sure?" });
    globalThis.document.body.children.at(-1).querySelector(".confirm-ok").listeners.click();
    assert.equal(await second, true);
  } finally {
    if (descriptor === undefined) delete globalThis.document;
    else Object.defineProperty(globalThis, "document", descriptor);
    if (startRaf === undefined) delete globalThis.requestAnimationFrame;
    else Object.defineProperty(globalThis, "requestAnimationFrame", startRaf);
  }
});

/* ---------- search ---------- */

test("searchWords splits and lowercases", () => {
  assert.deepEqual(searchWords("  Bike   Delhi "), ["bike", "delhi"]);
  assert.deepEqual(searchWords(""), []);
  assert.deepEqual(searchWords(null), []);
});

test("matchesSearch matches whole words only", () => {
  assert.equal(matchesSearch("car", ["Cars & Car Accessories"]), true);
  assert.equal(matchesSearch("car", ["new car"]), true);
  assert.equal(matchesSearch("car", ["carton of tiles"]), false);
  assert.equal(matchesSearch("car", ["scar paint"]), false);
  assert.equal(matchesSearch("car", ["macaroni"]), false);
  assert.equal(matchesSearch("bike delhi", ["Bikes & Bike Accessories", "Delhi"]), true);
  assert.equal(matchesSearch("bike mumbai", ["Bikes & Bike Accessories", "Delhi"]), false);
  assert.equal(matchesSearch("", ["anything"]), true, "empty query matches everything");
});

test("highlight escapes first, then wraps whole words", () => {
  assert.equal(
    highlight("MacBook Air 7", "macbook air"),
    '<mark class="search-hit">MacBook</mark> <mark class="search-hit">Air</mark> 7',
  );
  assert.equal(highlight("<script>", "script"), '&lt;<mark class="search-hit">script</mark>&gt;');
  assert.equal(highlight("Hello", ""), "Hello");
});

/* ---------- pagination ---------- */

test("paginate slices, counts and reports what is left", () => {
  const list = [1, 2, 3, 4, 5];
  assert.deepEqual(paginate(list, 2, 0), {
    items: [1, 2],
    shown: 2,
    total: 5,
    hasMore: true,
    remaining: 3,
  });
  assert.deepEqual(paginate(list, 2, 1).items, [1, 2, 3, 4]);
  const last = paginate(list, 2, 2);
  assert.deepEqual(last.items, list);
  assert.equal(last.hasMore, false);
  assert.equal(last.remaining, 0);
  assert.equal(paginate([], 10, 0).items.length, 0, "empty list is safe");
  assert.equal(paginate(list, 10, 0).hasMore, false, "one page of results has no Load more");
});

/* ---------- message outbox ---------- */

test("mergeOutbox appends unsent messages after the server list", () => {
  const server = [{ id: "s1", text: "hi", created: 1 }];
  const outbox = [
    { id: "o1", text: "sending", created: 2, state: "sending" },
    { id: "o2", text: "failed", created: 3, state: "failed" },
  ];
  const merged = mergeOutbox(server, outbox);
  assert.equal(merged.length, 3);
  assert.equal(merged[0].id, "s1");
  assert.equal(merged.at(-1).state, "failed");
  assert.deepEqual(server, [{ id: "s1", text: "hi", created: 1 }], "input is not mutated");
});

test("mergeOutbox assigns the current user to optimistic messages without a sender", () => {
  const server = [{ id: "s1", from: "other-user", text: "hello" }];
  const pending = [
    { id: "o1", text: "sending", state: "sending" },
    { id: "o2", from: "explicit-user", text: "already attributed", state: "failed" },
  ];
  const merged = mergeOutbox(server, pending, "current-user");
  assert.equal(merged[1].from, "current-user");
  assert.equal(merged[2].from, "explicit-user", "an existing sender is preserved");
  assert.equal(server[0].from, "other-user", "server messages are unchanged");
  assert.equal(pending[0].from, undefined, "the source outbox entry is not mutated");
  assert.deepEqual(mergeOutbox(null, null, "current-user"), []);
});

/* ---------- group-buy progress ---------- */

test("groupProgress reports what is still needed", () => {
  const open = groupProgress(3, 5, 20);
  assert.equal(open.count, 3);
  assert.equal(open.needed, 2);
  assert.equal(open.percent, 60);
  assert.equal(open.isReady, false);
  assert.match(open.label, /2 more members needed/);
  assert.match(open.spoken, /3 of 5 members joined/);

  const ready = groupProgress(5, 5, 20);
  assert.equal(ready.percent, 100);
  assert.equal(ready.isReady, true);
  assert.equal(ready.label, "Ready to buy");

  const over = groupProgress(12, 5, 20);
  assert.equal(over.percent, 100, "never more than 100%");
  assert.equal(over.isFull, false);

  const full = groupProgress(20, 5, 20);
  assert.equal(full.isFull, true);

  const singular = groupProgress(4, 5, 20);
  assert.match(singular.label, /1 more member needed/);

  const broken = groupProgress(undefined, undefined, undefined);
  assert.equal(broken.count, 0);
  assert.equal(broken.min, 2, "falls back to a minimum of 2");
  assert.equal(broken.percent, 0);
});

/* ---------- message outbox isolation (regression) ---------- */

test("outbox entries are scoped to their own conversation", () => {
  const a = { id: "m1", chatId: "chatA", toUid: "userA", text: "hi A", state: "failed" };
  const b = { id: "m2", chatId: "chatB", toUid: "userB", text: "hi B", state: "sending" };
  const outbox = [a, b];

  assert.deepEqual(
    outboxForChat(outbox, "chatA").map((m) => m.id),
    ["m1"],
    "a pending message never appears in another conversation",
  );
  assert.deepEqual(
    outboxForChat(outbox, "chatB").map((m) => m.id),
    ["m2"],
  );
  assert.deepEqual(outboxForChat(outbox, "chatC"), [], "an unrelated chat shows nothing");
  assert.deepEqual(outboxForChat(null, "chatA"), [], "missing outbox is safe");
});

test("retry always targets the recipient captured at send time", () => {
  const entry = { id: "m1", chatId: "chatA", toUid: "userA", text: "hello" };
  assert.equal(recipientOf(entry), "userA");
  assert.notEqual(recipientOf(entry), "userOnScreenNow");
  assert.equal(recipientOf({ id: "broken" }), null, "a message with no recipient is detectable");
});

test("outbox survives chat switches and only changes for its own id", () => {
  let outbox = [];
  outbox = addOutbox(outbox, { id: "m1", chatId: "chatA", toUid: "u1", state: "sending" });
  outbox = addOutbox(outbox, { id: "m2", chatId: "chatB", toUid: "u2", state: "sending" });

  /* switching conversation must not touch the outbox */
  assert.equal(outbox.length, 2, "pending messages are preserved when switching chats");

  /* a failure in chatA leaves chatB untouched */
  outbox = setOutboxState(outbox, "m1", { state: "failed" });
  assert.equal(outbox.find((m) => m.id === "m1").state, "failed");
  assert.equal(outbox.find((m) => m.id === "m2").state, "sending");

  /* a success drops only that entry */
  outbox = dropOutbox(outbox, "m2");
  assert.deepEqual(
    outbox.map((m) => m.id),
    ["m1"],
  );
  assert.equal(outboxForChat(outbox, "chatA").length, 1);
});

/* ---------- membership resolution (regression) ---------- */

test("membershipsFrom reads the index and tolerates a missing one", () => {
  assert.deepEqual([...membershipsFrom({ g1: true, g2: true })], ["g1", "g2"]);
  assert.equal(membershipsFrom(null), null, "no index -> caller falls back");
  assert.equal(membershipsFrom("nope"), null);
  assert.deepEqual([...membershipsFrom({})], [], "empty index means no memberships");
});

test("missingMemberships lists only groups without an answer", () => {
  const list = [{ id: "g1" }, { id: "g2" }, { id: "g3" }];
  assert.deepEqual(missingMemberships(list, new Set(["g1"])), ["g2", "g3"]);
  assert.deepEqual(missingMemberships(list, new Set(["g1", "g2", "g3"])), []);
  assert.deepEqual(
    missingMemberships(list, new Set()),
    ["g1", "g2", "g3"],
    "a newly loaded group is always included, so Load More cannot leave it unchecked",
  );
});

/* ---------- database paging (regression) ---------- */

test("dedupeById removes repeats from overlapping database pages", () => {
  const page1 = [
    { id: "c", created: 30 },
    { id: "b", created: 20 },
  ];
  const page2 = [
    { id: "b", created: 20 },
    { id: "a", created: 10 },
  ];
  const merged = dedupeById([...page1, ...page2]);
  assert.deepEqual(
    merged.map((x) => x.id),
    ["c", "b", "a"],
  );
});

test("sortNewestFirst keeps order stable across pages", () => {
  const merged = sortNewestFirst([
    { id: "b", created: 20 },
    { id: "c", created: 30 },
    { id: "a", created: 20 },
  ]);
  assert.deepEqual(
    merged.map((x) => x.id),
    ["c", "b", "a"],
    "ties break on id, deterministically",
  );
});

test("pagingCursor is the oldest loaded record, with its id as tiebreak", () => {
  assert.equal(pagingCursor([]), null, "no records -> no cursor -> end of results");
  const boundary = pagingCursor([
    { id: "z", created: 30 },
    { id: "b", created: 10 },
    { id: "a", created: 10 },
  ]);
  assert.deepEqual(boundary, { created: 10, id: "a" }, "cursor is endBefore(created, id)");
});

/* ---------- dealer badges (added features) ---------- */

test("only a backend-verified record counts as a verified dealer", () => {
  assert.equal(isVerifiedDealer({ verified: true }), true);
  assert.equal(isVerifiedDealer({ verified: "true" }), false, "a string is not the boolean claim");
  assert.equal(isVerifiedDealer({ verified: 1 }), false);
  assert.equal(isVerifiedDealer({ type: "Dealer" }), false, "the type alone is not proof");
  assert.equal(isVerifiedDealer(null), false);
});

test("the role label follows the badge, not the request", () => {
  assert.equal(roleLabel({ verified: true, type: "Dealer" }), "VERIFIED DEALER");
  assert.equal(roleLabel({ type: "Dealer" }), "DEALER", "unverified is never called verified");
  assert.equal(roleLabel({ type: "Buyer" }), "BUYER");
  assert.equal(roleLabel(undefined), "BUYER");
});

test("the badge has words for screen readers and nothing for unverified posts", () => {
  const badge = verifiedBadge({ verified: true });
  assert.match(badge, /Verified dealer/);
  assert.match(badge, /aria-hidden="true"/, "the tick itself is decorative");
  assert.equal(verifiedBadge({ verified: false }), "");
});

/* ---------- image helpers ---------- */

test("only https picture links survive, de-duplicated and capped", () => {
  const list = [
    "https://i.ibb.co/a.png",
    "http://i.ibb.co/b.png",
    "javascript:alert(1)",
    " https://i.ibb.co/a.png ",
    "https://i.ibb.co/c.png",
    "",
    null,
  ];
  assert.deepEqual(cleanImageLinks(list, 6), ["https://i.ibb.co/a.png", "https://i.ibb.co/c.png"]);
  assert.equal(cleanImageLinks(list, 1).length, 1, "the cap is respected");
  assert.deepEqual(cleanImageLinks("nope"), [], "a non-list is safe");
  assert.deepEqual(cleanImageLinks(undefined), []);
});

test("a bad file is refused before any upload happens", () => {
  assert.match(imageFileProblem(null), /Choose a picture/);
  assert.match(imageFileProblem({ type: "application/pdf", size: 10 }), /JPG, PNG/);
  assert.match(imageFileProblem({ type: "image/png", size: 6 * 1024 * 1024 }), /too large/);
  assert.match(imageFileProblem({ type: "image/png", size: 0 }), /empty/);
  assert.equal(imageFileProblem({ type: "image/png", size: 1024 }), null);
});

test("picture counts read naturally", () => {
  assert.equal(imageCountLabel(0), "0 pictures");
  assert.equal(imageCountLabel(1), "1 picture");
  assert.equal(imageCountLabel(4), "4 pictures");
  assert.equal(imageCountLabel("2"), "2 pictures");
});

/* ---------- admin dashboard helpers ---------- */

test("stat captions never say '1 posts'", () => {
  assert.equal(statLabel(1, "post", "posts"), "1 post");
  assert.equal(statLabel(0, "post", "posts"), "0 posts");
  assert.equal(statLabel(7, "post", "posts"), "7 posts");
  assert.equal(statLabel(null, "post", "posts"), "0 posts");
});

test("an admin is only offered decisions that make sense for the current state", () => {
  assert.deepEqual(applicationActions({ uid: "u", status: "pending" }), ["approve", "reject"]);
  assert.deepEqual(applicationActions({ uid: "u", status: "approved" }), ["reject"]);
  assert.deepEqual(applicationActions({ uid: "u", status: "rejected" }), ["approve"]);
  assert.deepEqual(applicationActions({ uid: "u", status: "withdrawn" }), []);
  assert.deepEqual(applicationActions(null), []);
});

test("application states have one wording everywhere", () => {
  assert.equal(applicationStatusText("pending"), "Waiting for review");
  assert.equal(applicationStatusText("rejected"), "Not approved");
  assert.equal(applicationStatusText("nope"), "Unknown");
  assert.equal(applicationProgress("pending"), 50);
  assert.equal(applicationProgress("approved"), 100);
  assert.equal(applicationProgress("none"), 0);
});
