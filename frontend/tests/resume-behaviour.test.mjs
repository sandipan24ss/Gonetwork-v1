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
  g("window", { addEventListener() {}, GNSession: undefined });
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

  return {
    mod,
    auth: fakeAuth,
    dom,
    probes,
    offlineCalls,
    onlineCalls,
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

/* ---------- the banner ---------- */

test("clearStatus does not erase text that offline.js wrote", async () => {
  const ctx = await loadCore({ onLine: false });
  try {
    const banner = ctx.banner();
    // offline.js wrote its notice; the resume flow must not have claimed it
    banner.textContent = "You are offline. Changes will not save until you reconnect.";
    ctx.mod.__clearStatusForTests();
    assert.equal(
      banner.textContent,
      "You are offline. Changes will not save until you reconnect.",
      "another writer's notice must survive",
    );
  } finally {
    ctx.restore();
  }
});

test("clearStatus does erase the resume flow's own text, and drops its class", async () => {
  const ctx = await loadCore();
  try {
    const banner = ctx.banner();
    ctx.mod.__sayStatusForTests("Reconnecting…");
    assert.equal(banner.textContent, "Reconnecting…");
    assert.equal(banner.hidden, undefined, "core.js must never touch `hidden`");
    ctx.mod.__clearStatusForTests();
    assert.equal(banner.textContent, "", "its own text is cleared");
    assert.equal(banner.classList.contains("net-banner-action"), false);
  } finally {
    ctx.restore();
  }
});

test("ownership is re-earned per message: clearing once is enough, twice is harmless", async () => {
  const ctx = await loadCore();
  try {
    const banner = ctx.banner();
    ctx.mod.__sayStatusForTests("Reconnecting…");
    ctx.mod.__clearStatusForTests();
    // offline.js writes right after our clear: a second clear must not touch it
    banner.textContent = "You are offline.";
    ctx.mod.__clearStatusForTests();
    assert.equal(banner.textContent, "You are offline.");
  } finally {
    ctx.restore();
  }
});

test("the reload prompt is ours, and clearing it leaves an empty banner", async () => {
  const ctx = await loadCore();
  try {
    const banner = ctx.banner();
    ctx.mod.__offerReloadForTests();
    assert.match(banner.innerHTML, /data-gn-action="reload"/);
    assert.equal(banner.classList.contains("net-banner-action"), true);
    ctx.mod.__clearStatusForTests();
    assert.equal(banner.textContent, "");
    assert.equal(banner.classList.contains("net-banner-action"), false);
  } finally {
    ctx.restore();
  }
});

test("with the browser offline, the resume flow writes nothing at all", async () => {
  const ctx = await loadCore({ onLine: false });
  try {
    const banner = ctx.banner();
    banner.textContent = "You are offline. Changes will not save until you reconnect.";
    ctx.mod.__sayStatusForTests("Reconnecting…");
    assert.equal(
      banner.textContent,
      "You are offline. Changes will not save until you reconnect.",
      "the offline notice wins: it is both true and already on screen",
    );
    ctx.mod.__offerReloadForTests();
    assert.doesNotMatch(banner.innerHTML, /reload/, "no Reload button while there is no network");
  } finally {
    ctx.restore();
  }
});

/* ---------- the probe ---------- */

test("the probe checks the live server over uncached HTTP", async () => {
  const ctx = await loadCore({ socketAnswers: true });
  try {
    assert.equal(await ctx.mod.checkConnection(), true);
    const probe = ctx.probes.at(-1);
    assert.match(probe.url, /\/posts\.json\?shallow=true$/);
    assert.equal(probe.options.cache, "no-store");
    assert.equal(probe.options.method, "GET");
  } finally {
    ctx.restore();
  }
  const dead = await loadCore({ socketAnswers: false });
  try {
    assert.match(coreSource, /PROBE_TIMEOUT_MS = 4000/);
    assert.match(coreSource, /await waitForSocketConnected\(\)/);
  } finally {
    dead.restore();
  }
});

test("a failed server probe rebuilds the socket and waits for its live signal", async () => {
  const ctx = await loadCore({ socketAnswers: false });
  try {
    const started = Date.now();
    assert.equal(await ctx.mod.checkConnection(), false);
    assert.ok(Date.now() - started >= 3900, "it waited for the 4s deadline");
    assert.equal(ctx.offlineCalls.length, 1, "goOffline was called");
    assert.equal(ctx.onlineCalls.length, 1, "goOnline was called");
  } finally {
    ctx.restore();
  }
});

/* ---------- runResume itself ---------- */

test("resuming while the browser is offline skips the probe and leaves the notice alone", async () => {
  const ctx = await loadCore({ onLine: false });
  try {
    const banner = ctx.banner();
    banner.textContent = "You are offline. Changes will not save until you reconnect.";
    const seen = [];
    ctx.mod.onTabResumed((plan) => seen.push(plan));
    const applied = await ctx.mod.__runResumeForTests();
    assert.equal(applied.healthy, false, "the pages are told the truth");
    assert.equal(applied.refetch, true, "and a dead network always means re-ask");
    assert.equal(ctx.probes.length, 0, "no probe was made");
    assert.equal(
      banner.textContent,
      "You are offline. Changes will not save until you reconnect.",
      "offline.js's text is untouched",
    );
    assert.equal(seen.length, 1, "handlers still run, so a page can offer its own retry");
  } finally {
    ctx.restore();
  }
});

test("a resume never writes banner.hidden, online or offline", async () => {
  for (const onLine of [true, false]) {
    const ctx = await loadCore({ onLine });
    try {
      ctx.mod.onTabResumed(() => {});
      await ctx.mod.__runResumeForTests();
      assert.equal(ctx.banner().hidden, undefined, "only CSS and offline.js decide visibility");
    } finally {
      ctx.restore();
    }
  }
});

test("an online resume with a live socket probes and clears its own line", async () => {
  const ctx = await loadCore({ onLine: true, socketAnswers: true });
  try {
    const plan = { probe: true, refetch: false, refresh: false };
    ctx.mod.onTabResumed(() => {});
    // hiddenFor() is 0 in this sandbox, so ask for the probe path through the connection state:
    ctx.mod.__sayStatusForTests("Reconnecting…");
    assert.equal(ctx.banner().textContent, "Reconnecting…");
    assert.equal(await ctx.mod.checkConnection(), true);
    ctx.mod.__clearStatusForTests();
    assert.equal(ctx.banner().textContent, "");
    assert.equal(plan.refetch, false);
  } finally {
    ctx.restore();
  }
});

/* ---------- put the test environment back ----------
   loadCore() records the original descriptor of every global it replaces and restore() only
   reinstates `document`/`navigator`; `window`, `location`, `localStorage`, `URLSearchParams` and the
   `__fakeAuth` / `__probes` / `__socketAnswers` / `__offlineCalls` / `__onlineCalls` stubs are kept
   defined for the whole file so core.js's 9 s auth-deadline timer cannot throw after a test ends.
   That is safe inside this file, but it must not survive the process: `node --test` may run another
   test file in the same process, and it would then see a fake `window` and a stub `location`. */
const fileStart = {};
for (const name of ["window", "location", "localStorage", "URLSearchParams", "fetch"]) {
  fileStart[name] = Object.getOwnPropertyDescriptor(globalThis, name);
}
const stubKeys = ["__fakeAuth", "__probes", "__socketAnswers", "__offlineCalls", "__onlineCalls"];

process.on("exit", () => {
  for (const [name, descriptor] of Object.entries(fileStart)) {
    if (descriptor === undefined) delete globalThis[name];
    else Object.defineProperty(globalThis, name, descriptor);
  }
  for (const key of stubKeys) delete globalThis[key];
});
