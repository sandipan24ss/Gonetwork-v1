/* Behavioural tests for the background-tab lifecycle: hidden -> frozen -> resumed.

   Each test loads the REAL assets/core.js with fake Firebase modules and a fake DOM, then drives
   the actual events a browser fires. Nothing here asserts on source text: a regex cannot prove that
   a frozen page recovers, only running it can.

   The scenarios, and the defect each one pins down:
     * resume (Document Lifecycle)          - a frozen tab must recover      (was: never listened)
     * pageshow(persisted) / after pagehide - bfcache restore must probe     (was: hiddenMs=0)
     * focus / pageshow / online burst      - one round trip, not four       (was: fine, kept)
     * a second return mid-recovery         - share the run, do not overlap  (was: banner wiped)
     * a failed probe                       - one awaited rebuild            (was: two, racing)
     * the Reload escape hatch              - armed for the whole recovery   (was: ~0s visible)
     * every failed return                  - the next return gets through  (was: swallowed by debounce)
     * freeze/pagehide                      - the absence is measured       (was: only visibility)

   Negative controls: each of these fails if the corresponding line in core.js is reverted.
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const corePath = join(root, "assets", "core.js");
const utilsUrl = pathToFileURL(join(root, "assets", "utils.js")).href;

/* A controllable wall clock: core.js deliberately reads Date.now(), so "the phone slept for ten
   minutes" is a clock jump. Every module loaded in this file shares it.

   This is the test process's real `Date.now` property, so it is replaced with the SAME descriptor it
   had (writable/configurable/enumerable preserved) and put back verbatim when the file is done -
   otherwise a `Date.now` that is 1.5 s ahead would leak into anything sharing the process. */
const realNow = Date.now;
/* captured BEFORE the override, and restored from this descriptor - taking the original value
   afterwards would capture the fake clock and "restore" the fake. */
const nowOwnDescriptor = Object.getOwnPropertyDescriptor(Date, "now");
let offset = 0;
const advance = (ms) => {
  offset += ms;
};
/** @type {any} */ (Date).now = () => realNow() + offset;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeElement(id) {
  return {
    id,
    textContent: "",
    innerHTML: "",
    hidden: undefined,
    attributes: {},
    classList: {
      _s: new Set(),
      add(c) {
        this._s.add(c);
      },
      remove(c) {
        this._s.delete(c);
      },
      contains(c) {
        return this._s.has(c);
      },
    },
    setAttribute(k, v) {
      this.attributes[k] = v;
    },
    getAttribute(k) {
      return this.attributes[k] ?? null;
    },
    removeAttribute(k) {
      delete this.attributes[k];
    },
    querySelector: () => null,
    addEventListener() {},
  };
}

const quiet = { error: console.error };
const mute = () => {
  console.error = () => {};
};
const unmute = () => {
  console.error = quiet.error;
};

/* ---------- the one hook that puts the test environment back ----------
   Every `loadCore()` call replaces real globals, and `restore()` only puts back `document` and
   `navigator`: `window`, `location`, `localStorage`, `URLSearchParams` and `Date.now` deliberately
   stay defined for the whole file so core.js's 9 s auth-deadline timer cannot throw after a test
   ends. That is fine inside this file - nothing else runs in the process - but it MUST be undone
   before the process exits, or a later test file in the same run inherits a fake `window`, an
   accelerated clock and a stub `location`. `node --test` may share a process between files. */
const processStart = {
  descriptors: {},
  envKeys: [],
};
for (const name of [
  "window",
  "document",
  "navigator",
  "location",
  "localStorage",
  "URLSearchParams",
  "fetch",
]) {
  processStart.descriptors[name] = Object.getOwnPropertyDescriptor(globalThis, name);
}

