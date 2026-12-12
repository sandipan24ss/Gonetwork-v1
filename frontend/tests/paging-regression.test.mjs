/* End-to-end pagination regression tests.

   These do NOT test the sorting helpers. They fake the database well enough to answer
   orderByChild / endBefore / limitToLast the way Firebase does — descending-capable range reads
   with a (value, key) boundary — and then drive the real merge + boundary logic page by page.

   The bug this file exists to catch: the live listener used to take its boundary from the live
   window (`pagingCursor(newest)`) instead of the oldest row of the whole merged list. Once older
   pages had loaded, a new post arriving reset the cursor to the live window's oldest row, which
   re-read pages already on screen and then declared the list finished while older rows remained. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mergePosts, boundaryFor, endBoundary, pagingCursor } from "../assets/utils.js";

const PAGE = 10;

/* ---------- a database that answers queries the way Firebase does ---------- */

function makeDb(rows) {
  // rows: [{ id, created }], stored ascending by (created, id) exactly as orderByChild sorts
  const all = [...rows].sort((a, b) =>
    a.created !== b.created ? a.created - b.created : a.id < b.id ? -1 : 1,
  );
  const queries = [];
  return {
    queries,
    /** The live window: the newest `size` rows. */
    live(size) {
      queries.push("live:" + size);
      return all.slice(-size);
    },
    /**
     * The next older page: rows strictly before (value, key), newest of those first.
     * The boundary is compared on the ordering VALUE, then on the KEY — the SDK's own rule.
     */
    older(bound, size) {
      queries.push(`older:${bound.value},${bound.key}`);
      const older = all.filter(
        (r) => r.created < bound.value || (r.created === bound.value && r.id < bound.key),
      );
      return older.slice(-size);
    },
    get all() {
      return all;
    },
  };
}

const rows = (n, base = 1000) =>
  Array.from({ length: n }, (_, i) => ({ id: "p" + String(i + 1).padStart(2, "0"), created: base + i }));

/* ---------- the page-level page loop, mirroring home.js exactly ---------- */

function firstPaint(db, rows_) {
  const live = db.live(PAGE);
  const merged = mergePosts(live, []);
  // a short first window is the only proof that nothing older exists
  return { posts: merged, cursor: boundaryFor(merged, live.length < PAGE && rows_.length === 0) };
}

function loadOlder(db, state) {
  if (!state.cursor) return { added: 0, state };
  const page = db.older(endBoundary(state.cursor), PAGE);
  const before = state.posts.length;
  const posts = mergePosts(state.posts, page);
  const added = posts.length - before;
  return {
    added,
    state: { posts, cursor: boundaryFor(posts, page.length < PAGE || added === 0) },
  };
}

const ids = (s) => s.posts.map((p) => p.id);

/* ---------- the regression the user found ---------- */

test("a new post arriving mid-session does not reset the cursor to the live window", () => {
  const db = makeDb(rows(25));
  let state = firstPaint(db, db.all);
  assert.deepEqual(ids(state), ["p25", "p24", "p23", "p22", "p21", "p20", "p19", "p18", "p17", "p16"]);
  assert.equal(state.cursor.id, "p16", "first boundary is the oldest row on screen");

  // load two older pages: p15..p06, then p05..p01
  state = loadOlder(db, state).state;
  assert.equal(state.posts.length, 20);
  assert.equal(state.cursor.id, "p06");
  state = loadOlder(db, state).state;
  assert.equal(state.posts.length, 25);
  assert.equal(state.cursor, null, "a short page proved the end of the list");

  // a brand new post arrives -> the live listener fires and re-merges
  const withNew = [...db.all, { id: "p26", created: 2000 }];
  const db2 = makeDb(withNew);
  const live = db2.live(PAGE); // p26..p17
  const stillLoaded = state.posts.filter((p) => !live.some((l) => l.id === p.id));
  const merged = mergePosts(live, stillLoaded);

  assert.equal(merged.length, 26, "every row is still there exactly once");
  assert.equal(new Set(ids({ posts: merged })).size, 26, "no duplicates after the live update");
  // The boundary must still be the oldest row of the WHOLE list. Before the fix this was
  // pagingCursor(live) === p17, which would re-read p16..p07.
  const cursor = boundaryFor(merged, false);
  assert.equal(cursor.id, "p01", "the cursor is the oldest merged row, not the live window's oldest");
});

