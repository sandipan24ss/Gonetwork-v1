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
    if (message && /permission_denied|network|unavailable|timeout/i.test(message)) {
      status.data.database = "failed";
    }
  });
})();