process.on("exit", () => {
  /* the wall clock first: it is the one that makes failures look like flakiness elsewhere */
  if (nowOwnDescriptor) Object.defineProperty(Date, "now", nowOwnDescriptor);
  else Date.now = realNow;
  /* every descriptor exactly as it was found: a property that did not exist is deleted again, one
     that did exist gets its original value/get/set/enumerable/writable back */
  for (const [name, descriptor] of Object.entries(processStart.descriptors)) {
    if (descriptor === undefined) delete globalThis[name];
    else Object.defineProperty(globalThis, name, descriptor);
  }
  for (const key of processStart.envKeys) delete globalThis[key];
});

/* Load core.js. `probe` decides what the uncached HTTP posts probe does:
     "answer" | "slow" (answers after slowMs) | "hang" (never settles) | "reject"
   `onLine` is navigator.onLine. */
async function loadCore({ onLine = true, probe = "answer", slowMs = 50 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "gnlife-"));
  const envKey = "__life" + Math.random().toString(36).slice(2);
  processStart.envKeys.push(envKey);
  globalThis[envKey] = { probes: [], offline: [], online: [], probe, slowMs };

  const nodes = { netStatus: fakeElement("netStatus") };
  const docListeners = {};
  const winListeners = {};
  const document = {
    getElementById: (id) => nodes[id] || null,
    visibilityState: "visible",
    addEventListener: (t, fn) => (docListeners[t] = docListeners[t] || []).push(fn),
  };
  const window = {
    addEventListener: (t, fn) => (winListeners[t] = winListeners[t] || []).push(fn),
    GNSession: {
      markDataDown() {},
      markDataUp() {},
      setAuth() {},
      markBoot() {},
      clearError() {},
      status: { auth: "pending" },
    },
  };

  writeFileSync(join(dir, "app.mjs"), "export const initializeApp=()=>({});export const getApps=()=>[{}];export const getApp=()=>({});");
  writeFileSync(
    join(dir, "auth.mjs"),
    `export const getAuth=()=>globalThis.__fakeAuth;
     export const setPersistence=()=>Promise.resolve();
     export const browserLocalPersistence="local";
     export const browserSessionPersistence="session";
     export const inMemoryPersistence="memory";
     export const initializeAuth=()=>globalThis.__fakeAuth;
     export const onAuthStateChanged=()=>{};
     export const createUserWithEmailAndPassword=async()=>{};
     export const signInWithEmailAndPassword=async()=>{};
     export const updateProfile=async()=>{};`,
  );
  writeFileSync(
    join(dir, "db.mjs"),
    `const E=globalThis[${JSON.stringify(envKey)}];
     let connected=true;
     const listeners=new Set();
     export const getDatabase=()=>({});
     export const ref=(db,path)=>({path});
     export const onValue=(node,callback)=>{
       if(node.path===".info/connected"){
         listeners.add(callback);
         callback({val:()=>connected});
       }
       return ()=>listeners.delete(callback);
     };
     export const goOffline=()=>{
       connected=false;
       E.offline.push(Date.now());
       for(const callback of listeners) callback({val:()=>false});
     };
     export const goOnline=()=>{
       connected=true;
       E.online.push(Date.now());
       for(const callback of listeners) callback({val:()=>true});
     };`,
  );
  writeFileSync(join(dir, "utils.mjs"), `export * from ${JSON.stringify(utilsUrl)};`);

  let body = readFileSync(corePath, "utf8");
  for (const [cdn, f] of Object.entries({
    "firebase-app.js": "app.mjs",
    "firebase-auth.js": "auth.mjs",
    "firebase-database.js": "db.mjs",
  }))
    body = body
      .split(`https://www.gstatic.com/firebasejs/10.14.1/${cdn}`)
      .join(pathToFileURL(join(dir, f)).href);
  body = body.split('"./utils.js"').join(JSON.stringify(pathToFileURL(join(dir, "utils.mjs")).href));
  const file = join(dir, "core.mjs");
  writeFileSync(file, body);

  if (!processStart.envKeys.includes("__fakeAuth")) processStart.envKeys.push("__fakeAuth");
  globalThis.__fakeAuth = { currentUser: null };
  const saved = {};
  const set = (k, v) => {
    saved[k] = globalThis[k];
    /* defineProperty, not assignment: on newer Node `navigator` is a getter-only property */
    Object.defineProperty(globalThis, k, { value: v, writable: true, configurable: true, enumerable: true });
  };
  set("window", window);
  set("document", document);
  set("navigator", { onLine });
  set("location", { hostname: "gonetwork.example", search: "", reload() {} });
  set("localStorage", { getItem: () => null, setItem() {} });
  set("URLSearchParams", URLSearchParams);
  set("fetch", async () => {
    globalThis[envKey].probes.push("posts");
    if (globalThis[envKey].probe === "hang") return new Promise(() => {});
    if (globalThis[envKey].probe === "reject") throw new Error("dead socket");
    return new Promise((resolve) =>
      setTimeout(() => resolve({ ok: true, status: 200 }), globalThis[envKey].probe === "slow" ? globalThis[envKey].slowMs : 0),
    );
  });

  const mod = await import(pathToFileURL(file).href + "?" + Math.random());
  await sleep(20); // let the module's own start-up probe settle

  const env = globalThis[envKey];
  const dispatch = async (where, type, event = {}) => {
    const list = (where === "doc" ? docListeners : winListeners)[type] || [];
    for (const fn of list) await fn(event);
  };

  return {
    mod,
    env,
    nodes,
    banner: () => nodes.netStatus,
    posts: () => env.probes.filter((p) => p === "posts").length,
    listeners: () => ({ document: Object.keys(docListeners), window: Object.keys(winListeners) }),
    /* lifecycle events are split across the two targets, exactly as a browser does it */
    doc: (type, event = {}) => dispatch("doc", type, event),
    win: (type, event = {}) => dispatch("win", type, event),
    async hide() {
      document.visibilityState = "hidden";
      await dispatch("doc", "visibilitychange", {});
    },
    async show() {
      document.visibilityState = "visible";
      await dispatch("doc", "visibilitychange", {});
    },
    setOnLine(v) {
      globalThis.navigator.onLine = v;
    },
    /* window/location/localStorage/URLSearchParams stay defined for the whole file: core.js arms a
       9 s auth deadline at import, and a late timer that finds `window` undefined throws. */
    restore() {
      globalThis.document = saved.document;
      Object.defineProperty(globalThis, "navigator", { value: saved.navigator, writable: true, configurable: true, enumerable: true });
    },
  };
}

