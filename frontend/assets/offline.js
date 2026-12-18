/* One small offline hint, shared by every page: sets data-net="offline" on <html>
   so CSS can show a banner, and announces the change politely. */
(() => {
  const update = () => {
    const offline = navigator.onLine === false;
    document.documentElement.dataset.net = offline ? "offline" : "online";
    const el = document.getElementById("netStatus");
    if (el)
      el.textContent = offline ? "You are offline. Changes will not save until you reconnect." : "";
  };
  addEventListener("online", update);
  addEventListener("offline", update);
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", update);
  else update();
})();

/* ---------- retired service worker ----------
   Cloudflare serves this site with "no-cache, must-revalidate", so every load already asks the
   server for the newest file. The worker (and its sw.js) is gone; but an old install can keep
   serving last week's JavaScript. A register("sw.js") call for a file that no longer exists also
   makes the browser report a failed script. So: unregister anything left over and never register. */
if ("serviceWorker" in navigator) {
  navigator.serviceWorker
    .getRegistrations()
    .then((regs) => Promise.all(regs.map((r) => r.unregister().catch(() => {}))))
    .then(() => (window.caches ? caches.keys() : []))
    .then((keys) => Promise.all(keys.filter((k) => /^gn-/.test(k)).map((k) => caches.delete(k))))
    .catch(() => {});
}

