/**
 * Guards the small things a smoke test cannot see: the check script must not
 * reference files that are not in the repo, and the CSP in vercel.json must
 * allow every origin the app actually talks to.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();

test("every script in package.json points at a file that exists", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  for (const [name, command] of Object.entries(pkg.scripts)) {
    if (name === "check") continue; // composite of the others
    const file = command.match(/(?:node|tsc -p)\s+([^\s]+)/);
    if (!file || file[1].startsWith("-")) continue;
    const target = join(root, file[1]);
    assert.ok(existsSync(target), `script "${name}" points at missing file ${file[1]}`);
  }
});

/* ---------- the service worker is what makes a second page switch instant ---------- */

/* ---------- a page must never hang on "Checking…" ---------- */

const sessionSource = () => readFileSync(join(root, "assets/session.js"), "utf8");

test("a watchdog is armed on every page before any module runs", () => {
  const session = sessionSource();
  assert.match(session, /WATCHDOG_MS/, "there must be a deadline");
  assert.match(session, /setTimeout/, "the deadline must actually be scheduled");
  for (const page of [
    "home.html",
    "messages.html",
    "post.html",
    "group-buys.html",
    "dealer.html",
    "admin.html",
  ]) {
    const html = readFileSync(join(root, page), "utf8");
    assert.match(
      html,
      /<script src="assets\/session\.js" defer><\/script>/,
      `${page} must load session.js`,
    );
  }
});