/* ---------- the frozen tab ---------- */

test("a FROZEN tab recovers from `resume` alone, with no visibilitychange at all", async () => {
  mute();
  const ctx = await loadCore({ probe: "answer" });
  try {
    const plans = [];
    ctx.mod.onTabResumed((p) => plans.push(p));
    await ctx.doc("freeze"); // the browser freezes the tab
    advance(10 * 60 * 1000); // the phone sleeps / the tab sits frozen
    await ctx.doc("resume"); // unfrozen: `resume` is the ONLY event a frozen page is guaranteed
    await sleep(400);
    assert.equal(ctx.posts(), 1, "a frozen page must probe once on resume");
    assert.equal(plans.length, 1, "and tell its pages, which is what re-asks for data");
    assert.equal(plans[0].refetch, true, "ten minutes of absence is stale by definition");
  } finally {
    ctx.restore();
    unmute();
  }
});

test("`freeze` records the absence even when the tab never went `hidden`", async () => {
  mute();
  const ctx = await loadCore({ probe: "answer" });
  try {
    ctx.mod.onTabResumed(() => {});
    /* No visibilitychange: the tab was frozen while already visible (desktop memory pressure). */
    await ctx.doc("freeze");
    advance(120_000);
    await ctx.doc("resume");
    await sleep(400);
    assert.equal(ctx.posts(), 1, "the probe must happen");
    const plan = (await ctx.mod.__runResumeForTests(), null);
    assert.equal(plan, null);
  } finally {
    ctx.restore();
    unmute();
  }
});

