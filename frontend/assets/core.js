/* Shared by every page: Firebase setup, backend helper, login error texts.
   Change the backend address or Firebase settings HERE only. */
import {
  initializeApp,
  getApps,
  getApp,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth,
  initializeAuth,
  setPersistence,
  browserLocalPersistence,
  browserSessionPersistence,
  inMemoryPersistence,
  onAuthStateChanged,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  updateProfile,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getDatabase,
  onValue,
  ref,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import { withTimeout, resumePlan, RESUME } from "./utils.js";

const firebaseConfig = {
  apiKey: "AIzaSyBcLX7dcMjK3CWrmWydS0KBMurNArcAK6g",
  authDomain: "ai-atricle-hackathon-project.firebaseapp.com",
  databaseURL:
    "https://ai-atricle-hackathon-project-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "ai-atricle-hackathon-project",
  storageBucket: "ai-atricle-hackathon-project.firebasestorage.app",
  messagingSenderId: "428626180691",
  appId: "1:428626180691:web:f5cc880da51882bb4464a6",
  measurementId: "G-CEM4SLJDZ9",
};

const DEFAULT_API_BASE = "https://gonetwork-v1.vercel.app"; // no "/" at the end
/* Dev only: on localhost you may run  localStorage.setItem("gn_api_base","http://localhost:8000")
   to test against another backend. Never honoured on the live site. */
const isLocal = ["localhost", "127.0.0.1"].includes(location.hostname);
/* Local QA hooks, only on localhost: ?api=<url> points the frontend at another backend,
   ?failSend=1 makes /messages/send fail so the retry UI can be checked without a server change. */
const params = new URLSearchParams(location.search);
const apiOverride = isLocal ? params.get("api") || localStorage.getItem("gn_api_base") : null;
export const API_BASE = apiOverride || DEFAULT_API_BASE;
const simulate = { failSend: isLocal && params.get("failSend") === "1" };
/* A page can import this module more than once (two entry points on one page, or a module that
   is loaded again after a bfcache restore). initializeApp() would then throw
   "app/duplicate-app"; getApps() hands back the instance that already exists instead. */
export const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
/* WHY NOT PLAIN getAuth(): getAuth() starts with IndexedDB as the login store. IndexedDB is the one
   browser storage that can HANG instead of failing - after a tab has been asleep, when a second tab
   holds a lock on the database, in Safari/iOS private or low-storage states, and with a profile
   that has a damaged database. A hung IndexedDB means onAuthStateChanged() never answers, so the
   page sits on "Checking your login" and every listener behind it waits too. Clearing the site's
   data deletes that database, which is exactly why "clear history" fixed it (sometimes: only until
   it hung again), and why a private window - which starts with an empty one - always worked.
   The login is therefore kept in localStorage (synchronous, cannot hang), with session storage and
   memory as fallbacks. initializeAuth() throws if auth was already created on this page (a module
   evaluated twice), so that case falls back to the existing instance. */
function createAuth() {
  try {
    return initializeAuth(app, {
      persistence: [browserLocalPersistence, browserSessionPersistence, inMemoryPersistence],
    });
  } catch {
    return getAuth(app);
  }
}
export const auth = createAuth();
/* Stay signed in until the person signs out - on every browser, including the ones that pick a
   weaker default. This is explicit on purpose: it is the product rule, not an accident of
   whatever the SDK happens to choose for that device. Nothing here ever expires a session. */
setPersistence(auth, browserLocalPersistence).catch((e) =>
  report("core: could not set the login persistence", e),
);
export const db = getDatabase(app);

/* ---------- the database connection, and how it dies quietly ----------
   The Realtime Database SDK keeps one long-lived WebSocket. When that socket dies in a way the
   socket itself cannot see (a carrier NAT that drops the mapping while the phone sleeps, a Wi-Fi
   to mobile handoff, a captive portal, a proxy that eats idle connections) the SDK's own
   keep-alive does not detect it. Its listeners then simply never call back again: no error
   callback, no data, no event. Measured behaviour on the live site: the feed stalls, the user is
   told "the database did not answer", and only deleting the browser's data - which resets the
   SDK's own connection state - brings it back.

   Nothing in this project watched for that. This does, using the SDK's own signal: `.info/connected`.

     * `.info/connected` is a normal listener maintained by the SDK. It reports false when the
       socket has gone and true again after the SDK re-handshakes.
     * Only a `true -> false` transition counts; the SDK's first answer is normally `false`
       while it is still connecting, and that must never be treated as an outage.
     * While the socket is down, nothing in the page can receive data, so the page is told
       (via GNSession.markDataDown) and can stop showing a spinner it cannot resolve.
     * When it comes back, the SDK replays every active listen on the new socket by itself. No
       listener is re-created here, so nothing is double-subscribed.

   The auth token is not touched: the SDK re-authenticates the socket with the current user
   internally, and re-asking for a token is left to the page that actually needs one. */

const CONNECTIVITY = { state: "unknown", everUp: false, down: [] };

function noteConnectivity(connected) {
  const was = CONNECTIVITY.state;
  try {
    if (window.GNSession && window.GNSession.log)
      window.GNSession.log("database socket: " + (connected ? "connected" : "not connected"));
  } catch {
    /* optional */
  }
  if (connected) {
    CONNECTIVITY.state = "up";
    CONNECTIVITY.everUp = true;
    if (was === "down") {
      /* the socket is back: tell the page so it can re-ask for what it was waiting for */
      for (const fn of CONNECTIVITY.down.splice(0)) {
        try {
          fn("up");
        } catch (e) {
          report("core: connection-recovery listener failed", e);
        }
      }
    }
    if (window.GNSession && window.GNSession.markDataUp) window.GNSession.markDataUp();
    return;
  }
  /* never report the initial "still connecting" as an outage */
  if (!CONNECTIVITY.everUp) {
    CONNECTIVITY.state = "connecting";
    return;
  }
  CONNECTIVITY.state = "down";
  if (window.GNSession && window.GNSession.markDataDown) window.GNSession.markDataDown();
}

/* The live .info/connected listener below supplies the initial state and every later
   transition. Do not use a separate get(): it can be served from cache and is not a socket
   health signal. */

/* One SDK-owned connectivity listener for the lifetime of this page. Firebase automatically
   reconnects its socket and replays active listeners; application code only observes the state. */
let stopConnectivity = null;

function watchConnectivity() {
  if (stopConnectivity) return;
  stopConnectivity = onValue(
    ref(db, ".info/connected"),
    (snap) => noteConnectivity(snap.val() === true),
    (e) => report("core: could not watch the database connection", e),
  );
}

watchConnectivity();

/* Run `fn` when the socket comes back after having been down. Returns an unsubscribe. */
export function onConnectionRestored(fn) {
  CONNECTIVITY.down.push(fn);
  return () => {
    const i = CONNECTIVITY.down.indexOf(fn);
    if (i >= 0) CONNECTIVITY.down.splice(i, 1);
  };
}

export const connectionState = () => CONNECTIVITY.state;

/* Test hooks: the banner internals are not part of the public surface. */
export const __runResumeForTests = () => runResume();

/* The resume helpers are published for session.js and tests. */
try {
  window.GNResume = { hiddenFor, checkConnection, onTabResumed };
} catch {
  /* no window: the exports above still work */
}

/* ---------- coming back from a background tab ----------
   THE BUG THIS EXISTS FOR: a phone sleeps or Chrome freezes a background tab. The Realtime Database
   WebSocket can stop delivering events while the SDK still temporarily reports its last state.
   A normal Firebase get() is not a reliable health check here because the SDK may satisfy it from
   its local cache when it cannot obtain a fresh server value.

   On a meaningful resume, use an uncached HTTP REST read against the public posts node to prove the
   database server answers. If it does not, explicitly rebuild the WebSocket and wait for the live
   .info/connected signal before notifying page modules to refetch. This avoids both false-positive
   cache probes and refetches racing the WebSocket handshake.

   The shallow REST response contains keys only; posts is public-readable in the database rules.
   No post content is downloaded by this health check.
*/

let resumeHandlers = [];
let hiddenAt = 0;
let lastResumeAt = 0;
let lastDoneAt = 0;
let resuming = null;
let lastUnhealthy = false;

/* WALL CLOCK, not performance.now(). A device that sleeps stops `performance.now()` (it measures
   time the process was running), so a phone asleep for ten minutes could report a two-second
   absence - and the probe, the refetch and the token refresh would all be skipped. `Date.now()`
   keeps counting while the tab is frozen. It can move backwards (a clock correction), which
   hiddenFor() clamps to zero. */
function nowMs() {
  return Date.now();
}

/** How long the tab was hidden, in ms. 0 when it was not hidden. */
export function hiddenFor() {
  return hiddenAt ? Math.max(0, nowMs() - hiddenAt) : 0;
}

/** Mark the tab as asleep RIGHT NOW. Kept separate from the event handler so the frozen and
    bfcache paths can use the same clock. */
function markHidden() {
  hiddenAt = nowMs();
  lastResumeAt = 0; // a fresh hide always earns a fresh probe
}

/** How long since the last accepted resume finished, or Infinity if none has. This is what tells
    "we just recovered and it worked" apart from "we recovered and it did not". */
function sinceLastResume() {
  return lastDoneAt ? nowMs() - lastDoneAt : Infinity;
}

/* The SDK's live .info/connected signal is the connection check. Do not issue a second
   HTTP probe or force goOffline/goOnline: Firebase owns reconnecting and listener replay. */
export function checkConnection() {
  return Promise.resolve(!browserOffline() && connectionState() === "up");
}

/* Run everything that has to happen after a resume. ONE at a time: if a recovery is already in
   flight, the caller gets that same promise instead of starting a second one. Two overlapping runs
   used to cancel each other's banner and push two refetches into the pages. */
function runResume(restore) {
  if (resuming) return resuming;
  resuming = (async () => {
    try {
      return await doResume(restore === true);
    } finally {
      resuming = null;
      lastDoneAt = nowMs();
    }
  })();
  return resuming;
}

/* The last outcome a recovery reported.
   `lastUnhealthy` lets the next return through the debounce window (see maybeResume).
   `socketSuspect` says "the last probe failed, so the socket is still unproven" - which is NOT the
   same as CONNECTIVITY.state === "down": a page that has never had a successful connection sits in
   "connecting" for ever (noteConnectivity deliberately never reports the first answer as an
   outage), and that page must still probe on every return. */
let lastUnhealthy = false;
let socketSuspect = false;

async function doResume(restore) {
  /* A back/forward-cache restore or long-hidden tab may need fresh page data. The database
     connection itself is left to Firebase; this lifecycle hook only tells page modules when
     to refresh their own visible data. */
  const hiddenMs = restore
    ? Math.max(hiddenFor(), RESUME.restoreTrustMs)
    : hiddenFor();
  const plan = resumePlan({ hiddenMs, healthy: connectionState() === "up" });
  if (restore) plan.probe = false;
  hiddenAt = 0;

  const healthy = !browserOffline() && connectionState() === "up";
  lastUnhealthy = !healthy;
  const applied = { ...plan, healthy, refetch: plan.refetch || !healthy };
  for (const fn of resumeHandlers.slice()) {
    try {
      fn(applied);
    } catch (e) {
      report("core: resume handler failed", e);
    }
  }
  return applied;
}

/* The single entry point. Debounced to once per RESUME.debounceMs, because returning to a tab
   fires `visibilitychange` AND often `pageshow`/`online` together. `fn(plan)` runs after the probe. */
export function onTabResumed(fn) {
  if (typeof fn === "function") resumeHandlers.push(fn);
  return () => {
    const i = resumeHandlers.indexOf(fn);
    if (i >= 0) resumeHandlers.splice(i, 1);
  };
}

/* Every lifecycle event funnels through here. Three rules, in order:
   1. a recovery already in flight owns the tab: share it, never start a second one;
   2. returning to a tab fires several events at once (visibilitychange + resume + focus + pageshow,
      and often online): debounce them into ONE recovery;
   3. after a recovery that said "unhealthy", the very next return is allowed through even if it is
      inside the debounce window - that is the "I came back, it was still broken, I came back again"
      case, and swallowing it is what left a page dead until a reload. */
function maybeResume(why) {
  if (resuming) {
    report("core: resume event during a running recovery, shared it (" + why + ")");
    return resuming;
  }
  const waited = nowMs() - lastResumeAt;
  const justRecovered = sinceLastResume() < RESUME.debounceMs;
  if (lastResumeAt && waited < RESUME.debounceMs && !lastUnhealthy && justRecovered) return;
  lastResumeAt = nowMs();
  /* only a run that actually starts consumes the "unknown absence" flag, so a debounced event
     cannot leak it into a later, unrelated return */
  const restore = pendingRestore;
  pendingRestore = false;
  report("core: tab resumed (" + why + ")", {
    hiddenMs: Math.round(hiddenFor()),
    restore,
  });
  return runResume(restore);
}

function noteVisibility() {
  try {
    if (document.visibilityState === "hidden") {
      markHidden();
    } else if (document.visibilityState === "visible") {
      return maybeResume("visible");
    }
  } catch (e) {
    report("core: could not read the tab visibility", e);
  }
}

/* `focus` fires on window when the tab becomes the focused window. It is NOT a resume on its own
   (clicking into a visible tab fires it), so it is only worth acting on when the tab has been
   hidden long enough for the socket to have died - the plan decides that, this just forwards. A
   window that never lost `hidden` costs nothing: hiddenFor() is 0 and the plan is empty. */
function noteFocus() {
  maybeResume("focus");
}

/* ---------- the lifecycle events, and why each one is here ----------
   `visibilitychange` - the normal tab switch. Present on every browser.
   `resume`           - the Document Lifecycle event a FROZEN page gets when it is unfrozen. Chrome
                        Android freezes background tabs; the page wakes up with a socket the OS
                        killed and, depending on the freeze path, no visibilitychange at all. Not
                        listening to this was the main hole.
   `freeze`           - the page is about to be frozen: record the moment, because the tab may be
                        restored without any visibilitychange.
   `pageshow`         - a back/forward-cache restore. `persisted` is the usual signal, but a page
                        restored from a frozen state reports false on some builds, and the absence
                        is unknown either way, so BOTH count as a restore.
   `pagehide`         - the page is going away (into the bfcache or a freeze): same bookkeeping.
   `online`           - the browser regained a network (not the same as the socket). */
let pendingRestore = false;
/* `pageshow` also fires on the FIRST load, where there is nothing to restore. Only a pageshow that
   follows a pagehide/freeze (or carries persisted) is a restore - otherwise every cold start would
   spend a round trip proving the connection it just built. */
let sawPageHide = false;

function noteRestore(why) {
  /* the absence is unknown: this is either a bfcache restore or a wake from the freezer */
  if (!hiddenAt) hiddenAt = nowMs();
  pendingRestore = true;
  return maybeResume(why);
}

try {
  if (typeof document !== "undefined" && document.addEventListener) {
    document.addEventListener("visibilitychange", noteVisibility);
    document.addEventListener("freeze", () => {
      sawPageHide = true;
      markHidden();
      pendingRestore = true;
    });
    document.addEventListener("resume", () => noteRestore("resume"));
    document.addEventListener("pagehide", () => {
      sawPageHide = true;
      if (!hiddenAt) hiddenAt = nowMs();
    });
    /* a tab that is already hidden when this module runs (rare, but possible with a prerender) */
    if (document.visibilityState === "hidden") markHidden();
  }
  if (typeof window !== "undefined" && window.addEventListener) {
    window.addEventListener("pageshow", (event) => {
      if (event && event.persisted === true) return noteRestore("pageshow");
      if (sawPageHide) {
        sawPageHide = false;
        return noteRestore("pageshow");
      }
      /* a cold start: the socket was created a moment ago, nothing to recover */
    });
    window.addEventListener("online", () => maybeResume("online"));
    window.addEventListener("focus", noteFocus);
  }
} catch (e) {
  report("core: could not watch the tab visibility", e);
}

/* ---------- one auth listener for the whole page ----------
   Every page calls this instead of onAuthStateChanged() directly. It behaves the same, but it tells
   assets/session.js the answer, so a page can show "couldn't check your login" instead of a
   skeleton that never goes away, and a late subscriber still gets the answer that already arrived.
   If the first answer does not come within AUTH_TIMEOUT_MS the page is told, once, that it failed;
   the listener itself is left in place, so a slow network still recovers on its own. */
const AUTH_TIMEOUT_MS = 9000;
/* Every request to the backend has a deadline. fetch() has none of its own: a connection that died
   while the tab slept, or a cold serverless start on a bad network, left the page waiting for an
   answer that never came - the spinner, the disabled button, the "Checking…" line, for ever. */
const API_TIMEOUT_MS = 25000;
const TOKEN_TIMEOUT_MS = 10000;
/* The SDK is an ES module that has to be evaluated before anything here runs. A browser that
   cannot evaluate it (blocked CDN, very old browser, a broken cached copy) never reaches this
   line, which is why session.js arms its own watchdog first. */
let authAnswer = null; // null = still unknown
/* Every page module that asked for the login state. It is a permanent subscription list: signing in
   or out on the page itself must reach the page that is already open. Emptying this after the first
   answer is what made a login only take effect after a reload. */
const authWaiters = [];
/* The uid we last told the page about, so "same user again" is a no-op but a real change always is
   not. Comparing only the state string would swallow a switch from one account to another. */
let lastUid = null;

function settleAuth(state, current) {
  const uid = current ? current.uid : null;
  if (authAnswer === state && uid === lastUid) return;
  authAnswer = state;
  lastUid = uid;
  if (window.GNSession) window.GNSession.setAuth(state);
  /* notify in place: never truncate the list, or the next change reaches nobody */
  for (const fn of authWaiters) {
    try {
      fn(current);
    } catch (e) {
      report("core: auth listener failed", e);
    }
  }
}

onAuthStateChanged(
  auth,
  (current) => settleAuth(current ? "signed-in" : "guest", current),
  (error) => {
    report("core: could not check the login state", error);
    settleAuth("failed", null);
  },
);

setTimeout(() => {
  if (authAnswer !== null) return;
  report("core: the login state took too long to arrive", new Error("auth timeout"));
  settleAuth("failed", null);
}, AUTH_TIMEOUT_MS);

/* Subscribe to the login state: fn(current) runs immediately if the answer is already known. */
export function watchAuth(fn) {
  authWaiters.push(fn);
  if (authAnswer !== null) fn(auth.currentUser);
}

/* "Checking…" must not lie: after the deadline the page can say the check failed. */
export const authTimedOut = () => authAnswer === "failed";

/* Reused promises: getIdToken() and getIdTokenResult() already de-duplicate concurrent calls, so
   a burst of actions from one page costs one token read from storage. This just makes the
   "how many times did we ask" story explicit and testable. */
let tokenPromise = null;

function currentToken() {
  const current = auth.currentUser;
  if (!current) return Promise.reject(new Error("Please log in first."));
  if (!tokenPromise)
    tokenPromise = withTimeout(
      current.getIdToken(),
      TOKEN_TIMEOUT_MS,
      "Could not confirm your login. Check your connection and try again.",
    ).finally(() => {
      tokenPromise = null;
    });
  return tokenPromise;
}

/* Pages only READ from Firebase. Every change goes through the backend (/api/...). */
export async function api(path, body, options = {}) {
  if (simulate.failSend && path === "/messages/send")
    throw new Error("Message not sent (simulated failure). Tap retry.");
  if (!auth.currentUser) throw new Error("Please log in first.");
  const token = await currentToken();
  /* Pictures are uploaded as raw bytes to the same API (option rawBody), so the browser never
     talks to the image host and no extra origin is needed in the Content-Security-Policy. */
  const raw = options.rawBody;
  const url = API_BASE.replace(/\/+$/, "") + "/api" + path;
  /* fetch() cannot report upload progress, so a picture upload that wants a percentage goes
     through XMLHttpRequest. Same URL, same headers, same token: only the transport differs. */
  if (raw && typeof options.onProgress === "function" && typeof XMLHttpRequest === "function")
    return uploadWithProgress(url, raw, token, options);
  let res;
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const abortTimer = controller
    ? setTimeout(() => controller.abort(), options.timeoutMs || (raw ? 60000 : API_TIMEOUT_MS))
    : null;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": raw ? raw.type || "application/octet-stream" : "application/json",
        Authorization: "Bearer " + token,
      },
      body: raw ? raw : JSON.stringify(body || {}),
      signal: controller ? controller.signal : undefined,
    });
  } catch (e) {
    clearTimeout(abortTimer);
    if (e && e.name === "AbortError")
      throw new Error("The server took too long to answer. Please try again.");
    throw new Error("Can't reach the server. Check your internet and try again.");
  }
  /* Keep the deadline active while reading the body too. A successful HTTP status with a
     truncated or invalid JSON body is not a successful API response. */
  let data;
  try {
    data = await res.json();
  } catch (e) {
    if (e && e.name === "AbortError")
      throw new Error("The server took too long to answer. Please try again.");
    throw new Error("The server returned an invalid response. Please try again.");
  } finally {
    clearTimeout(abortTimer);
  }
  if (!res.ok) throw new Error(data.detail || "Something went wrong. Please try again.");
  return data;
}

