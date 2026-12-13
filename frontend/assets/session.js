/* assets/session.js — one place that decides "who is logged in", with deadlines.
 *
 * Why this exists: every page used to call onAuthStateChanged() and wait forever. The Firebase
 * SDK is fetched from gstatic.com at runtime, so on a flaky network, a blocked CDN, an old cached
 * page, or a repeated module evaluation the callback may never fire. The page then sat on
 * "Checking your login" / "Checking…" indefinitely, and tapping a link did nothing because the
 * page was still waiting for a script.
 *
 * This module cannot remove that wait, but it puts a deadline on it:
 *   * a page that is still frozen after WATCHDOG_MS shows the same visible error card as a failed
 *     module, so the user is never left staring at a skeleton;
 *   * auth / database listeners register here, so every page reports the same state, and a
 *     dependency that never loads is reported as such instead of as "still checking".
 *
 * Nothing here decides permissions: it only changes what the user sees while waiting.
 */
(function () {
  var WATCHDOG_MS = 8000; // when "still checking" stops being believable

  var status = {
    page: (function () {
      var f = (location.pathname.split("/").pop() || "index.html").replace(/\.html$/, "");
      return f || "index";
    })(),
    auth: "pending", // pending | signed-in | guest | failed
    data: {}, // name -> "pending" | "ready" | "failed"
  };

  var waiting = []; // per-page callbacks that want to know when auth resolves

  /* ---------- a flight recorder ----------
     "It doesn't work after I come back to the tab" cannot be diagnosed from a description: the
     cause is in the sequence (hidden -> frozen -> shown -> what did auth / the database say?).
     Every page keeps the last 80 events here. The error card prints them, and ?debug=1 shows them
     live, so one screenshot says which step stalled. Nothing is sent anywhere. */
  var t0 = Date.now();
  var logBuf = [];
  var LOG_KEY = "gn:log";
  var previousLog = "";
  try {
    previousLog = localStorage.getItem(LOG_KEY) || "";
  } catch (e) {
    /* private mode */
  }
  function log(msg) {
    try {
      var text = typeof msg === "string" ? msg : String(msg && msg.message ? msg.message : msg);
      var stamp = new Date().toTimeString().slice(0, 8);
      logBuf.push(stamp + " +" + ((Date.now() - t0) / 1000).toFixed(0) + "s  " + text.slice(0, 160));
      if (logBuf.length > 80) logBuf.shift();
      /* kept across a reload: the page that got stuck is usually reloaded before anyone can look */
      try {
        localStorage.setItem(LOG_KEY, logBuf.slice(-40).join("\n"));
      } catch (e) {
        /* storage full or blocked */
      }
    } catch (e) {
      /* logging must never break a page */
    }
  }
  function dump() {
    var s = status;
    return (
      "page=" + s.page + " auth=" + s.auth + " boot=" + document.documentElement.getAttribute("data-boot") +
      " conn=" + document.documentElement.getAttribute("data-conn") + " online=" + navigator.onLine +
      " vis=" + document.visibilityState + "\nua=" + navigator.userAgent + "\n\n" + logBuf.join("\n") +
      (previousLog ? "\n\n--- the previous load of this page ---\n" + previousLog : "")
    );
  }
  log("page start " + location.pathname);
  document.addEventListener("visibilitychange", function () {
    log("visibility: " + document.visibilityState);
  });
  window.addEventListener("pageshow", function (e) {
    log("pageshow persisted=" + !!(e && e.persisted));
  });
  window.addEventListener("pagehide", function () {
    log("pagehide");
  });
  window.addEventListener("online", function () {
    log("browser online");
  });
  window.addEventListener("offline", function () {
    log("browser offline");
  });
  document.addEventListener("resume", function () {
    log("lifecycle: resume");
  });
  document.addEventListener("freeze", function () {
    log("lifecycle: freeze");
  });
  window.addEventListener("error", function (e) {
    log("ERROR " + (e && e.message ? e.message : "script/resource failed") + (e && e.filename ? " @" + e.filename.split("/").pop() + ":" + e.lineno : ""));
  }, true);
  var panelOn = false;
  function showPanel() {
    if (panelOn || !document.body) return;
    panelOn = true;
    {
      var box = document.createElement("pre");
      box.style.cssText =
        "position:fixed;left:0;right:0;bottom:0;max-height:40vh;overflow:auto;margin:0;padding:6px;font:11px/1.35 monospace;background:#000c;color:#9f9;z-index:99999;white-space:pre-wrap";
      document.body.appendChild(box);
      setInterval(function () {
        box.textContent = dump();
        box.scrollTop = box.scrollHeight;
      }, 1000);
    }
  }
  if (/[?&]debug=1/.test(location.search))
    document.addEventListener("DOMContentLoaded", showPanel);
  /* No reload needed: tap the empty space in the top bar 5 times quickly on a stuck page to open the log. */
  var taps = [];
  document.addEventListener("click", function (e) {
    /* only the empty part of the bar counts: the logo and the avatar are links and must still work */
    var bar = e.target && e.target.tagName === "HEADER" ? e.target : null;
    if (!bar) return;
    var now = Date.now();
    taps.push(now);
    taps = taps.filter(function (t) {
      return now - t < 2500;
    });
    if (taps.length >= 5) showPanel();
  });



  /* ---------- navigation recovery ----------
     If a navigation tap does not reach its destination, offer a recovery action that
     continues to the intended page (not a reload of the page the user is leaving). */
  var navigationTimer = null;
  var navigationPage = "";
  var navigationTarget = "";
  function activePageId() {
    var active = document.querySelector(".page.active");
    return active ? active.id : "";
  }
  function clearNavigationFallback() {
    clearTimeout(navigationTimer);
    navigationTimer = null;
    navigationTarget = "";
    var banner = document.getElementById("netStatus");
    if (banner && banner.getAttribute("data-gn-owner") === "navigation") {
      banner.textContent = "";
      banner.removeAttribute("data-gn-owner");
      banner.classList.remove("net-banner-action");
    }
  }
  function armNavigationFallback(targetUrl) {
    clearTimeout(navigationTimer);
    navigationPage = activePageId();
    navigationTarget = targetUrl;
    navigationTimer = setTimeout(function () {
      navigationTimer = null;
      if (navigationPage && activePageId() !== navigationPage) return;
      if (navigator.onLine === false) return;
      var banner = document.getElementById("netStatus");
      if (!banner || (banner.textContent && banner.getAttribute("data-gn-owner") !== "navigation")) return;
      banner.textContent = "Page not opening? ";
      var button = document.createElement("button");
      button.type = "button";
      button.className = "net-retry";
      button.textContent = "Open page";
      button.addEventListener("click", function () {
        var destination = navigationTarget;
        if (!destination) {
          location.reload();
          return;
        }
        button.disabled = true;
        button.textContent = "Reconnecting…";
        log("navigation recovery: running resume recovery before opening destination");
        var recovery;
        try {
          recovery = typeof window.GNRecoverNow === "function" ? window.GNRecoverNow() : null;
        } catch (e) {
          log("navigation recovery failed to start: " + e);
        }
        Promise.resolve(recovery).catch(function (e) {
          log("navigation recovery did not complete: " + e);
        }).then(function () {
          location.assign(destination);
        });
      });
      banner.appendChild(button);
      banner.setAttribute("data-gn-owner", "navigation");
      banner.classList.add("net-banner-action");
    }, 5500);
  }
  document.addEventListener("click", function (event) {
    var target = event.target && event.target.closest ? event.target.closest("a[href], .bottom-nav button.nav-btn[data-action='showPage']") : null;
    if (!target) return;
    var destinationUrl;
    if (target.matches("a[href]")) {
      try {
        var destination = new URL(target.href, location.href);
        if (destination.origin !== location.origin) return;
        destinationUrl = destination.href;
      } catch (e) {
        return;
      }
    } else {
      var page = target.getAttribute("data-arg");
      if (page !== "home" && page !== "profile") return;
      destinationUrl = new URL(location.href);
      destinationUrl.hash = page === "profile" ? "profile" : "";
      destinationUrl = destinationUrl.href;
    }
    if (destinationUrl === location.href) return;
    armNavigationFallback(destinationUrl);
  }, true);
  window.addEventListener("pagehide", clearNavigationFallback);
  window.addEventListener("pageshow", clearNavigationFallback);

  /* ---------- stuck detector ----------
     The failure is "the page is on screen but still showing loading placeholders". Whatever the
     cause underneath (dead socket, hung login, a promise that never settled), the visible symptom is
     the same, so it is watched for directly:
       15 s stuck while the tab is visible -> rebuild the database socket and re-check the login;
       30 s stuck                           -> reload the page (at most once every 3 minutes);
       still stuck after that               -> the error card with the log. */
  var stuckSince = 0;
  var stage = 0;
  function loadingShown() {
    return !!document.querySelector('.skel-card, .skel-stack, #feed[aria-busy="true"], .loader-overlay:not([hidden])');
  }
  setInterval(function () {
    if (document.visibilityState !== "visible" || navigator.onLine === false) {
      stuckSince = 0;
      stage = 0;
      return;
    }
    if (!loadingShown()) {
      stuckSince = 0;
      stage = 0;
      return;
    }
    if (!stuckSince) stuckSince = Date.now();
    var age = Date.now() - stuckSince;
    if (stage === 0 && age > 15000) {
      stage = 1;
      log("stuck 15s on a loading state: rebuilding the database connection");
      try {
        if (typeof window.GNReconnect === "function") window.GNReconnect();
      } catch (e) {
        log("reconnect failed: " + e);
      }
    } else if (stage === 1 && age > 30000) {
      stage = 2;
      var key = "gn:stuckreload";
      var last = 0;
      try {
        last = Number(sessionStorage.getItem(key) || 0);
      } catch (e) {
        /* ignore */
      }
      if (!last || Date.now() - last > 3 * 60 * 1000) {
        try {
          sessionStorage.setItem(key, String(Date.now()));
        } catch (e) {
          /* ignore */
        }
        log("stuck 30s: reloading the page");
        location.reload();
      } else {
        log("stuck 30s again right after a reload: showing the details card");
        showError(
          "This page is stuck loading",
          "It did not finish loading even after a reload. The details below show which step stopped.",
        );
        showPanel();
      }
    }
  }, 3000);

  /* The panel is created lazily, so it may not exist yet when the header needs to change. */
  function panelIsShown() {
    var panel = document.getElementById("bootError");
    return !!(panel && panel.hidden === false);
  }

  function markBoot(state, detail) {
    try {
      document.documentElement.setAttribute("data-boot", state);
      if (detail) document.documentElement.setAttribute("data-boot-detail", detail);
    } catch {
      /* nothing depends on this attribute */
    }
  }

  function errorPanel() {
    var el = document.getElementById("bootError");
    if (!el) {
      el = document.createElement("div");
      el.id = "bootError";
      el.className = "boot-error";
      el.setAttribute("role", "alert");
      panelHost().appendChild(el);
    }
    return el;
  }

  /* Every page has at least one of these; the panel goes where the user is already looking. */
  function panelHost() {
    return (
      document.querySelector("main") ||
      document.getElementById("app") ||
      document.querySelector(".app") ||
      document.body ||
      document.documentElement
    );
  }

  /* Data-layer states, driven by the connection watchdog in core.js. A spinner on this page can
     only ever resolve if the socket is up, so when it drops the page is told, and when it is back
     the page's own retry runs. */
  function markDataDown() {
    try {
      document.documentElement.setAttribute("data-conn", "down");
    } catch {
      /* ignore */
    }
    /* The user was being shown stale posts with no hint that nothing had updated for minutes.
       The offline banner already exists on every page, so it is reused rather than duplicated. */
    try {
      /* The element is shown by its CONTENT (.net-banner:not(:empty)) and hidden by being empty;
         `hidden` is never written here. That property belongs to the stylesheet, and setting it
         here fought both offline.js and the resume banner in core.js. This is also a borrowed
         element: the text is only written when nobody else owns it (see core.js's banner rules). */
      var banner = document.getElementById("netStatus");
      if (banner && navigator.onLine !== false && !banner.textContent) {
        banner.textContent = "Lost the connection to the database. Reconnecting…";
        banner.setAttribute("data-gn-owner", "session");
      }
    } catch {
      /* ignore */
    }
    for (var i = 0; i < downHandlers.length; i++) {
      try {
        downHandlers[i]();
      } catch (e) {
        console.error(e);
      }
    }
  }

  function markDataUp() {
    try {
      document.documentElement.setAttribute("data-conn", "up");
    } catch {
      /* ignore */
    }
    try {
      var banner = document.getElementById("netStatus");
      /* Only blank text this file put there. Blowing it away unconditionally erased "You are
         offline…" whenever the socket came back before the network did. */
      if (banner && banner.getAttribute("data-gn-owner") === "session") {
        banner.textContent = "";
        banner.removeAttribute("data-gn-owner");
      }
    } catch {
      /* ignore */
    }
    for (var i = 0; i < upHandlers.length; i++) {
      try {
        upHandlers[i]();
      } catch (e) {
        console.error(e);
      }
    }
  }

  var downHandlers = [];
  var upHandlers = [];

  function showError(title, body, buttons) {
    var el = errorPanel();
    el.hidden = false;
    var extra = Array.isArray(buttons) ? buttons : [];
    el.innerHTML =
      "<h2></h2><p></p><div class=\"boot-actions\"></div><p class=\"boot-hint\"></p>";
    el.querySelector("h2").textContent = title;
    el.querySelector("p").textContent = body;
    var actions = el.querySelector(".boot-actions");
    extra.forEach(function (spec) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "boot-retry";
      b.textContent = spec.label;
      b.addEventListener("click", spec.onClick);
      actions.appendChild(b);
      actions.appendChild(document.createTextNode(" "));
    });
    var reloadBtn = document.createElement("button");
    reloadBtn.type = "button";
    reloadBtn.className = "boot-retry";
    reloadBtn.textContent = "Reload the page";
    actions.appendChild(reloadBtn);
    actions.appendChild(document.createTextNode(" "));
    var hardBtn = document.createElement("button");
    hardBtn.type = "button";
    hardBtn.className = "boot-retry boot-hard";
    hardBtn.textContent = "Clear saved files and reload";
    actions.appendChild(hardBtn);
    var connectHint = document.createElement("p");
    connectHint.className = "boot-hint";
    connectHint.textContent =
      "If it still won't load, the connection to the database may be stuck. Reconnect to fix it without losing anything.";
    var reconnectBtn = document.createElement("button");
    reconnectBtn.type = "button";
    reconnectBtn.className = "boot-retry";
    reconnectBtn.textContent = "Reconnect to the database";
    reconnectBtn.addEventListener("click", function () {
      var go = window.GNReconnect;
      if (typeof go !== "function") return;
      reconnectBtn.disabled = true;
      reconnectBtn.textContent = "Reconnecting…";
      var ok = go();
      setTimeout(function () {
        if (!ok) {
          reconnectBtn.disabled = false;
          reconnectBtn.textContent = "Reconnect to the database";
          return;
        }
        location.reload();
      }, 1200);
    });
    el.querySelector(".boot-hint").textContent =
      "If this keeps happening, check your internet connection, then reload.";
    if (window.GNReconnect) {
      actions.appendChild(reconnectBtn);
      actions.appendChild(document.createTextNode(" "));
      el.appendChild(connectHint);
    }
    reloadBtn.addEventListener("click", function () {
      location.reload();
    });
    /* For a cached copy that is itself broken: drop the saved files and start clean. Runs in
       offline.js, which is already loaded by the time this panel can appear. */
    hardBtn.addEventListener("click", function () {
      try {
        window.dispatchEvent(new Event("gn:hard-reload"));
      } catch {
        /* fall through to a plain reload */
      }
      setTimeout(function () {
        location.reload(); // only reached if nothing handled the event
      }, 400);
    });
    var more = document.createElement("details");
    more.className = "boot-details";
    var sum = document.createElement("summary");
    sum.textContent = "Technical details (send a screenshot of this)";
    var pre = document.createElement("pre");
    pre.style.cssText = "white-space:pre-wrap;font-size:11px;max-height:220px;overflow:auto";
    pre.textContent = dump();
    more.appendChild(sum);
    more.appendChild(pre);
    el.appendChild(more);
    el.hidden = false;
    markBoot("error", title);
    /* A frozen page must still be navigable: hide the skeletons so the message is not buried. */
    try {
      var s = document.querySelector(".loader-overlay");
      if (s) s.hidden = true;
    } catch {
      /* ignore */
    }
  }

  /* The header is on every page and starts as "Checking your login" / "Checking…". A page whose
     module never ran cannot update it, so it is updated here as well: after the deadline it says
     what actually happened instead of pretending to still be checking. */
  function updateHeader() {
    var avatar = document.getElementById("headerAvatar");
    var place = document.getElementById("headerLocation");
    if (avatar) {
      avatar.textContent = "!";
      avatar.setAttribute("aria-label", "Couldn't check your login");
    }
    if (place) {
      place.textContent = "Offline";
      place.classList.add("is-error");
    }
    var status = document.getElementById("authChecking");
    if (status) status.style.display = "none";
  }

  /* Buttons wired with data-action only work once the page's module ran. bindActions() in
     utils.js calls actionsReady() on the way in - the only reliable sign that the module is
     alive. Until then a tap on such a button is explained instead of silently ignored. */
  var live = false;

  function actionsReady() {
    live = true;
  }

  function markDeadControls() {
    document.addEventListener(
      "click",
      function (event) {
        if (live) return; // the module ran; its own handler deals with the click
        var el =
          event.target && event.target.closest ? event.target.closest("[data-action]") : null;
        if (!el) return;
        if (!panelIsShown()) return; // the page is fine: let its own handler deal with the tap
        var panel = document.getElementById("bootError");
        event.preventDefault();
        event.stopPropagation();
        panel.scrollIntoView({ block: "center", behavior: "smooth" });
        var button = panel.querySelector(".boot-retry");
        if (button) button.focus();
      },
      true,
    );
  }

  function autoHeal() {
    try {
      if (navigator.onLine === false) return false; // no network: a reload cannot help
      var key = "gn:autoheal";
      var last = Number(sessionStorage.getItem(key) || 0);
      if (last && Date.now() - last < 5 * 60 * 1000) return false; // already tried recently
      sessionStorage.setItem(key, String(Date.now()));
      log("auto-heal: clearing saved files and reloading once");
      window.dispatchEvent(new Event("gn:hard-reload"));
      setTimeout(function () {
        location.reload(); // only reached if nothing handled the event
      }, 1500);
      return true;
    } catch (e) {
      return false;
    }
  }

  /* Last resort for a page that never got as far as running its own module: show it anyway. */
  var watchdog = setTimeout(function () {
    if (document.documentElement.getAttribute("data-boot") === "ready") return;
    if (document.documentElement.getAttribute("data-boot-detail")) return; // already explained
    /* The thing that used to fix this was the user clearing the browser's data. Do the safe half of
       that for them, ONCE: drop this site's saved copies and reload. A flag in sessionStorage stops
       it ever looping, and a page that really cannot load (blocked CDN, no network) still ends on
       the visible card below after that one retry. */
    log("watchdog fired: page did not finish booting");
    if (autoHeal()) return;
    updateHeader();
    markDeadControls();
    showError(
      "This page didn't finish loading",
      "A part of GoNetwork did not arrive (the connection to Google's servers is usually the cause). Nothing on this page has been lost.",
    );
  }, WATCHDOG_MS);

  function clearWatchdog() {
    clearTimeout(watchdog);
  }

  /* Once the page is genuinely working, a card raised during a slow start is no longer true.
     Nothing did this before: showError() set hidden = false and no code path anywhere set it back,
     so one slow eight seconds left a permanent "this page didn't finish loading" over a page that
     had recovered. It is only removed when boot actually reached "ready". */
  function clearError() {
    var el = document.getElementById("bootError");
    if (!el) return;
    el.hidden = true;
    try {
      document.documentElement.removeAttribute("data-boot-detail");
    } catch {
      /* ignore */
    }
  }

  /* ---------- auth state, with one shared answer per page ---------- */
  function onAuth(fn) {
    waiting.push(fn);
    if (status.auth !== "pending") fn(status.auth);
  }

  function setAuth(state) {
    log("auth answered: " + state);
    status.auth = state;
    /* the page knows who it is talking to: the "did this page boot?" watchdog stands down */
    if (state === "signed-in" || state === "guest") {
      clearWatchdog();
      markBoot("ready", "auth");
      /* a card from a slow start is stale now: the page knows who it is talking to */
      clearError();
    } else if (state === "failed") {
      clearWatchdog();
      markBoot("error", "auth");
    }
    /* Notify in place. `waiting` is a permanent subscription list: emptying it meant a page that
       asked once never heard about a sign-in or sign-out that happened while it was open. */
    var list = waiting;
    for (var i = 0; i < list.length; i++) {
      try {
        list[i](state);
      } catch (e) {
        if (window.report) window.report("session: auth listener failed", e);
        else console.error(e);
      }
    }
  }

  /* ---------- database reads: a listener that never answers is not "still loading" ---------- */
  function watchData(name, observer, onTimeout) {
    status.data[name] = "pending";
    var timer = setTimeout(function () {
      if (status.data[name] !== "pending") return;
      status.data[name] = "failed";
      log("data timeout: " + name);
      try {
        if (observer && observer.stop) observer.stop();
        if (onTimeout) onTimeout();
      } catch (e) {
        console.error(e);
      }
    }, WATCHDOG_MS);
    return {
      ready: function () {
        status.data[name] = "ready";
        clearTimeout(timer);
      },
      stop: function () {
        clearTimeout(timer);
      },
      timer: timer,
    };
  }

  try {
    window.GNSession = {
      status: status,
      log: log,
      dump: dump,
      onAuth: onAuth,
      setAuth: setAuth,
      watchData: watchData,
      markBoot: markBoot,
      showError: showError,
      clearError: clearError,
      markDataDown: markDataDown,
      markDataUp: markDataUp,
      onDataDown: function (fn) {
        downHandlers.push(fn);
      },
      onDataUp: function (fn) {
        upHandlers.push(fn);
      },
      actionsReady: actionsReady,
      clearWatchdog: clearWatchdog,
      WATCHDOG_MS: WATCHDOG_MS,
    };
  } catch {
    /* a page without the global still works: the watchdog below already ran */
  }

  /* A script that fails to download is reported in the console and handled by the page itself
     (each page shows its own inline "couldn't load" state). No full-page card is raised for it. */

  window.addEventListener("unhandledrejection", function (event) {
    var reason = event && event.reason;
    var message = reason && (reason.message || String(reason));
    /* the Firebase SDK reports a broken database connection this way */
    log("unhandled rejection: " + message);
    if (message && /permission_denied|network|unavailable|timeout/i.test(message)) {
      status.data.database = "failed";
    }
  });
})();
