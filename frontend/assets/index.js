import { auth, authenticate, authError, report, onTabResumed } from "./core.js";

/* Same signup path as home / post / messages / group-buys: authenticate() creates the
   Firebase account, sets the display name AND writes /users/{uid} through the backend,
   so a new user has the same profile data no matter where they signed up. */
const gnAuth = {
  async signup(name, email, pw) {
    await authenticate("signup", { name, email, password: pw });
  },
  async login(email, pw) {
    await authenticate("login", { email, password: pw });
  },
  explain(e) {
    return authError(e);
  },
};

const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

/* BACKGROUND: stars fly slowly towards you, with a shooting star now and then */
(function () {
  const c = document.getElementById("space"),
    x = c.getContext("2d");
  const dpr = Math.min(devicePixelRatio || 1, 2);
  let W,
    H,
    stars = [],
    shot = null,
    wait = 90;
  const star = () => ({
    x: Math.random() * 2 - 1,
    y: Math.random() * 2 - 1,
    z: Math.random() * 0.9 + 0.1,
    blue: Math.random() < 0.3,
  });
  function size() {
    W = c.clientWidth;
    H = c.clientHeight;
    c.width = W * dpr;
    c.height = H * dpr;
    x.setTransform(dpr, 0, 0, dpr, 0, 0);
    stars = Array.from({ length: Math.round(Math.min(420, (W * H) / 2600)) }, star);
    if (reduce) draw();
  }
  function draw() {
    x.fillStyle = "#000";
    x.fillRect(0, 0, W, H);
    for (const s of stars) {
      if (!reduce) s.z -= 0.0009;
      let px = W / 2 + (s.x / s.z) * W * 0.35,
        py = H / 2 + (s.y / s.z) * H * 0.35;
      if (s.z <= 0.08 || px < 0 || px > W || py < 0 || py > H) {
        Object.assign(s, star());
        s.z = Math.random() * 0.4 + 0.6;
        continue;
      }
      x.globalAlpha = Math.min(1, 1.15 - s.z);
      x.fillStyle = s.blue ? "#8fc2ff" : "#fff";
      x.beginPath();
      x.arc(px, py, 0.5 + (1 - s.z) * 1.7, 0, 7);
      x.fill();
    }
    x.globalAlpha = 1;
    if (!reduce && !shot && --wait <= 0)
      shot = { x: Math.random() * W * 0.8 + W * 0.2, y: Math.random() * H * 0.4, life: 1 };
    if (shot) {
      const g = x.createLinearGradient(shot.x, shot.y, shot.x + 130, shot.y - 65);
      g.addColorStop(0, `rgba(255,255,255,${shot.life})`);
      g.addColorStop(1, "rgba(255,255,255,0)");
      x.strokeStyle = g;
      x.lineWidth = 2;
      x.beginPath();
      x.moveTo(shot.x, shot.y);
      x.lineTo(shot.x + 130, shot.y - 65);
      x.stroke();
      shot.x -= 9;
      shot.y += 4.5;
      shot.life -= 0.015;
      if (shot.life <= 0) {
        shot = null;
        wait = 120 + Math.random() * 200;
      }
    }
  }
  addEventListener("resize", size);
  size();
  if (!reduce)
    (function loop() {
      if (!document.documentElement.classList.contains("motion-off")) draw();
      requestAnimationFrame(loop);
    })();
})();

