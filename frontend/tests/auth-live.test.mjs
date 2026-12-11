/* Regression test for "after I log in I have to refresh".
 *
 * core.js used to empty its subscriber list after the first answer, so a page that was already open
 * when the user signed in never heard about it: the header stayed on "Guest" until a reload.
 * This runs the real subscriber logic out of the shipped file and asserts every change is delivered.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../assets/core.js", import.meta.url), "utf8");

/* Take the shipped code, not a copy of it: the state block plus watchAuth(). `export` is stripped
   so the snippet can run inside new Function(), with the Firebase wiring left out. */
function loadSubscriber() {
  const start = source.indexOf("let authAnswer = null;");
  const stop = source.indexOf("onAuthStateChanged(", start); // the import is above `start`
  const watchStart = source.indexOf("export function watchAuth");
  const watchStop = source.indexOf("\n}", watchStart) + 2;

  assert.ok(start > -1 && stop > start, "the auth state block must be findable in core.js");
  assert.ok(watchStart > -1 && watchStop > 2, "watchAuth must be findable in core.js");

  const body = (source.slice(start, stop) + "\n" + source.slice(watchStart, watchStop)).replace(
    "export function watchAuth",
    "function watchAuth",
  );

  const factory = new Function(
    "report",
    "auth",
    "window",
    body + "\nreturn { settleAuth, watchAuth };",
  );
  const sessionCalls = [];
  /* mirrors the Firebase instance: it holds currentUser before it notifies anyone */
  const auth = { currentUser: null };
  const api = factory(() => {}, auth, {
    GNSession: { setAuth: (state) => sessionCalls.push(state) },
  });
  return { api, auth, sessionCalls };
}

test("a page that subscribes once hears about every later sign-in and sign-out", () => {
  const { api } = loadSubscriber();
  const seen = [];
  api.watchAuth((user) => seen.push(user ? "user:" + user.uid : "guest"));

  api.settleAuth("guest", null); // first answer: a guest
  api.settleAuth("signed-in", { uid: "uid-A" }); // signed in on the page itself, no reload
  api.settleAuth("guest", null); // signed out again

  assert.deepEqual(seen, ["guest", "user:uid-A", "guest"], "every change must reach the page");
});

test("a late subscriber is told the answer that already arrived", () => {
  const { api, auth } = loadSubscriber();
  const user = { uid: "uid-A" };
  auth.currentUser = user; // Firebase sets this before it notifies
  api.settleAuth("signed-in", user);
  const seen = [];
  api.watchAuth((user) => seen.push(user && user.uid));
  assert.deepEqual(seen, ["uid-A"], "a subscriber added after the fact must still be told");
});

test("switching to a different account is delivered, not swallowed", () => {
  const { api } = loadSubscriber();
  const seen = [];
  api.watchAuth((user) => seen.push(user ? user.uid : "guest"));
  api.settleAuth("signed-in", { uid: "uid-A" });
  api.settleAuth("signed-in", { uid: "uid-B" });
  assert.deepEqual(seen, ["uid-A", "uid-B"], "a different user is a real change");
});

test("the same answer twice does not re-render the page", () => {
  const { api } = loadSubscriber();
  let renders = 0;
  api.watchAuth(() => renders++);
  api.settleAuth("signed-in", { uid: "uid-A" });
  api.settleAuth("signed-in", { uid: "uid-A" });
  api.settleAuth("signed-in", { uid: "uid-A" });
  assert.equal(renders, 1, "repeating the same answer must not redraw");
});

test("session.js keeps its listeners instead of dropping them", () => {
  const session = readFileSync(new URL("../assets/session.js", import.meta.url), "utf8");
  assert.doesNotMatch(session, /waiting\.length = 0/, "waiting must never be emptied");
  assert.match(session, /var list = waiting;/, "setAuth must notify the live list");
});
