/* Tab-resume behaviour and the timeout helper.

   The bug these cover: after a phone sleeps or a tab is backgrounded, the Realtime Database socket
   dies while nothing is listening, `.info/connected` can keep saying "true", and no page reacted to
   the tab becoming visible again - so the site showed frozen content until a manual reload.

   What is unit-tested here is the decision logic and the helper. The probe itself needs a real
   socket, so for that (and for the page wiring) the source is asserted: the exact call, in the
   exact file - which is the same guard style the rest of config.test.mjs uses.
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { withTimeout, resumePlan, RESUME } from "../assets/utils.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => readFileSync(join(root, "assets", f), "utf8");

/* firebase-database.rules.json belongs to the backend, which may or may not sit next to this
   frontend copy (this file used to require `../backend` and threw ENOENT when the frontend was
   checked out or extracted on its own). Same assertion, found in either layout: inside the
   repository, or next to it. */
function rulesFile() {
  const candidates = [
    join(root, "..", "backend", "firebase-database.rules.json"),
    join(root, "backend", "firebase-database.rules.json"),
  ];
  for (const file of candidates) if (existsSync(file)) return file;
  throw new Error(
    "firebase-database.rules.json not found; looked in: " + candidates.join(", "),
  );
}

/* ---------- withTimeout ---------- */

test("withTimeout resolves with the value when the promise is in time", async () => {
  assert.equal(await withTimeout(Promise.resolve("fresh"), 50, "too slow"), "fresh");
});

test("withTimeout rejects with the given message after the deadline", async () => {
  const stuck = new Promise(() => {}); // never settles: a dead socket
  const started = Date.now();
  await assert.rejects(withTimeout(stuck, 40, "The database did not answer."), {
    message: "The database did not answer.",
  });
  assert.ok(Date.now() - started >= 35, "it waited for the deadline instead of failing at once");
});

test("withTimeout passes a rejection through unchanged", async () => {
  await assert.rejects(
    withTimeout(Promise.reject(new Error("permission denied")), 50, "too slow"),
    { message: "permission denied" },
    "a real error must not be replaced by the timeout text",
  );
});

test("withTimeout never leaves a timer behind, and a late answer is ignored", async () => {
  // the promise settles after the deadline: resolving it again must not throw or re-resolve
  let lateResolve;
  const late = new Promise((resolve) => {
    lateResolve = resolve;
  });
  await assert.rejects(withTimeout(late, 20, "timeout"), { message: "timeout" });
  lateResolve("ignored"); // if the timer had not been cleared this would keep the process alive
  assert.equal(await withTimeout("plain value", 50, "timeout"), "plain value");
});

/* ---------- resumePlan: the "should we refresh after resume?" decision ---------- */

test("a quick tab switch neither probes nor refetches", () => {
  assert.deepEqual(resumePlan({ hiddenMs: 3000, healthy: true }), {
    probe: false,
    refetch: false,
    refresh: false,
  });
});

test("hidden for 15s or more is worth a probe, but not a refetch on its own", () => {
  const plan = resumePlan({ hiddenMs: 15000, healthy: true });
  assert.equal(plan.probe, true);
  assert.equal(plan.refetch, false, "15s of staleness does not justify throwing the page away");
  assert.equal(plan.refresh, false);
});

test("hidden for a minute means the on-screen data is stale", () => {
  const plan = resumePlan({ hiddenMs: 60000, healthy: true });
  assert.equal(plan.probe, true);
  assert.equal(plan.refetch, true);
});

test("an unhealthy socket refetches even after a short absence", () => {
  const plan = resumePlan({ hiddenMs: 2000, healthy: false });
  assert.equal(plan.refetch, true, ".info/connected said up, the probe said it was lying");
  assert.equal(plan.probe, false, "a short absence does not need the probe to authorise a refetch");
});

test("hidden for ten minutes also refreshes the login token", () => {
  assert.equal(resumePlan({ hiddenMs: 600000, healthy: true }).refresh, true);
  assert.equal(resumePlan({ hiddenMs: 599000, healthy: true }).refresh, false);
});

test("a bfcache restore (never hidden) is judged on the socket alone", () => {
  assert.equal(resumePlan({ hiddenMs: 0, healthy: true }).refetch, false);
  assert.equal(resumePlan({ hiddenMs: 0, healthy: false }).refetch, true);
});