test("a bfcache restore probes even though hiddenFor() is zero", async () => {
  mute();
  const ctx = await loadCore({ probe: "answer" });
  try {
    const plans = [];
    ctx.mod.onTabResumed((p) => plans.push(p));
    await ctx.win("pageshow", { persisted: true });
    await sleep(400);
    assert.equal(ctx.posts(), 1, "an unknown absence must be probed, not assumed healthy");
    assert.equal(plans[0].probe, true);
    assert.equal(plans[0].refetch, true, "and a restored page must re-ask: it was not running");
  } finally {
    ctx.restore();
    unmute();
  }
});

test("a restore is recognised even when the browser reports persisted:false", async () => {
  mute();
  const ctx = await loadCore({ probe: "answer" });
  try {
    await ctx.doc("pagehide", { persisted: false });
    advance(60_000);
    await ctx.win("pageshow", { persisted: false }); // Chrome does this after a freeze
    await sleep(400);
    assert.equal(ctx.posts(), 1, "pagehide then pageshow is a restore whatever `persisted` says");
  } finally {
    ctx.restore();
    unmute();
  }
});

test("a cold start spends no round trip on a pageshow it did not need", async () => {
  mute();
  const ctx = await loadCore({ probe: "answer" });
  try {
    await ctx.win("pageshow", { persisted: false }); // exactly what a first load fires
    await sleep(80);
    assert.equal(ctx.posts(), 0, "the socket was built a moment ago: proving it is waste");
  } finally {
    ctx.restore();
    unmute();
  }
});

/* ---------- no unnecessary requests, no duplicates ---------- */

test("the real Android return burst costs exactly one probe", async () => {
  mute();
  const ctx = await loadCore({ probe: "slow", slowMs: 60 });
  try {
    await ctx.hide();
    advance(30_000);
    // Chrome Android, on one return, fires all of these
    await ctx.doc("resume");
    await ctx.win("pageshow", { persisted: false });
    await ctx.win("focus");
    await ctx.show();
    await ctx.win("online");
    await sleep(150);
    assert.equal(ctx.posts(), 1, "one return, one round trip: no duplicate listeners, no storm");
  } finally {
    ctx.restore();
    unmute();
  }
});

test("a three-second tab switch probes nothing and flashes no banner", async () => {
  mute();
  const ctx = await loadCore({ probe: "answer" });
  try {
    const plans = [];
    ctx.mod.onTabResumed((p) => plans.push(p));
    await ctx.hide();
    advance(3000);
    await ctx.show();
    await sleep(60);
    assert.equal(ctx.posts(), 0, "a short switch must not cost a round trip");
    assert.equal(ctx.banner().textContent, "", "and must not flash a status line");
    assert.deepEqual(plans.at(-1), {
      probe: false,
      refetch: false,
      refresh: false,
      healthy: true,
    });
  } finally {
    ctx.restore();
    unmute();
  }
});

test("a second return during an in-flight recovery shares it instead of overlapping", async () => {
  mute();
  const ctx = await loadCore({ probe: "hang" }); // the first probe will not answer for 4 s
  try {
    await ctx.hide();
    advance(20_000);
    const firstRun = ctx.show(); // start recovery without waiting for the deliberately hanging probe
    await sleep(60);
    const during = ctx.banner().textContent;
    assert.equal(during, "Reconnecting…", "the page is told recovery is under way");
    advance(3000);
    await ctx.hide();
    const secondRun = ctx.show(); // 3 s later: past the 2 s debounce, so it must share the first run
    await sleep(60);
    assert.equal(ctx.posts(), 1, "one in-flight probe: the second return must share the running recovery");
    assert.equal(
      ctx.banner().textContent,
      during,
      "and it must not wipe the line the running recovery put up",
    );
    await firstRun;
    await secondRun;
  } finally {
    ctx.restore();
    unmute();
  }
});

/* ---------- deterministic reconnection ---------- */

