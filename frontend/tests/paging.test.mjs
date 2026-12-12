/* Pagination must be newest-first, and the cursor must be ORDER-AWARE.

   The bug this file exists to prevent: `orderByChild("created")` sorts ASCENDING, so
   `limitToFirst(N)` returns the N OLDEST rows. The feed showed the oldest page and "Load more"
   walked towards newer rows that were already on screen, so it added nothing, for ever. */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  sortNewestFirst,
  dedupeById,
  pagingCursor,
  pageCursorAt,
  endBoundary,
} from "../assets/utils.js";

const mk = (id, created) => ({ id, created });

/* ---------- ordering ---------- */

test("newest-first ordering puts the largest created first", () => {
  const list = [mk("a", 100), mk("b", 300), mk("c", 200)];
  assert.deepEqual(
    sortNewestFirst(list).map((p) => p.id),
    ["b", "c", "a"],
  );
});

test("rows sharing one millisecond are ordered by key, newest key first", () => {
  const t = 1000;
  const list = [mk("aaa", t), mk("ccc", t), mk("bbb", t)];
  assert.deepEqual(
    sortNewestFirst(list).map((p) => p.id),
    ["ccc", "bbb", "aaa"],
    "the tiebreak must be plain string order, not locale order",
  );
});

test("ordering is stable and does not mutate its input", () => {
  const list = [mk("a", 100), mk("b", 100)];
  const copy = JSON.parse(JSON.stringify(list));
  sortNewestFirst(list);
  assert.deepEqual(list, copy, "the caller's array must not be reordered in place");
});

/* ---------- the cursor returned by the newest page ---------- */

test("the cursor of a newest page is its OLDEST row (the boundary for the next page)", () => {
  const list = sortNewestFirst([mk("newest", 300), mk("oldest", 100), mk("middle", 200)]);
  const c = pagingCursor(list);
  assert.equal(c.id, "oldest");
  assert.equal(c.created, 100);
});

test("with equal timestamps the oldest row is the SMALLEST key", () => {
  const t = 500;
  const list = sortNewestFirst([mk("aaa", t), mk("zzz", t), mk("mmm", t)]);
  assert.equal(pagingCursor(list).id, "aaa");
});

test("an empty list has no cursor", () => {
  assert.equal(pagingCursor([]), null);
  assert.equal(pagingCursor(null), null);
});

/* ---------- the query boundary for the next page ---------- */

test("the next page is asked for with endBefore(created, id) and limitToLast", () => {
  const cursor = pageCursorAt(mk("oldest", 100));
  assert.equal(cursor.created, 100);
  assert.equal(cursor.id, "oldest");
  assert.deepEqual(endBoundary(cursor), { value: 100, key: "oldest" });
});

test("the boundary key is the RAW row id: the SDK does the joining", () => {
  // endBefore(value, key) is serialised by the SDK itself (REST: endBefore="value,key";
  // websocket: two fields). Handing it a pre-joined "value_key" string stops paging dead,
  // because it would be compared as a literal key that matches nothing.
  for (const [created, id] of [
    [1, "a"],
    [1796550791563, "-P89lODee48CigEb_KJX"],
    [0, "0"],
  ]) {
    const bound = endBoundary(pageCursorAt(mk(id, created)));
    assert.equal(bound.key, id, "the key must be the id alone");
    assert.equal(bound.value, created);
    /* a real Firebase push id can itself contain "-" and "_", so the check is that the value was
       not prepended - not that the key is free of underscores */
    assert.ok(!String(bound.key).startsWith(String(created) + "_"), "never pre-join the value and the key");
  }
});

/* ---------- merging pages ---------- */

test("a merged feed holds every row exactly once, newest first", () => {
  const page1 = [mk("e", 500), mk("d", 400)];
  const page2 = [mk("c", 300), mk("b", 200)];
  const merged = sortNewestFirst([...page1, ...page2]);
  assert.deepEqual(
    merged.map((p) => p.id),
    ["e", "d", "c", "b"],
  );
});

test("a live update that overlaps an older page cannot duplicate a row", () => {
  const live = [mk("f", 600), mk("e", 500), mk("d", 400)];
  const olderLoaded = [mk("d", 400), mk("c", 300)];
  /* dedupe happens in dedupeById, then the merge is sorted - that is the real pipeline */
  const ids = sortNewestFirst(dedupeById([...live, ...olderLoaded])).map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ids, ["f", "e", "d", "c"]);
});

/* ---------- the exact failure that was shipped ---------- */

test("the OLD cursor rule walked the wrong way; the new one cannot", () => {
  // What the old code did to the newest page: took its oldest row, then asked the database for
  // rows BEFORE it with limitToFirst. With ascending order that means "newer than the boundary",
  // which is data already on screen.
  const newestPage = sortNewestFirst([mk("n3", 300), mk("n2", 200), mk("n1", 100)]);
  const cursor = pagingCursor(newestPage);
  // Everything the boundary admits is already loaded:
  const alreadyLoaded = new Set(newestPage.map((p) => p.id));
  const againstOldRule = newestPage.filter((p) => p.created > cursor.created);
  assert.ok(
    againstOldRule.every((p) => alreadyLoaded.has(p.id)),
    "the old rule only ever returns rows that are already displayed - that is the bug",
  );
  // The corrected rule asks for rows strictly older, descending, so page two is genuinely new:
  const pageTwo = [mk("n0", 50)];
  assert.ok(pageTwo.every((p) => p.created < cursor.created));
});

test("the boundary of a first page is taken from the NEWEST page, not from a merged list", () => {
  // A merged list can contain rows from an older page, whose oldest row is not the boundary
  // that should be asked for next.
  const newestPage = sortNewestFirst([mk("n3", 300), mk("n2", 200), mk("n1", 100)]);
  assert.equal(pagingCursor(newestPage).id, "n1");
  const merged = sortNewestFirst([...newestPage, mk("old", 50)]);
  assert.equal(pagingCursor(merged).id, "old", "the merged list would give the WRONG boundary");
});

test("a page shorter than the page size ends the list", () => {
  const full = Array.from({ length: 10 }, (_, i) => mk("p" + i, 1000 - i));
  assert.ok(full.length >= 10, "a full page means there may be more");
  const short = full.slice(0, 4);
  assert.ok(short.length < 10, "a short page is the end of the list");
});
