/* Resume behaviour tests: Firebase owns reconnecting; page code refreshes stale visible data. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { withTimeout, resumePlan, RESUME } from "../assets/utils.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (name) => readFileSync(join(root, "assets", name), "utf8");

test("withTimeout returns values and preserves original failures", async () => {
  assert.equal(await withTimeout(Promise.resolve("ok"), 100, "timeout"), "ok");
  await assert.rejects(withTimeout(Promise.reject(new Error("offline")), 100, "timeout"), {
    message: "offline",
  });
});

test("withTimeout bounds a request that never settles", async () => {
  await assert.rejects(withTimeout(new Promise(() => {}), 20, "timed out"), {
    message: "timed out",
  });
});

test("a short tab switch keeps the current data", () => {
  assert.deepEqual(resumePlan({ hiddenMs: 3000, healthy: true }), { refetch: false });
});

test("a long absence refreshes stale page data", () => {
  assert.deepEqual(resumePlan({ hiddenMs: 60000, healthy: true }), { refetch: true });
});

test("an offline or disconnected SDK state always refreshes page data", () => {
  assert.deepEqual(resumePlan({ hiddenMs: 1000, healthy: false }), { refetch: true });
});

test("the resume plan contains no custom socket probe or token refresh", () => {
  assert.deepEqual(Object.keys(RESUME).sort(), [
    "debounceMs",
    "hiddenMsBeforeRefetch",
    "restoreTrustMs",
  ]);
  assert.deepEqual(resumePlan({ hiddenMs: 600000, healthy: true }), { refetch: true });
});

test("Firebase's live connection listener is the only socket health signal", () => {
  const core = read("core.js");
  assert.match(core, /ref\(db, "\.info\/connected"\)/);
  assert.match(core, /export const connectionState =/);
  const code = core.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(code, /goOffline|goOnline|reconnectDatabase/);
  assert.doesNotMatch(core, /fetch\(\x60\$\{firebaseConfig\.databaseURL\}\/posts\.json/);
});

test("tab lifecycle events are observed once and debounced", () => {
  const core = read("core.js");
  for (const event of ['"visibilitychange"', '"freeze"', '"resume"', '"pagehide"'])
    assert.ok(core.includes(`addEventListener(${event}`), `missing document event ${event}`);
  for (const event of ['"pageshow"', '"online"', '"focus"'])
    assert.ok(core.includes(`addEventListener(${event}`), `missing window event ${event}`);
  assert.match(core, /waited < RESUME\.debounceMs/);
});

test("page modules refresh only their own data after a meaningful resume", () => {
  assert.match(read("home.js"), /onTabResumed\(\(plan\) =>/);
  assert.match(read("messages.js"), /onTabResumed\([\s\S]{0,300}?loadInbox\(true\)/);
  assert.match(read("group-buys.js"), /onTabResumed\([\s\S]{0,500}?startNewestListener\(true\)/);
  assert.match(read("dealer-page.js"), /onTabResumed\([\s\S]{0,300}?loadStatus\(\)/);
  assert.match(read("admin.js"), /onTabResumed\([\s\S]{0,80}?loadAll\(\)/);
});

test("a resumed conversation preserves its draft and scroll position", () => {
  const messages = read("messages.js");
  const start = messages.indexOf("onTabResumed((plan) =>");
  const body = messages.slice(start, start + 2600);
  assert.match(body, /subscribeThread\(current\.id, true\)/);
  assert.doesNotMatch(body, /input\.value\s*=/);
  assert.match(body, /thread\.scrollTop/);
});

test("the boot error UI offers a normal reload, not a forced socket rebuild", () => {
  const session = read("session.js");
  assert.match(session, /Reload the page/);
  assert.doesNotMatch(session, /GNReconnect|Reconnect to the database/);
});

test("the app does not run a periodic loading watchdog", () => {
  const session = read("session.js");
  const code = session.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(code, /autoHeal|hard-reload|stuck-loader/);
  assert.doesNotMatch(code, /setInterval\([^)]*(?:boot|load|stuck)/i);
});