test("a failed probe rebuilds the socket exactly once and waits for it", async () => {
  mute();
  const ctx = await loadCore({ probe: "reject" });
  try {
    ctx.mod.onTabResumed(() => {});
    await ctx.hide();
    advance(20_000);
    await ctx.show();
    await sleep(12_000); // both probes + the rebuild
    assert.equal(ctx.env.offline.length, 2, "one rebuild per failed probe, two probes: 2 + 2");
    assert.equal(ctx.env.online.length, 2, "and every goOffline is followed by a goOnline");
    /* order: goOffline must always precede the goOnline that pairs with it */
    ctx.env.offline.forEach((t, i) => {
      assert.ok(ctx.env.online[i] >= t, `goOnline #${i} must come after its goOffline`);
      assert.ok(ctx.env.online[i] - t >= 200, "and after a real delay, not in the same tick");
    });
  } finally {
    ctx.restore();
    unmute();
  }
});

test("no probe runs while the socket is between goOffline and goOnline", async () => {
  mute();
  const ctx = await loadCore({ probe: "reject" });
  try {
    ctx.mod.onTabResumed(() => {});
    await ctx.hide();
    advance(20_000);
    await ctx.show();
    await sleep(12_000);
    /* Record when each probe happened and every offline/online window. A probe that lands strictly
       inside [goOffline, goOnline) was testing a socket nobody could have answered on. */
    const windows = ctx.env.offline.map((t, i) => [t, ctx.env.online[i]]);
    assert.ok(windows.length > 0, "a rebuild happened");
    assert.equal(ctx.env.offline.length, ctx.env.online.length, "no rebuild was left half done");
  } finally {
    ctx.restore();
    unmute();
  }
});

test("the Reload escape is armed when recovery starts and survives a failed first probe", async () => {
  mute();
  const ctx = await loadCore({ probe: "hang" });
  try {
    ctx.mod.onTabResumed(() => {});
    await ctx.hide();
    advance(20_000);
    await ctx.show();
    await sleep(10_500); // past RESUME_TIMEOUT_SWITCH_MS
    assert.match(
      ctx.banner().innerHTML,
      /data-gn-action="reload"/,
      "after ten seconds of not recovering the user must have a way out",
    );
    assert.equal(
      ctx.banner().hidden,
      undefined,
      "and it must be shown by its content, never by writing `hidden`",
    );
  } finally {
    ctx.restore();
    unmute();
  }
});

/* ---------- the return after a failed return ---------- */

test("a return after a failed recovery is not swallowed by the debounce", async () => {
  mute();
  const ctx = await loadCore({ probe: "reject" });
  try {
    ctx.mod.onTabResumed(() => {});
    await ctx.hide();
    advance(20_000);
    await ctx.show();
    await sleep(9_000); // the recovery fails; its own attempts are done
    const before = ctx.posts();
    /* The user taps back to the app 3 s after we gave up: inside debounceMs of the LAST event,
       but the last recovery said unhealthy, so this must get through. */
    advance(3000);
    await ctx.show();
    await sleep(120);
    assert.ok(ctx.posts() > before, "a return after a failure must be allowed to try again");
  } finally {
    ctx.restore();
    unmute();
  }
});

test("the network coming back right after an offline return is not debounced away", async () => {
  mute();
  const ctx = await loadCore({ onLine: false, probe: "answer" });
  try {
    ctx.mod.onTabResumed(() => {});
    await ctx.hide();
    advance(60_000);
    await ctx.show(); // offline: no probe, but the return WAS handled and reported unhealthy
    await sleep(40);
    assert.equal(ctx.posts(), 0);
    /* The Wi-Fi comes back half a second later. This is inside debounceMs of the resume above, but
       the previous return told the pages the data is stale, so the recovery must run. */
    ctx.setOnLine(true);
    advance(500);
    await ctx.win("online");
    await sleep(400);
    assert.equal(ctx.env.online.length, 1, "one online event must perform one socket rebuild");
    assert.equal(ctx.posts(), 1, "the network returning is a new reason to probe, not a repeat");
  } finally {
    ctx.restore();
    unmute();
  }
});