test("the thresholds the code uses are the ones these tests assume", () => {
  assert.equal(RESUME.hiddenMsBeforeProbe, 15000);
  assert.equal(RESUME.hiddenMsBeforeRefetch, 60000);
  assert.equal(RESUME.hiddenMsBeforeTokenRefresh, 600000);
  assert.equal(RESUME.debounceMs, 2000);
});

/* ---------- core.js: the probe, the debounce, the token ---------- */

test("core.js probes with real data, not a .info path and not the SDK's opinion", () => {
  const core = read("core.js");
  assert.match(
    core,
    /get\(query\(ref\(db, "posts"\), limitToLast\(1\)\)\)/,
    "the probe must read a path the SERVER answers: .info reads can be served without the server",
  );
  assert.doesNotMatch(
    core,
    /ref\(db, "\.info\/serverTimeOffset"\)/,
    "a .info path is answered from the SDK's own estimate - it cannot prove the socket is alive",
  );
  assert.match(core, /PROBE_TIMEOUT_MS = 4000/, "the probe must give up after 4s");
  assert.match(core, /withTimeout\(/, "the probe must go through withTimeout");
});

test("the probe target is readable by anyone, so a guest resume works too", () => {
  /* `posts` is world-readable in firebase-database.rules.json (".read": true) and created is
     indexed, so limitToLast(1) is the same cheap query the feed already makes. If that ever
     changed, the probe would time out for guests and every resume would rebuild the socket. */
  const rules = JSON.parse(readFileSync(rulesFile(), "utf8"));
  assert.equal(rules.rules.posts[".read"], true, "the probe path must stay publicly readable");
  assert.ok(rules.rules.posts[".indexOn"].includes("created"), "limitToLast needs the index");
});

test("hiddenFor uses the wall clock, so a sleeping device is counted", () => {
  const core = read("core.js");
  assert.match(core, /function nowMs\(\) \{\s*\n\s*return Date\.now\(\);/, "Date.now()");
  // the code (not the comment above it) must not use a sleeping clock
  const code = core.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(code, /performance\.now\(\)/, "performance.now() stops while the device sleeps");
});

test("a failed probe rebuilds the socket before anybody is told", () => {
  const core = read("core.js");
  /* Fix 14: the rebuild is AWAITED, not fired and forgotten. Fire-and-forget let the retry probe
     run against a socket that was still offline, which could only fail and start a second rebuild. */
  assert.match(
    core,
    /catch \(e\) \{[\s\S]{0,600}?await reconnectDatabase\(\);/,
    "a probe that fails must await reconnectDatabase() (goOffline -> goOnline)",
  );
  assert.match(core, /export function checkConnection\(\)/);
  assert.match(core, /export function onTabResumed\(fn\)/);
});

test("resume is triggered by visibility, bfcache and online, and debounced", () => {
  const core = read("core.js");
  assert.match(core, /addEventListener\("visibilitychange"/);
  assert.match(core, /document\.visibilityState === "visible"/);
  assert.match(core, /persisted === true/, "a bfcache restore must count as a resume");
  assert.match(core, /addEventListener\("online"/);
  /* Fix 14: `resume`, `freeze`, `pagehide` and `focus` joined the list (see the behavioural
     lifecycle tests). The debounce is now part of a three-rule gate. */
  assert.match(core, /addEventListener\("resume"/, "a frozen tab is woken by `resume`");
  assert.match(core, /addEventListener\("freeze"/);
  assert.match(
    core,
    /waited < RESUME\.debounceMs && !lastUnhealthy && justRecovered\) return/,
    "returning to a tab fires several events: one probe, not three",
  );
});

test("a probe that fails turns a 20s absence into a refetch", () => {
  /* 20s is past the probe threshold but under the refetch threshold, so the clock alone says "no
     refetch". The probe says the socket is dead, and THAT must win: a dead probe means whatever is
     on screen was read through a socket that was not answering. */
  const plan = resumePlan({ hiddenMs: 20000, healthy: true });
  assert.equal(plan.probe, true);
  assert.equal(plan.refetch, false, "the clock alone would not ask for a refetch here");
  const healthy = false;
  const applied = { ...plan, healthy, refetch: plan.refetch || !healthy };
  assert.equal(applied.refetch, true, "a failed probe must always refetch");
  const core = read("core.js");
  assert.match(
    core,
    /const applied = \{ \.\.\.plan, healthy, refetch: plan\.refetch \|\| !healthy \};/,
    "runResume must OR the probe result into refetch",
  );
});

test("a 3s hide probes nothing and shows no banner", () => {
  const core = read("core.js");
  assert.match(
    core,
    /if \(plan\.probe \|\| wasDown\) \{\s*\n\s*healthy = await probeWithStatus\(\);/,
    "the probe (and its Reconnecting… line) must be skipped for a short absence",
  );
  assert.match(
    core,
    /\} else \{\s*\n\s*clearStatus\(\);/,
    "and nothing may be left on screen from an earlier resume",
  );
  const plan = resumePlan({ hiddenMs: 3000, healthy: true });
  assert.equal(plan.probe, false, "3s is under hiddenMsBeforeProbe");
  assert.equal(plan.refetch, false);
});

test("pages are told only AFTER the probe has answered", () => {
  const core = read("core.js");
  assert.match(
    core,
    /if \(plan\.probe \|\| wasDown\) \{[\s\S]{0,900}?const applied = [\s\S]{0,200}?for \(const fn of resumeHandlers\.slice\(\)\)/,
    "notifying a page before the socket is known to work is the bug this replaces",
  );
});

test("the login token is refreshed only after ten minutes, and never by signing out", () => {
  const core = read("core.js");
  assert.match(core, /getIdToken\(true\)/);
  assert.doesNotMatch(core, /signOut\(/, "a resume must never end the session");
  assert.match(core, /if \(plan\.refresh\) refreshLoginToken\(\);/);
});

test("the probe tells the user what is happening, and offers a way out", () => {
  const core = read("core.js");
  assert.match(core, /sayStatus\("Reconnecting…"\)/, "a non-blocking status line while probing");
  assert.match(core, /offerReload\(\)/, "after the second failure the user gets a Reload");
  assert.match(core, /data-gn-action="reload"/);
  assert.match(core, /getElementById\("netStatus"\)/, "it reuses the banner every page already has");
});

/* ---------- every page reacts to a resume ---------- */

test("home re-asks for the feed on a resume, keeping what is on screen", () => {
  const home = read("home.js");
  assert.match(home, /onTabResumed\(\(plan\) => \{/);
  assert.match(home, /if \(!plan \|\| plan\.refetch\) startNewestListener\(true\)/);
  assert.match(home, /function startNewestListener\(keep = false\)/);
  assert.match(home, /keeping = keep === true && posts\.length > 0/);
  assert.match(home, /renderProfile\(\);[\s\S]{0,80}loadDealerStatus\(\);/, "and refreshes the rest");
});

test("the older-page read has a deadline, so the button cannot stay stuck", () => {
  const home = read("home.js");
  assert.match(
    home,
    /withTimeout\(\s*get\(olderQuery\(endBoundary\(cursor\), PAGE_SIZE\)\),\s*10000,/,
    "loadOlderPage must bound its read",
  );
  assert.match(
    home,
    /finally \{\s*loadingOlder = false;/,
    "and the flag must be cleared whatever happens",
  );
});

test("each page re-runs its own load function on a resume", () => {
  /* Fix 14: the resume keeps the inbox on screen while it re-asks (loadInbox(true)). */
  assert.match(read("messages.js"), /onTabResumed\([\s\S]{0,300}?loadInbox\(true\)/);
  assert.match(
    read("messages.js"),
    /subscribeThread\(current\.id, true\)/,
    "the open conversation listener must be re-subscribed, keeping what is on screen",
  );
  assert.match(read("group-buys.js"), /onTabResumed\([\s\S]{0,500}?startNewestListener\(true\)/);
  assert.match(read("group-buys.js"), /onTabResumed\([\s\S]{0,700}?loadMembership\(\)/);
  assert.match(read("dealer-page.js"), /onTabResumed\([\s\S]{0,300}?loadStatus\(\)/);
  assert.match(read("admin.js"), /onTabResumed\([\s\S]{0,80}?loadAll\(\)/);
  assert.match(read("index.js"), /onTabResumed\(/);
});

test("a half-typed reply survives a resume", () => {
  /* The resume must not reopen the chat: openChat() does `input.value = ""`, clears
     loadedMessages and re-renders from scratch, which would eat a draft and jump the scroll. */
  const messages = read("messages.js");
  const code = messages.replace(/\/\*[\s\S]*?\*\//g, ""); // the comment is allowed to mention it
  assert.doesNotMatch(
    code,
    /onTabResumed\([\s\S]{0,400}?openChat\(/,
    "the resume handler must not reopen the conversation",
  );
  assert.match(
    messages,
    /function subscribeThread\(chatId, keep = false\)/,
    "the thread listener must be re-makeable on its own without reopening the chat",
  );
  const start = messages.indexOf("onTabResumed((plan) =>");
  let depth = 0,
    end = start;
  for (let i = messages.indexOf("{", start); i < messages.length; i++) {
    if (messages[i] === "{") depth++;
    else if (messages[i] === "}") {
      depth--;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  const body = messages.slice(start, end);
  assert.match(body, /subscribeThread\(current\.id, true\)/, "only the listener is replaced");
  assert.doesNotMatch(body, /input\.value\s*=/, "the draft must not be cleared");
  assert.doesNotMatch(body, /loadedMessages\s*=\s*\[\]/, "the loaded messages must not be dropped");
  assert.match(body, /thread\.scrollTop/, "and the scroll position is carried over");
  assert.match(body, /if \(!plan \|\| !plan\.refetch\) return;/, "and only when data is stale");
});

test("every page head preconnects to the SDK host", () => {
  for (const page of [
    "index.html",
    "home.html",
    "post.html",
    "messages.html",
    "group-buys.html",
    "dealer.html",
    "admin.html",
  ]) {
    const html = readFileSync(join(root, page), "utf8");
    assert.match(
      html,
      /<link rel="preconnect" href="https:\/\/www\.gstatic\.com"/,
      page + " must preconnect to www.gstatic.com",
    );
  }
});

/* ---------- edge cases of the two pure helpers ---------- */

test("withTimeout with a zero or missing deadline still behaves", async () => {
  await assert.rejects(withTimeout(new Promise(() => {}), 0, "now"), { message: "now" });
  assert.equal(await withTimeout(Promise.resolve("v"), 0, "now"), "v", "a zero deadline still yields the value if it is already resolved");
});

test("withTimeout accepts a non-promise value (the caller may already know the answer)", async () => {
  assert.equal(await withTimeout(42, 25, "timeout"), 42);
  assert.equal(await withTimeout(null, 25, "timeout"), null);
});

test("withTimeout's default message names the deadline", async () => {
  await assert.rejects(withTimeout(new Promise(() => {}), 2000), {
    message: "That took longer than 2s.",
  });
});

test("resumePlan has no gaps: every threshold boundary is exact", () => {
  for (const [ms, probe, refetch, refresh] of [
    [14999, false, false, false],
    [15000, true, false, false],
    [59999, true, false, false],
    [60000, true, true, false],
    [599999, true, true, false],
    [600000, true, true, true],
  ]) {
    assert.deepEqual(resumePlan({ hiddenMs: ms, healthy: true }), { probe, refetch, refresh }, `${ms}ms`);
  }
});

test("resumePlan tolerates junk input instead of throwing", () => {
  for (const bad of [undefined, {}, { hiddenMs: null }, { hiddenMs: "abc" }, { hiddenMs: -5 }]) {
    const plan = resumePlan(bad);
    assert.equal(plan.probe, false, JSON.stringify(bad));
    assert.equal(plan.refresh, false);
  }
  /* healthy is compared with `=== false`, so an unknown health value must NOT be read as unhealthy:
     a resume must not tell a page to refetch on a technicality. */
  assert.equal(resumePlan({ hiddenMs: 3000, healthy: undefined }).refetch, false);
});

test("a banner with any text makes room for itself, so it cannot cover the page", () => {
  /* offline.js only reserved space for its OWN notice (html[data-net="offline"]), so the resume
     message - and a socket-down message from session.js - sat on top of the header. The rule is
     now keyed off the text, whatever wrote it, at the same 38px so nothing jumps. */
  const a11y = readFileSync(join(root, "assets", "a11y.css"), "utf8");
  assert.match(a11y, /body:has\(> \.net-banner:not\(:empty\)\) \{\s*\n\s*padding-top: 38px;/);
  assert.match(
    a11y,
    /html\[data-net="offline"\] body \{\s*\n\s*padding-top: 38px;/,
    "the offline case keeps its rule, and the two use the same height",
  );
  assert.doesNotMatch(
    a11y,
    /\.net-banner \{[^}]*position: static/,
    "the banner stays fixed; the page makes room instead of the banner moving",
  );
});