/* Login / Sign up opens the login sheet from the bottom */
(function () {
  const sheet = document.getElementById("sheet"),
    auth = document.getElementById("auth");
  const tabL = document.getElementById("tabLogin"),
    tabS = document.getElementById("tabSignup");
  const form = document.getElementById("authForm"),
    nameIn = document.getElementById("fName");
  const goBtn = document.getElementById("goBtn"),
    sw = document.getElementById("switchTxt"),
    pass = document.getElementById("fPass");
  function mode(m) {
    const su = m === "signup";
    auth.classList.toggle("is-signup", su);
    tabL.setAttribute("aria-selected", !su);
    tabS.setAttribute("aria-selected", su);
    tabL.tabIndex = su ? -1 : 0;
    tabS.tabIndex = su ? 0 : -1;
    form.setAttribute("aria-labelledby", su ? "tabSignup" : "tabLogin");
    nameIn.required = su;
    pass.autocomplete = su ? "new-password" : "current-password";
    goBtn.textContent = su ? "Create account" : "Log in";
    document.getElementById("authErr").textContent = "";
    sw.innerHTML = su
      ? 'Already have an account? <button type="button" data-m="login">Log in</button>'
      : 'New here? <button type="button" data-m="signup">Create an account</button>';
  }
  tabL.onclick = () => mode("login");
  tabS.onclick = () => mode("signup");
  [tabL, tabS].forEach((t) =>
    t.addEventListener("keydown", (e) => {
      // arrow keys move between tabs
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      const next = t === tabL ? tabS : tabL;
      next.click();
      next.focus();
    }),
  );
  sw.addEventListener("click", (e) => {
    const m = e.target.dataset && e.target.dataset.m;
    if (m) mode(m);
  });
  const err = document.getElementById("authErr");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    err.textContent = "";
    if (!gnAuth) {
      err.textContent = "Sign-in is still loading. Check your internet and try again.";
      return;
    }
    const su = auth.classList.contains("is-signup"),
      label = goBtn.textContent;
    goBtn.disabled = true;
    goBtn.textContent = "Please wait…";
    try {
      const email = document.getElementById("fEmail").value.trim(),
        pw = pass.value;
      if (su) {
        const name = nameIn.value.trim();
        if (!name) {
          err.textContent = "Please add your name so buyers know who you are.";
          goBtn.disabled = false;
          goBtn.textContent = label;
          return;
        }
        await gnAuth.signup(name, email, pw);
      } else {
        await gnAuth.login(email, pw);
      }
      location.href = "home.html";
    } catch (ex) {
      report("landing: sign in failed", ex);
      err.textContent = gnAuth.explain(ex);
      goBtn.disabled = false;
      goBtn.textContent = label;
    }
  });
  mode("login");
  function open() {
    document.body.classList.add("sheet-open");
    sheet.setAttribute("aria-hidden", "false");
    setTimeout(() => document.getElementById("fEmail").focus({ preventScroll: true }), 500);
  }
  function close() {
    document.body.classList.remove("sheet-open");
    sheet.setAttribute("aria-hidden", "true");
  }
  document.querySelectorAll('a[href="#login"]').forEach((a) => {
    a.addEventListener("click", (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey) return; // let "open in new tab" work
      e.preventDefault();
      open();
    });
  });
  document.getElementById("scrim").addEventListener("click", close);
  document.getElementById("sheetClose").addEventListener("click", close);
  addEventListener("keydown", (e) => {
    if (e.key === "Escape") close();
  });
  addEventListener("message", (e) => {
    if (e.data === "close-auth-sheet") close();
  });
})();

/* The tab came back. This page reads nothing from the database, so there is no list to re-ask;
   what goes stale after a sleep is the login session it is about to use. Nothing is signed out and
   no form is reset - the token is only refreshed in the background. */
onTabResumed(() => {
  const current = auth && auth.currentUser;
  if (!current || typeof current.getIdToken !== "function") return;
  const asking = current.getIdToken(true);
  if (asking && typeof asking.catch === "function")
    asking.catch((e) => report("landing: could not refresh the login token", e));
});

/* Pause / play animation (WCAG 2.2.2) */
document.getElementById("motionBtn").addEventListener("click", (e) => {
  const off = document.documentElement.classList.toggle("motion-off");
  e.currentTarget.setAttribute("aria-pressed", off);
  e.currentTarget.textContent = off ? "Play animation" : "Pause animation";
});

/* Orbit labels sit on top of each ring */
(function () {
  const o = document.querySelector(".orbits");
  [
    ["Local", 28],
    ["Intercity", 52],
    ["Interstate", 76],
    ["International", 100],
  ].forEach(([t, p]) => {
    const s = document.createElement("span");
    s.className = "rlabel";
    s.textContent = t;
    s.style.top = `calc(${50 - p / 2}% - 9px)`;
    o.appendChild(s);
  });
})();