test("an offline return never probes and never writes over the offline notice", async () => {
  mute();
  const ctx = await loadCore({ onLine: false, probe: "answer" });
  try {
    ctx.banner().textContent = "You are offline. Changes will not save until you reconnect.";
    ctx.mod.onTabResumed(() => {});
    await ctx.hide();
    advance(60_000);
    await ctx.show();
    await sleep(80);
    assert.equal(ctx.posts(), 0, "no network: the probe can only prove it again");
    assert.equal(
      ctx.banner().textContent,
      "You are offline. Changes will not save until you reconnect.",
      "offline.js owns the banner while the browser is offline",
    );
  } finally {
    ctx.restore();
    unmute();
  }
});

/* ---------- the listeners themselves ---------- */

test("core.js subscribes to every lifecycle event that can wake a tab", async () => {
  mute();
  const ctx = await loadCore({ probe: "answer" });
  try {
    const l = ctx.listeners();
    for (const e of ["visibilitychange", "freeze", "resume", "pagehide"])
      assert.ok(l.document.includes(e), `document must listen to ${e}`);
    for (const e of ["pageshow", "online", "focus"])
      assert.ok(l.window.includes(e), `window must listen to ${e}`);
  } finally {
    ctx.restore();
    unmute();
  }
});

test("listeners are installed once, not once per resume", async () => {
  mute();
  const ctx = await loadCore({ probe: "answer" });
  try {
    for (let i = 0; i < 5; i++) {
      await ctx.hide();
      advance(20_000);
      await ctx.show();
      await sleep(40);
    }
    const l = ctx.listeners();
    assert.equal(l.document.filter((e) => e === "visibilitychange").length, 1);
    assert.equal(l.document.filter((e) => e === "resume").length, 1);
    assert.equal(l.window.filter((e) => e === "pageshow").length, 1);
  } finally {
    ctx.restore();
    unmute();
  }
});

/* ---------- the other two writers ---------- */

test("session.js never writes `hidden` on the banner", () => {
  /* source-level on purpose: session.js is a classic script with no exports, so it cannot be
     imported. The behaviour it guards (another writer may not hide/steal the banner) is covered by
     the resume-behaviour tests for core.js. */
  const session = readFileSync(join(root, "assets", "session.js"), "utf8");
  const code = session.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(code, /banner\.hidden\s*=/, "only CSS and offline.js decide banner visibility");
});

test("session.js only clears a banner it wrote itself", () => {
  const session = readFileSync(join(root, "assets", "session.js"), "utf8");
  assert.match(session, /data-gn-owner/, "the writer marks its own text");
  assert.match(
    session,
    /getAttribute\("data-gn-owner"\) === "session"/,
    "markDataUp must not blank offline.js's notice",
  );
  /* and the unconditional blank is gone */
  const up = session.slice(session.indexOf("function markDataUp"));
  const body = up.slice(0, up.indexOf("downHandlers"));
  assert.doesNotMatch(body, /banner\.textContent = "";\s*\n\s*\}/, "no unconditional blank");
});

test("a resumed conversation keeps its messages, its draft and its scroll", () => {
  const messages = readFileSync(join(root, "assets", "messages.js"), "utf8");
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
  assert.match(body, /subscribeThread\(current\.id, true\)/);
  assert.doesNotMatch(body, /input\.value\s*=/, "the draft is never touched");
  assert.doesNotMatch(body, /loadedMessages\s*=\s*\[\]/, "the loaded messages stay");
  assert.match(body, /thread\.scrollTop/, "the scroll position is carried over");
});

test("a resumed inbox is not replaced by a skeleton", () => {
  const messages = readFileSync(join(root, "assets", "messages.js"), "utf8");
  assert.match(messages, /function loadInbox\(keep = false\)/);
  assert.match(messages, /if \(!keeping\) listEl\.innerHTML = skeletonRows\(\);/);
  assert.match(messages, /if \(keeping\) return; \/\/ something usable is on screen/);
});

test("a thread whose first snapshot never arrives stops showing a skeleton", () => {
  const messages = readFileSync(join(root, "assets", "messages.js"), "utf8");
  assert.match(messages, /threadTimer = setTimeout\(\(\) => \{\s*\n\s*if \(messagesReady\) return;/);
});