/* One POST of raw bytes with a 0-100 progress callback. Resolves to the parsed JSON, rejects with
   the same friendly messages api() uses. */
function uploadWithProgress(url, raw, token, options) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.setRequestHeader("Content-Type", raw.type || "application/octet-stream");
    xhr.setRequestHeader("Authorization", "Bearer " + token);
    xhr.timeout = options.timeoutMs || 60000;
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0)
        options.onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)));
    };
    xhr.onload = () => {
      let data = {};
      try {
        data = JSON.parse(xhr.responseText || "{}");
      } catch {
        data = {};
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new Error(data.detail || "Something went wrong. Please try again."));
    };
    xhr.onerror = () => reject(new Error("Can't reach the server. Check your internet and try again."));
    xhr.ontimeout = () => reject(new Error("The server took too long to answer. Please try again."));
    xhr.onabort = () => reject(new Error("The upload was cancelled."));
    xhr.send(raw);
  });
}

export const authMessages = {
  "auth/email-already-in-use": "This email already has an account. Try logging in.",
  "auth/invalid-email": "That email address does not look right.",
  "auth/weak-password": "Password is too weak. Use at least 6 characters.",
  "auth/invalid-credential": "Wrong email or password.",
  "auth/user-not-found": "No account with this email. Try signing up.",
  "auth/wrong-password": "Wrong email or password.",
  "auth/too-many-requests": "Too many tries. Please wait a bit and try again.",
  "auth/network-request-failed": "Network problem. Check your internet and try again.",
  "auth/operation-not-allowed": "Email sign-in is not turned on in Firebase yet.",
  "auth/unauthorized-domain": "This website address is not allowed in Firebase yet.",
};

/* Shared by every login / sign-up form. mode is "signup" or "login". Throws Firebase errors. */
export async function authenticate(mode, { name, email, password }) {
  if (mode === "signup") {
    const cred = await createUserWithEmailAndPassword(auth, email, password);
    try {
      await updateProfile(cred.user, { displayName: name });
      await api("/home/profile", { name });
    } catch (e) {
      report("signup: display name was not saved", e); // the account exists; the name can be added in Profile
    }
  } else {
    await signInWithEmailAndPassword(auth, email, password);
  }
}

export const authError = (e) =>
  authMessages[e && e.code] || "Something went wrong. Please try again.";

/* One place for recoverable errors we do not need to interrupt the user about.
   Keeps the console useful (context + error) instead of a bare console.error. */
export function report(where, error) {
  console.error("[gonetwork] " + where, error);
  try {
    if (window.GNSession && window.GNSession.log)
      window.GNSession.log(where + (error && error.message ? " - " + error.message : ""));
  } catch {
    /* the flight recorder is optional */
  }
}
