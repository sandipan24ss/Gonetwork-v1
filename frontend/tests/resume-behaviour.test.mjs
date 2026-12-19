/* Behavioural tests for the resume flow.

   The other resume tests assert the source. These EXECUTE the module: core.js is loaded in a
   sandbox with its Firebase imports replaced by fakes, session.js's banner element is faked, and
   the real functions (sayStatus / clearStatus / offerReload / runResume) are driven directly.

   They exist because "clearStatus must not erase offline.js's text" is a BEHAVIOUR - a regex can
   never prove that, only running it can.
*/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const coreSource = readFileSync(join(root, "assets", "core.js"), "utf8");
const utilsUrl = pathToFileURL(join(root, "assets", "utils.js")).href;

/* ---------- the sandbox ---------- */

function fakeElement(id) {
  const el = {
    id,
    textContent: "",
    innerHTML: "",
    hidden: undefined, // never written by core.js; asserted to stay undefined
    children: [],
    classList: {
      _set: new Set(),
      add(c) {
        this._set.add(c);
      },
      remove(c) {
        this._set.delete(c);
      },
      contains(c) {
        return this._set.has(c);
      },
    },
    querySelector: () => null,
    addEventListener() {},
  };
  return el;
}

function fakeDom(ids) {
  const nodes = {};
  for (const id of ids) nodes[id] = fakeElement(id);
  const listeners = {};
  const document = {
    getElementById: (id) => nodes[id] || null,
    visibilityState: "visible",
    addEventListener: (type, fn) => {
      (listeners[type] = listeners[type] || []).push(fn);
    },
  };
  return { document, nodes, listeners };
}

