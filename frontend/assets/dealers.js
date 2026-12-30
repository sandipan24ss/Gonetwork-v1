import { api, watchAuth } from "./assets/core.js";
const status = document.getElementById("directoryStatus");
const list = document.getElementById("dealerDirectory");
const escapeHTML = (value) => String(value ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
let request = 0;
watchAuth(async (user) => {
  const ticket = ++request;
  if (!user) {
    status.textContent = "Log in to browse verified dealer profiles.";
    list.replaceChildren();
    return;
  }
  status.textContent = "Loading verified dealer profiles…";
  try {
    const response = await api("/dealer/directory", {});
    if (ticket !== request) return;
    const items = Array.isArray(response.items) ? response.items : [];
    list.innerHTML = items.map((item) => `
      <article class="dealer-card">
        <h2>${escapeHTML(item.business)}</h2>
        <div>${escapeHTML(item.name)}</div>
        <span class="dealer-verified">✓ Verified dealer</span>
        <div class="dealer-location">${escapeHTML(item.location || "Location not provided")}</div>
        <p class="dealer-about">${escapeHTML(item.about || "No business description provided.")}</p>
        <a class="dealer-message" href="messages.html?to=${encodeURIComponent(item.uid)}">Message dealer</a>
      </article>`).join("");
    status.textContent = items.length
      ? items.length + " verified dealer profile(s). " + (response.note || "")
      : "No verified dealer profiles are available yet.";
  } catch (error) {
    status.textContent = error.message || "Could not load verified dealers. Try again later.";
  }
});