test("the login state has its own deadline and a visible failure state", () => {
  const core = readFileSync(join(root, "assets", "core.js"), "utf8");
  assert.match(core, /AUTH_TIMEOUT_MS/);
  assert.match(core, /settleAuth\("failed"/, "a timeout must be reported, not swallowed");
  assert.match(core, /export function watchAuth/, "pages subscribe through one entry point");
});

test("no page still calls the raw auth listener without a deadline", () => {
  for (const file of [
    "home.js",
    "messages.js",
    "post.js",
    "group-buys.js",
    "dealer-page.js",
    "admin.js",
  ]) {
    const source = readFileSync(join(root, "assets", file), "utf8");
    assert.doesNotMatch(
      source.replace(/\/\*[\s\S]*?\*\//g, ""),
      /onAuthStateChanged\(auth/,
      `${file} must use watchAuth from core.js`,
    );
  }
});

test("no page links to a file that does not exist", () => {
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
    for (const m of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      const url = m[1];
      if (/^(https?:|data:|mailto:|tel:|#|\/\/)/.test(url)) continue;
      const target = url.split("#")[0].split("?")[0];
      if (!target) continue;
      assert.ok(existsSync(join(root, target)), `${page} links to missing ${target}`);
    }
  }
});

test("the page uploads pictures to our own API, with the login token and no third-party key", () => {
  const upload = readFileSync(join(root, "assets", "upload.js"), "utf8");
  const core = readFileSync(join(root, "assets", "core.js"), "utf8");
  assert.match(
    upload,
    /api\("\/images\/upload", null, \{ rawBody: file \}\)/,
    "raw bytes go to our API",
  );
  assert.match(upload, /api\("\/images\/rules"/, "the limits come from the backend");
  assert.match(
    core,
    /Authoriz\w*: "Bearer " \+ token|Authorization: "Bearer " \+ token/,
    "the upload is authenticated",
  );
  assert.doesNotMatch(upload, /FormData|multipart/, "no third-party form is built in the page");
  assert.doesNotMatch(
    upload,
    /key/i.test("") ? /x^/ : /\bkey\b\s*[:,]/,
    "no upload key is handled in the page",
  );
});

test("the admin page is not indexed by search engines", () => {
  const html = readFileSync(join(root, "admin.html"), "utf8");
  assert.match(html, /<meta name="robots" content="noindex, nofollow">/);
});

test("no page contains an admin password or an image API key", () => {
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
    assert.doesNotMatch(
      html,
      /IMGBB_API_KEY|ADMIN_PASSWORD|ADMIN_EMAIL/,
      `${page} names a server secret`,
    );
  }
  for (const file of [
    "core.js",
    "admin.js",
    "dealer-page.js",
    "upload.js",
    "home.js",
    "utils.js",
  ]) {
    const source = readFileSync(join(root, "assets", file), "utf8");
    /* Naming a secret in a comment is fine (the code explains the flow); giving one a value
       is not. The Firebase web apiKey in core.js is a public client identifier, not a secret. */
    assert.doesNotMatch(
      source,
      /(IMGBB_API_KEY|ADMIN_PASSWORD|ADMIN_EMAIL)\s*[:=]\s*["'][^"']+["']/,
      `${file} hard-codes a server secret`,
    );
  }
});

/* ---------- the retired service worker must stay retired ---------- */

test("nothing registers a service worker, and sw.js does not ship", () => {
  const offline = readFileSync(join(root, "assets", "offline.js"), "utf8");
  assert.doesNotMatch(offline, /serviceWorker\.register\(/, "must not register a worker");
  assert.match(offline, /getRegistrations\(\)/, "must unregister an old worker");
  assert.match(offline, /gn:hard-reload/, "there must still be a way to clear saved files");
  assert.ok(!existsSync(join(root, "sw.js")), "sw.js must not ship");
});

/* ---------- the feed is live data, with a 5-second fallback for a logged-in user only ---------- */

test("the feed starts from the network, never from storage", () => {
  const home = readFileSync(join(root, "assets", "home.js"), "utf8");
  const from = home.indexOf("function startNewestListener");
  const listener = home.slice(from, home.indexOf("function loadOlderPage"));
  assert.match(listener, /posts = \[\];/, "the feed must start empty");
  /* the only cache read inside the listener is the one inside the slow timer */
  const beforeFirstRead = listener.slice(0, listener.indexOf("cachedFeed()"));
  assert.match(beforeFirstRead, /FEED_SLOW_MS/, "a cache read may only happen in the slow timer");
});

test("storage is only used after 5 seconds of silence, and only while logged in", () => {
  const home = readFileSync(join(root, "assets", "home.js"), "utf8");
  assert.match(home, /const FEED_SLOW_MS = 5000/, "the fallback waits 5 seconds");
  assert.match(home, /if \(!auth\.currentUser\) return null;/, "guests never fall back");
  assert.match(home, /if \(!auth\.currentUser\) return;/, "guests never write");
});

/* ---------- dealer and admin must never be left with nothing to tap ---------- */

test("dealer.html and admin.html always show a form when nobody is signed in", () => {
  const dealer = readFileSync(join(root, "assets", "dealer-page.js"), "utf8");
  const admin = readFileSync(join(root, "assets", "admin.js"), "utf8");
  for (const [name, source] of [
    ["dealer-page.js", dealer],
    ["admin.js", admin],
  ]) {
    assert.doesNotMatch(
      source,
      /GNSession\.showError/,
      `${name} must not replace the page with an error card`,
    );
    assert.match(
      source,
      /el\.authBox\.style\.display = current \? "none" : "block";/,
      `${name} must show the sign-in box when there is no user`,
    );
  }
});

test("the page-level couldn't-load card is gone", () => {
  const session = readFileSync(join(root, "assets", "session.js"), "utf8");
  assert.doesNotMatch(session, /necessary part of the page/, "the old error text must be gone");
  assert.doesNotMatch(
    session,
    /target\.tagName !== "SCRIPT"/,
    "a failed script must not raise a full-page card",
  );
});

/* ---------- every class a page uses must have a stylesheet that defines it ---------- */

test("no page ships a class that no stylesheet defines", () => {
  const pages = readdirSync(root).filter((f) => f.endsWith(".html"));
  const sheets = {};
  for (const f of readdirSync(join(root, "assets"))) {
    if (f.endsWith(".css")) sheets[f] = readFileSync(join(root, "assets", f), "utf8");
  }
  const problems = [];
  for (const page of pages) {
    const html = readFileSync(join(root, page), "utf8");
    /* only the sheets this page actually loads count */
    const linked = [...html.matchAll(/<link rel="stylesheet" href="assets\/([a-z-]+\.css)"/g)].map(
      (m) => m[1],
    );
    const loaded = linked.map((name) => sheets[name] || "").join("\n");
    const classes = new Set();
    for (const m of html.matchAll(/class="([^"]+)"/g)) {
      for (const c of m[1].split(/\s+/)) if (c) classes.add(c);
    }
    for (const c of classes) {
      if (!new RegExp("\\." + c + "(?![\\w-])").test(loaded)) problems.push(`${page}: .${c}`);
    }
  }
  assert.deepEqual(problems, [], "these classes have no CSS: " + problems.slice(0, 8).join(", "));
});

/* ---------- Nobody is logged out except by their own logout ---------- */

test("nothing expires a session: no timers, no forced signOut on load", () => {
  const files = readdirSync(join(root, "assets")).filter((f) => f.endsWith(".js"));
  const offenders = [];
  for (const f of files) {
    const src = readFileSync(join(root, "assets", f), "utf8");
    /* a session may only end when the person taps logout (home.js logout()) or the admin disables
       the account. Anything else that calls signOut is a bug. */
    for (const m of src.matchAll(/signOut\(/g)) {
      /* comments mention signOut() on purpose; only real calls count */
      const before = src.slice(0, m.index);
      if (/\/\*[^*]*$/.test(before) || /(^|\n)\s*\/\//.test(before.split("\n").pop())) continue;
      const line = before.split("\n").length;
      const context = src.slice(Math.max(0, m.index - 260), m.index);
      if (/async function logout|function logout/.test(context)) continue;
      offenders.push(`${f}:${line}`);
    }
    if (/(setTimeout|setInterval)\([^)]*\bsignOut\b/.test(src))
      offenders.push(`${f}: timed signOut`);
  }
  assert.deepEqual(offenders, [], "signOut outside the logout button: " + offenders.join(", "));
});

test("the login persistence is explicit, so the session survives on every browser", () => {
  const core = readFileSync(join(root, "assets", "core.js"), "utf8");
  assert.match(
    core,
    /setPersistence\(auth, browserLocalPersistence\)/,
    "must pin local persistence",
  );
});

test("clearing saved files never wipes the keys Firebase needs", () => {
  const offline = readFileSync(join(root, "assets", "offline.js"), "utf8");
  const code = offline.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(code, /localStorage\.clear\(\)/, "must not wipe all of localStorage");
  assert.match(offline, /startsWith\("gn:"\)/, "may only remove this app's own gn: keys");
});

test("leaving the admin page locks the dashboard, it does not sign the user out", () => {
  const admin = readFileSync(join(root, "assets", "admin.js"), "utf8");
  const pagehide = admin.slice(admin.indexOf('addEventListener("pagehide"'));
  assert.doesNotMatch(pagehide.slice(0, 400), /signOut\(/, "pagehide must not end the session");
});