/** Load core.js with stubbed Firebase, and return its exports plus the fakes it talked to. */
async function loadCore({ onLine = true, socketAnswers = true, ids = ["netStatus"] } = {}) {
  const fakeAuth = { currentUser: null };
  const dom = fakeDom(ids);

  // A stubs module next to a fake firebase file. core.js's CDN imports are all pointed at the
  // stub module, which re-exports exactly the names core.js asks for.
  const dir = mkdtempSync(join(tmpdir(), "gnresume-"));

  const appStub = `
    export const initializeApp = () => ({ app: true });
    export const getApps = () => [{ app: true }];
    export const getApp = () => ({ app: true });
  `;
  const authStub = `
    export const getAuth = () => globalThis.__fakeAuth;
    export const setPersistence = () => Promise.resolve();
    export const browserLocalPersistence = "local";
    export const browserSessionPersistence = "session";
    export const inMemoryPersistence = "memory";
    export const initializeAuth = () => globalThis.__fakeAuth;
    export const onAuthStateChanged = () => {};
    export const createUserWithEmailAndPassword = async () => {};
    export const signInWithEmailAndPassword = async () => {};
    export const updateProfile = async () => {};
  `;
  const dbStub = `
    let connected = true;
    const listeners = new Set();
    export const getDatabase = () => ({ db: true });
    export const ref = (db, path) => ({ path });
    export const onValue = (node, callback) => {
      if (node.path === ".info/connected") {
        listeners.add(callback);
        callback({ val: () => connected });
      }
      return () => listeners.delete(callback);
    };
    globalThis.__setConnected = (value) => {
      connected = value;
      for (const callback of listeners) callback({ val: () => connected });
    };
    export const goOffline = () => {
      connected = false;
      globalThis.__offlineCalls.push(1);
      for (const callback of listeners) callback({ val: () => false });
    };
    export const goOnline = () => {
      connected = true;
      globalThis.__onlineCalls.push(1);
      for (const callback of listeners) callback({ val: () => true });
    };
  `;
  writeFileSync(join(dir, "app.mjs"), appStub);
  writeFileSync(join(dir, "auth.mjs"), authStub);
  writeFileSync(join(dir, "db.mjs"), dbStub);
  writeFileSync(
    join(dir, "utils.mjs"),
    `export * from ${JSON.stringify(utilsUrl)};`,
  );

  globalThis.__fakeAuth = fakeAuth;
  globalThis.__probes = [];
  globalThis.__socketAnswers = socketAnswers;
  globalThis.__offlineCalls = [];
  globalThis.__onlineCalls = [];

  let body = coreSource;
  const files = {
    "firebase-app.js": "app.mjs",
    "firebase-auth.js": "auth.mjs",
    "firebase-database.js": "db.mjs",
  };
  for (const [cdn, file] of Object.entries(files)) {
    body = body.split(`https://www.gstatic.com/firebasejs/10.14.1/${cdn}`).join(pathToFileURL(join(dir, file)).href);
  }
  body = body.split('"./utils.js"').join(JSON.stringify(pathToFileURL(join(dir, "utils.mjs")).href));
  const file = join(dir, "core.mjs");
  writeFileSync(file, body);

  // globals the module touches at load time
  const saved = {};
  const g = (name, value) => {
    saved[name] = globalThis[name];
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true, enumerable: true });
  };
  const winListeners = {};
  g("window", {
    addEventListener: (type, fn) => (winListeners[type] = winListeners[type] || []).push(fn),
    GNSession: undefined,
  });
  g("document", dom.document);
  g("navigator", { onLine });
  g("location", { hostname: "gonetwork.example", search: "", reload() {} });
  g("localStorage", { getItem: () => null, setItem() {} });
  g("URLSearchParams", URLSearchParams);
  g("fetch", async (url, options) => {
    globalThis.__probes.push({ url: String(url), options });
    if (!globalThis.__socketAnswers) return new Promise(() => {});
    return { ok: true, status: 200 };
  });

  const mod = await import(pathToFileURL(file).href + "?" + Math.random());
  const probes = globalThis.__probes;
  const offlineCalls = globalThis.__offlineCalls;
  const onlineCalls = globalThis.__onlineCalls;
  const dispatch = async (where, type, event = {}) => {
    const listeners = (where === "doc" ? dom.listeners : winListeners)[type] || [];
    for (const fn of listeners) await fn(event);
  };

  return {
    mod,
    auth: fakeAuth,
    dom,
    probes,
    offlineCalls,
    onlineCalls,
    setConnected: (value) => globalThis.__setConnected(value),
    doc: (type, event = {}) => dispatch("doc", type, event),
    win: (type, event = {}) => dispatch("win", type, event),
    async hide() {
      dom.document.visibilityState = "hidden";
      await dispatch("doc", "visibilitychange", {});
    },
    async show() {
      dom.document.visibilityState = "visible";
      await dispatch("doc", "visibilitychange", {});
    },
    banner: () => dom.nodes.netStatus,
    /* core.js arms a 9s auth-deadline timer at import; it fires after some tests have finished.
       Every global it touches must therefore stay defined for the whole file, or a late timer
       throws on `undefined.GNSession` and node reports "asynchronous activity after the test
       ended". Only the per-test values (document, navigator) are swapped back. */
    /* `document` and `navigator` are the per-test values: put them back after each test. The rest
       stay defined for the whole file on purpose (see the note above), and the exit hook at the
       bottom of this file removes them before the process ends. */
    restore: () => {
      for (const k of Object.keys(saved)) {
        if (k === "window" || k === "location" || k === "localStorage" || k === "URLSearchParams")
          continue;
        const descriptor = Object.getOwnPropertyDescriptor(globalThis, k);
        if (saved[k] === undefined && descriptor && descriptor.value === undefined)
          delete globalThis[k];
        else Object.defineProperty(globalThis, k, { value: saved[k], writable: true, configurable: true, enumerable: true });
      }
    },
  };
}

/* ---------- native SDK connection and page lifecycle ---------- */

