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
    "dealers.html",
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


test("an unreadable API response cannot be mistaken for a successful empty response", () => {
  const core = readFileSync(join(root, "assets", "core.js"), "utf8");
  assert.match(core, /data = await res\.json\(\)/, "the response body must be parsed explicitly");
  assert.doesNotMatch(
    core,
    /res\.json\(\)\.catch\(\(\) => \(\{\}\)\)/,
    "parse failures must not become an empty success object",
  );
  assert.match(core, /finally\s*\{\s*clearTimeout\(abortTimer\)/, "the deadline is always cleared");
});

test("no page still calls the raw auth listener without a deadline", () => {
  for (const file of [
    "home.js",
    "messages.js",
    "post.js",
    "group-buys.js",
    "dealer-page.js",
    "admin.js",
    "dealers.js",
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
    "dealers.html",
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
    /api\("\/images\/upload", null, \{ rawBody: body, onProgress \}\)/,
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
  assert.doesNotMatch(offline, /gn:hard-reload/, "the app must not trigger destructive cache clearing");
  assert.ok(!existsSync(join(root, "sw.js")), "sw.js must not ship");
});


test("navigation uses normal browser links without a delayed recovery overlay", () => {
  const session = readFileSync(join(root, "assets", "session.js"), "utf8");
  const core = readFileSync(join(root, "assets", "core.js"), "utf8");
  assert.doesNotMatch(session, /armNavigationFallback|Page not opening\?|GNRecoverNow/);
  assert.doesNotMatch(core, /GNRecoverNow/);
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

test("the login is never stored in IndexedDB, which can hang and freeze the page on 'Checking'", () => {
  const core = readFileSync(join(root, "assets", "core.js"), "utf8");
  assert.match(core, /initializeAuth\(app, \{/, "auth must be created with an explicit store");
  assert.doesNotMatch(
    core.replace(/\/\*[\s\S]*?\*\//g, ""),
    /indexedDBLocalPersistence/,
    "IndexedDB must not be in the persistence list",
  );
  assert.match(core, /AbortController/, "backend calls need a deadline");
});

test("normal page startup never clears browser storage", () => {
  const offline = readFileSync(join(root, "assets", "offline.js"), "utf8");
  const session = readFileSync(join(root, "assets", "session.js"), "utf8");
  const code = [offline, session].join("\n").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(code, /localStorage\.(?:clear|removeItem)\(/, "startup must not delete saved data");
});

test("leaving the admin page locks the dashboard, it does not sign the user out", () => {
  const admin = readFileSync(join(root, "assets", "admin.js"), "utf8");
  const pagehide = admin.slice(admin.indexOf('addEventListener("pagehide"'));
  assert.doesNotMatch(pagehide.slice(0, 400), /signOut\(/, "pagehide must not end the session");
});

/* ---------- the design system stays a system ---------- */

test("every page loads the token file before any other stylesheet", () => {
  for (const page of readdirSync(root).filter((f) => f.endsWith(".html"))) {
    const html = readFileSync(join(root, page), "utf8");
    const links = [...html.matchAll(/<link rel="stylesheet" href="assets\/([a-z-]+\.css)"/g)].map(
      (m) => m[1],
    );
    assert.equal(links[0], "tokens.css", `${page} must load tokens.css first`);
  }
});

test("no stylesheet hard-codes a font size, radius or z-index again", () => {
  const offenders = [];
  for (const f of readdirSync(join(root, "assets")).filter((f) => f.endsWith(".css"))) {
    if (f === "tokens.css") continue; // the token file is where raw values belong
    const css = readFileSync(join(root, "assets", f), "utf8");
    for (const [label, re] of [
      ["font-size", /font-size:\s*[0-9.]+px/],
      ["line-height", /line-height:\s*[0-9.]+;/],
      ["border-radius", /border-radius:\s*[0-9]+px/],
      ["z-index", /z-index:\s*[0-9]+/],
    ]) {
      if (re.test(css)) offenders.push(`${f}: raw ${label}`);
    }
  }
  assert.deepEqual(offenders, [], "these bypass the design tokens: " + offenders.join(", "));
});

test("every CSS variable that is used is also defined", () => {
  const sheets = readdirSync(join(root, "assets")).filter((f) => f.endsWith(".css"));
  const defined = new Set();
  for (const f of sheets) {
    for (const m of readFileSync(join(root, "assets", f), "utf8").matchAll(/(--[a-z0-9-]+):/g)) {
      defined.add(m[1]);
    }
  }
  const used = new Set();
  for (const f of sheets) {
    for (const m of readFileSync(join(root, "assets", f), "utf8").matchAll(
      /var\((--[a-z0-9-]+)/g,
    )) {
      used.add(m[1]);
    }
  }
  const missing = [...used].filter((v) => !defined.has(v));
  assert.deepEqual(missing, [], "undefined variables: " + missing.join(", "));
});

/* ---------- shapes and brand colour must survive future passes ---------- */

test("cards and panels are never given a full-pill radius", () => {
  const offenders = [];
  for (const f of readdirSync(join(root, "assets")).filter((f) => f.endsWith(".css"))) {
    const css = readFileSync(join(root, "assets", f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
      const [, selector, body] = m;
      if (!/border-radius:\s*var\(--radius-full\)/.test(body)) continue;
      /* pills, dots, badges, avatars, chips and buttons are MEANT to be round */
      const PILL = /badge|dot|pill|avatar|chip|tag|btn|cta|spinner|spin|toggle|handle/i;
      const parts = selector
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
      for (const part of parts) {
        if (PILL.test(part)) continue;
        if (/card|panel|form|field|box|section|tracker|uploader|container/i.test(part)) {
          offenders.push(`${f}: ${part}`);
        }
      }
    }
  }
  assert.deepEqual(offenders, [], "these should be rounded rectangles: " + offenders.join(", "));
});

test("a surface is never the same colour as its own border", () => {
  const offenders = [];
  for (const f of readdirSync(join(root, "assets")).filter((f) => f.endsWith(".css"))) {
    const css = readFileSync(join(root, "assets", f), "utf8");
    for (const m of css.matchAll(/\{([^}]*)\}/g)) {
      const body = m[1];
      if (/background:\s*var\(--soft\).*border:\s*1px solid var\(--soft\)/s.test(body)) {
        offenders.push(f);
      }
    }
  }
  assert.deepEqual(offenders, [], "invisible element in: " + offenders.join(", "));
});

test("the brand gradients are not flattened into a single colour", () => {
  for (const f of ["home.css", "group-buys.css", "messages.css"]) {
    const css = readFileSync(join(root, "assets", f), "utf8");
    for (const m of css.matchAll(/linear-gradient\([^)]*\)/g)) {
      const stops = m[0].match(/var\(--[a-z-]+\)|#[0-9a-f]{3,8}/gi) || [];
      assert.ok(
        new Set(stops).size > 1,
        `${f} has a one-colour gradient (${m[0]}) - a colour pass flattened it`,
      );
    }
  }
});

/* ---------- CSS hygiene: the bugs this pass fixed stay fixed ---------- */

test("no stylesheet declares a custom property in terms of itself", () => {
  const offenders = [];
  for (const f of readdirSync(join(root, "assets")).filter((f) => f.endsWith(".css"))) {
    const css = readFileSync(join(root, "assets", f), "utf8");
    for (const m of css.matchAll(/(#[^{}]*?)?(--[a-z0-9-]+)\s*:\s*([^;}]+)/g)) {
      const [, , name, value] = m;
      // a property cannot reference itself: the browser drops the declaration
      if (new RegExp("var\\(\\s*" + name + "\\s*[,)]").test(value)) {
        offenders.push(`${f}: ${name}`);
      }
    }
  }
  assert.deepEqual(offenders, [], "self-referencing variables: " + offenders.join(", "));
});

test("the app uses one typeface family (no Arial/Helvetica in page styles)", () => {
  const offenders = [];
  for (const f of readdirSync(join(root, "assets")).filter((f) => f.endsWith(".css"))) {
    const css = readFileSync(join(root, "assets", f), "utf8");
    if (/font-family:\s*(Arial|Helvetica)(?![\w-])/i.test(css)) offenders.push(f);
  }
  assert.deepEqual(offenders, [], "stray font stacks: " + offenders.join(", "));
});

test("every page shell has a reading width, so nothing stretches on a desktop", () => {
  const base = readFileSync(join(root, "assets", "base.css"), "utf8");
  assert.match(base, /max-width:\s*680px/, "the feed must have a max width");
  assert.match(base, /min-width:\s*768px/, "there must be a desktop breakpoint");
});

test("shared page chrome is defined once, in base.css", () => {
  const pageSheets = ["home.css", "messages.css", "group-buys.css"];
  for (const selector of [".nav-btn", ".nav-icon", ".create-circle", ".toast.show"]) {
    const base = readFileSync(join(root, "assets", "base.css"), "utf8");
    assert.ok(base.includes(selector + " {"), `${selector} must live in base.css`);
    for (const sheet of pageSheets) {
      const css = readFileSync(join(root, "assets", sheet), "utf8");
      assert.ok(
        !new RegExp("(^|\\})\\s*" + selector.replace(".", "\\.") + "\\s*\\{").test(css),
        `${selector} is duplicated in ${sheet}`,
      );
    }
  }
});

/* ---------- links and navigation must never fall back to browser defaults ---------- */

test("base.css resets link colour and underline", () => {
  const base = readFileSync(join(root, "assets", "base.css"), "utf8");
  assert.match(base, /(^|\n)a \{[^}]*color: inherit;/, "links must inherit colour");
  assert.match(
    base,
    /(^|\n)a \{[^}]*text-decoration: none;/,
    "links must not underline by default",
  );
});

test("the navigation is safe even if a page sheet has no link rule", () => {
  const base = readFileSync(join(root, "assets", "base.css"), "utf8");
  const nav = base.slice(base.indexOf(".nav-btn {"), base.indexOf(".nav-btn {") + 400);
  assert.match(nav, /text-decoration: none/, ".nav-btn must set its own text-decoration");
  assert.match(nav, /cursor: pointer/, ".nav-btn must look clickable");
});

test("no gradient is flattened to a single colour", () => {
  const offenders = [];
  for (const f of readdirSync(join(root, "assets")).filter((f) => f.endsWith(".css"))) {
    const css = readFileSync(join(root, "assets", f), "utf8");
    for (const m of css.matchAll(/linear-gradient\(([^)]*)\)/g)) {
      const stops = m[1].match(/var\(--[a-z0-9-]+\)|#[0-9a-f]{3,8}/gi) || [];
      if (stops.length > 1 && new Set(stops).size === 1)
        offenders.push(`${f}: ${m[0].slice(0, 50)}`);
    }
  }
  assert.deepEqual(offenders, [], "flat gradients (invisible shimmer): " + offenders.join(", "));
});

/* ---------- no data read may sit silent for ever ---------- */

const pageModules = ["home.js", "group-buys.js", "messages.js", "dealer-page.js"];

test("every page that reads the database sets a deadline on that read", () => {
  const missing = pageModules.filter((f) => {
    const src = readFileSync(join(root, "assets", f), "utf8");
    return !/TIMEOUT_MS\s*=\s*\d{4,}/.test(src) && !/FEED_TIMEOUT_MS/.test(src);
  });
  assert.deepEqual(
    missing,
    [],
    "a silent database would shimmer for ever in: " + missing.join(", "),
  );
});

test("a failed read offers a way to try again rather than only a reload", () => {
  const gb = readFileSync(join(root, "assets", "group-buys.js"), "utf8");
  const msgs = readFileSync(join(root, "assets", "messages.js"), "utf8");
  const home = readFileSync(join(root, "assets", "home.js"), "utf8");
  assert.match(gb, /retryList/, "group buys must offer a normal retry");
  assert.match(msgs, /retryInbox/, "messages must offer a normal retry");
  assert.match(home, /data-action="retryFeed"/, "the feed must offer a normal retry");
});

/* ---------- a dropped database socket must be noticed ---------- */

test("Firebase owns socket recovery and pages observe its connection state", () => {
  const core = readFileSync(join(root, "assets", "core.js"), "utf8");
  assert.match(core, /\.info\/connected/, "core.js observes the SDK connection signal");
  assert.match(core, /onConnectionRestored/, "pages react when Firebase reconnects");
  const code = core.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(code, /goOffline|goOnline|reconnectDatabase/, "the app must not rebuild the socket itself");
});

test("a page is told when the data layer is down, and told when it is back", () => {
  const session = readFileSync(join(root, "assets", "session.js"), "utf8");
  assert.match(session, /markDataDown/, "session.js must expose markDataDown");
  assert.match(session, /markDataUp/, "session.js must expose markDataUp");
  const home = readFileSync(join(root, "assets", "home.js"), "utf8");
  assert.match(home, /onConnectionRestored\(/, "home must re-ask when the socket returns");
  const gb = readFileSync(join(root, "assets", "group-buys.js"), "utf8");
  assert.match(gb, /onConnectionRestored\(/, "group buys must re-ask when the socket returns");
});

test("a page that recovers can dismiss the boot error card", () => {
  const session = readFileSync(join(root, "assets", "session.js"), "utf8");
  assert.match(session, /function clearError\(\)/, "session.js must expose clearError()");
  assert.match(session, /clearError: clearError/, "clearError must be exported on GNSession");
  assert.match(
    session,
    /markBoot\("ready", "auth"\);\s*\n\s*\/\*[\s\S]{0,120}?\*\/\s*\n\s*clearError\(\);|clearError\(\);/,
    "a successful boot must retire a card raised during a slow start",
  );
});

test("the feed and list listeners are restarted when nothing loaded", () => {
  const home = readFileSync(join(root, "assets", "home.js"), "utf8");
  const gb = readFileSync(join(root, "assets", "group-buys.js"), "utf8");
  assert.match(home, /retryFeedIfHung/, "home must be able to re-ask after a failed first attempt");
  assert.match(home, /addEventListener\("online"/, "home must wake up when the connection returns");
  assert.match(gb, /retryListIfHung/, "group buys must be able to re-ask");
});

test("page JavaScript is never cached for longer than the page that imports it", () => {
  const headers = readFileSync(join(root, "_headers"), "utf8");
  const assetBlock = headers.slice(headers.indexOf("/assets/*"));
  const caches = [...assetBlock.matchAll(/max-age=(\d+)/g)].map((m) => Number(m[1]));
  assert.ok(caches.length > 0, "/assets/* must declare a Cache-Control");
  assert.ok(
    caches.every((n) => n === 0),
    "/assets/* must revalidate (max-age=0): a day-old module can be out of step with its page",
  );
});

/* ---------- pagination direction and the reconnect watchdog ---------- */

test("the feed asks for the NEWEST page, never the oldest", () => {
  const home = readFileSync(join(root, "assets", "home.js"), "utf8");
  const gb = readFileSync(join(root, "assets", "group-buys.js"), "utf8");
  for (const [name, src] of [
    ["home.js", home],
    ["group-buys.js", gb],
  ]) {
    assert.doesNotMatch(
      src,
      /orderByChild\("created"\),\s*limitToFirst/,
      `${name}: orderByChild sorts ascending, so limitToFirst returns the OLDEST page`,
    );
    assert.match(src, /limitToLast\(size\)/, `${name}: the newest page must be limitToLast`);
  }
});

test("the older-page query is endBefore + limitToLast and passes the compound key", () => {
  const home = readFileSync(join(root, "assets", "home.js"), "utf8");
  const gb = readFileSync(join(root, "assets", "group-buys.js"), "utf8");
  for (const [name, src] of [
    ["home.js", home],
    ["group-buys.js", gb],
  ]) {
    assert.match(
      src,
      /endBefore\(boundary\.value,\s*boundary\.key\)/,
      `${name}: the bound must carry value + compound key`,
    );
    assert.doesNotMatch(
      src,
      /endBefore\(boundary\.created,\s*boundary\.id\)/,
      `${name}: a bare id drops rows sharing a millisecond`,
    );
  }
});

test("the cursor is dropped when the database returns a short page", () => {
  const home = readFileSync(join(root, "assets", "home.js"), "utf8");
  // the guard is now expressed through boundaryFor(merged, exhausted): a short page or an
  // add-nothing page exhausts the feed and drops the cursor, so "Load more" disappears.
  assert.match(
    home,
    /cursor = boundaryFor\(posts, older\.length < PAGE_SIZE \|\| added === 0\);/,
    "home must stop paging at a short page",
  );
  assert.match(
    home,
    /cursor = boundaryFor\(posts, newest\.length < PAGE_SIZE && older\.length === 0\);/,
    "a short first page must not open a cursor",
  );
  const gb = readFileSync(join(root, "assets", "group-buys.js"), "utf8");
  assert.match(
    gb,
    /cursor = older\.length >= PAGE_SIZE && added > 0/,
    "group buys must stop paging at a short page",
  );
});

test("nothing promises a post count the database cannot know", () => {
  const home = readFileSync(join(root, "assets", "home.js"), "utf8");
  assert.doesNotMatch(
    home,
    /\$\{left\} left/,
    "the number of posts left is unknown with database paging",
  );
});

test("the connection listener is installed once for the page lifetime", () => {
  const core = readFileSync(join(root, "assets", "core.js"), "utf8");
  assert.match(core, /function watchConnectivity\(\)/);
  assert.match(core, /if \(stopConnectivity\) return/);
  assert.match(core, /watchConnectivity\(\);/);
  const code = core.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(code, /goOffline|goOnline/);
});

test("the load-more guard lives in exactly one place", () => {
  /* The shipped bug: loadMore() set `loadingOlder = true` and then called loadOlderPage(), whose
     first line refuses the call when that flag is set. "Load more" fetched nothing, ever. */
  const home = readFileSync(join(root, "assets", "home.js"), "utf8");
  assert.doesNotMatch(
    home,
    /loadingOlder = true;\s*renderFeed\(\);\s*\/\/ shows[\s\S]{0,80}await loadOlderPage\(\)/,
    "loadMore must not pre-set the flag that loadOlderPage checks",
  );
  const gb = readFileSync(join(root, "assets", "group-buys.js"), "utf8");
  assert.doesNotMatch(
    gb,
    /loadingOlder = true;\s*render\(\);[\s\S]{0,80}await loadOlderGroups\(\)/,
    "group buys must not pre-set the flag either",
  );
  assert.match(home, /async function loadMore\([\s\S]{0,1200}?if \(loadingOlder \|\| !cursor\) return;/);
  assert.match(gb, /async function loadMore\([\s\S]{0,1200}?if \(!cursor \|\| loadingOlder\) return;/);
});


test("read-only API requests share only overlapping in-flight work", () => {
  const core = readFileSync(join(root, "assets", "core.js"), "utf8");
  assert.match(core, /export function apiRead\(/);
  assert.match(core, /const existing = inFlightReads\.get\(key\)/);
  assert.match(core, /inFlightReads\.delete\(key\)/);
  assert.match(core, /api\(path, body, options\)/);
  assert.match(core, /never cache a completed response/i);
});