test("after a live update the next older read continues without duplicates or gaps", () => {
  const db = makeDb(rows(40));
  let state = firstPaint(db, db.all);
  state = loadOlder(db, state).state; // 20 on screen
  assert.equal(state.posts.length, 20);

  // a new post arrives while 20 are loaded
  const grown = makeDb([...db.all, { id: "p41", created: 5000 }]);
  const live = grown.live(PAGE);
  const stillLoaded = state.posts.filter((p) => !live.some((l) => l.id === p.id));
  state = { posts: mergePosts(live, stillLoaded), cursor: boundaryFor(mergePosts(live, stillLoaded), false) };
  assert.equal(state.posts.length, 21);

  const seenQueries = [];
  // keep loading until the list ends
  for (let i = 0; i < 10 && state.cursor; i++) {
    seenQueries.push(`${state.cursor.created},${state.cursor.id}`);
    state = loadOlder(grown, state).state;
  }

  const final = ids(state);
  assert.equal(new Set(final).size, final.length, "no duplicates across every page");
  assert.equal(final.length, 41, "every one of the 41 posts was reachable");
  assert.deepEqual(
    final,
    grown.all.map((r) => r.id).reverse(),
    "and the whole list is present, newest first, with nothing skipped",
  );
  assert.equal(new Set(seenQueries).size, seenQueries.length, "no page was requested twice");
  assert.equal(state.cursor, null, "pagination stopped only after the real end");
});

test("a live update cannot re-read a page that is already on screen", () => {
  const db = makeDb(rows(30));
  let state = firstPaint(db, db.all);
  state = loadOlder(db, state).state; // 20 loaded, boundary p11
  const cursorBefore = state.cursor.id;
  assert.equal(cursorBefore, "p11");

  // simulate the OLD, buggy rule and show what it would have asked for
  const live = db.live(PAGE); // p30..p21
  const buggyBoundary = pagingCursor(live);
  assert.equal(buggyBoundary.id, "p21", "the live window's oldest row");
  const wouldReRead = db.older(endBoundary(buggyBoundary), PAGE).map((r) => r.id);
  const onScreen = new Set(ids(state));
  assert.ok(
    wouldReRead.every((id) => onScreen.has(id)),
    "the old rule returns only rows already displayed - that is the bug",
  );

  // the fixed rule asks for the merged list's oldest row
  const fixed = boundaryFor(state.posts, false);
  assert.equal(fixed.id, "p11");
  const nextPage = db.older(endBoundary(fixed), PAGE).map((r) => r.id);
  // a snapshot arrives in ASCENDING index order, exactly like Firebase hands it over; the page
  // code sorts it into the feed. What matters is that it is the right ten rows.
  assert.deepEqual(nextPage, ["p01", "p02", "p03", "p04", "p05", "p06", "p07", "p08", "p09", "p10"]);
  assert.ok(
    nextPage.every((id) => !onScreen.has(id)),
    "and none of them was already displayed",
  );
});

/* ---------- page boundaries where every timestamp is identical ---------- */

test("page boundaries are exact when every row shares one timestamp", () => {
  const T = 1000;
  // 25 rows, identical created: only the key can order them
  const sameTime = Array.from({ length: 25 }, (_, i) => ({ id: "k" + String(i + 1).padStart(2, "0"), created: T }));
  const db = makeDb(sameTime);
  let state = firstPaint(db, db.all);

  assert.deepEqual(
    ids(state),
    ["k25", "k24", "k23", "k22", "k21", "k20", "k19", "k18", "k17", "k16"],
    "the newest ten by key, since the timestamp is equal",
  );
  assert.equal(state.cursor.id, "k16");

  const pages = [ids(state)];
  for (let i = 0; i < 5 && state.cursor; i++) {
    state = loadOlder(db, state).state;
    pages.push(ids(state).slice(pages.at(-1).length));
  }

  const final = ids(state);
  assert.equal(final.length, 25, "all 25 reachable even though every created value is equal");
  assert.equal(new Set(final).size, 25, "and no row appears twice at a shared timestamp");
  assert.deepEqual(final, db.all.map((r) => r.id).reverse(), "exact order, nothing skipped");
  assert.equal(state.cursor, null);
});

test("rows sharing a timestamp that straddles a page boundary are split correctly", () => {
  const T = 1000;
  // 12 rows at T, plus newer ones: the boundary lands in the middle of the equal-timestamp run
  const mixed = [
    ...Array.from({ length: 12 }, (_, i) => ({ id: "t" + String(i + 1).padStart(2, "0"), created: T })),
    ...Array.from({ length: 8 }, (_, i) => ({ id: "n" + String(i + 1).padStart(2, "0"), created: T + 100 + i })),
  ];
  const db = makeDb(mixed);
  let state = firstPaint(db, db.all);
  assert.equal(state.posts.length, 10);
  // the boundary is inside the equal-timestamp block
  assert.equal(state.cursor.created, T);

  state = loadOlder(db, state).state;
  state = loadOlder(db, state).state;

  const final = ids(state);
  assert.equal(final.length, 20, "every row reachable across a straddling boundary");
  assert.equal(new Set(final).size, 20, "nothing duplicated when a timestamp straddles a page");
  assert.deepEqual(final, db.all.map((r) => r.id).reverse());
});

test("a duplicate in a live page does not shift the boundary", () => {
  const db = makeDb(rows(20));
  const live = db.live(PAGE);
  const alreadyHave = [{ ...live[0] }]; // the same newest row, stale copy
  const merged = mergePosts(live, alreadyHave);
  assert.equal(merged.length, 10, "the stale copy is folded away");
  assert.equal(boundaryFor(merged, false).id, "p11", "and the boundary is unaffected");
});