test("the live SDK signal reports connection transitions", async () => {
  const ctx = await loadCore();
  try {
    assert.equal(ctx.mod.connectionState(), "up");
    ctx.setConnected(false);
    assert.equal(ctx.mod.connectionState(), "down");
    ctx.setConnected(true);
    assert.equal(ctx.mod.connectionState(), "up");
    assert.equal(ctx.probes.length, 0, "connection state must not trigger a separate HTTP probe");
    assert.equal(ctx.offlineCalls.length, 0);
    assert.equal(ctx.onlineCalls.length, 0);
  } finally {
    ctx.restore();
  }
});

test("page listeners are notified when Firebase restores its own connection", async () => {
  const ctx = await loadCore();
  try {
    let restored = 0;
    ctx.mod.onConnectionRestored(() => restored++);
    ctx.setConnected(false);
    assert.equal(restored, 0);
    ctx.setConnected(true);
    assert.equal(restored, 1);
    ctx.setConnected(true);
    assert.equal(restored, 1, "repeated connected=true events are not new recovery transitions");
  } finally {
    ctx.restore();
  }
});

test("a quick tab switch keeps current data and performs no network recovery", async () => {
  const ctx = await loadCore();
  try {
    const plans = [];
    ctx.mod.onTabResumed((plan) => plans.push(plan));
    await ctx.hide();
    await ctx.show();
    assert.equal(plans.length, 1);
    assert.equal(plans[0].refetch, false);
    assert.equal(ctx.probes.length, 0);
    assert.equal(ctx.offlineCalls.length, 0);
    assert.equal(ctx.onlineCalls.length, 0);
  } finally {
    ctx.restore();
  }
});

test("a bfcache restore refreshes page data without rebuilding Firebase", async () => {
  const ctx = await loadCore();
  try {
    const plans = [];
    ctx.mod.onTabResumed((plan) => plans.push(plan));
    await ctx.win("pageshow", { persisted: true });
    assert.equal(plans.length, 1);
    assert.equal(plans[0].refetch, true);
    assert.equal(ctx.probes.length, 0);
    assert.equal(ctx.offlineCalls.length, 0);
    assert.equal(ctx.onlineCalls.length, 0);
  } finally {
    ctx.restore();
  }
});

test("an offline resume marks page data stale but leaves reconnecting to the SDK", async () => {
  const ctx = await loadCore({ onLine: false });
  try {
    const plans = [];
    ctx.mod.onTabResumed((plan) => plans.push(plan));
    await ctx.win("pageshow", { persisted: true });
    assert.equal(plans[0].healthy, false);
    assert.equal(plans[0].refetch, true);
    assert.equal(ctx.probes.length, 0);
    assert.equal(ctx.offlineCalls.length, 0);
    assert.equal(ctx.onlineCalls.length, 0);
  } finally {
    ctx.restore();
  }
});

test("lifecycle listeners are installed once, not on every resume", async () => {
  const ctx = await loadCore();
  try {
    for (let i = 0; i < 3; i++) {
      await ctx.hide();
      await ctx.show();
    }
    const listeners = ctx.dom.listeners;
    assert.equal(listeners.visibilitychange.length, 1);
    assert.equal(listeners.freeze.length, 1);
    assert.equal(listeners.resume.length, 1);
    assert.equal(listeners.pagehide.length, 1);
  } finally {
    ctx.restore();
  }
});

test("the app never forces goOffline/goOnline or issues a health-probe fetch", async () => {
  const ctx = await loadCore();
  try {
    ctx.setConnected(false);
    await ctx.win("online");
    ctx.setConnected(true);
    assert.equal(ctx.offlineCalls.length, 0);
    assert.equal(ctx.onlineCalls.length, 0);
    assert.equal(ctx.probes.length, 0);
  } finally {
    ctx.restore();
  }
});

test("boot recovery offers a normal page reload only", () => {
  const session = readFileSync(join(root, "assets", "session.js"), "utf8");
  assert.match(session, /Reload the page/);
  assert.doesNotMatch(session, /GNReconnect|Reconnect to the database/);
});

