import { auth, api, apiRead, watchAuth } from "./core.js";

const byId = (id) => document.getElementById(id);
const areaInput = byId("areaInput");
const locationStatus = byId("locationStatus");
const locationError = byId("locationError");
const searchError = byId("searchError");
const results = byId("nearbyResults");
const toastNode = byId("nearbyToast");
let savedLocation = false;
let nearbyActive = false;
let toastTimer;

function toast(message) {
  toastNode.textContent = message;
  toastNode.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastNode.classList.remove("show"), 2600);
}

function safe(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

async function refreshLocation() {
  try {
    const status = await apiRead("/nearby/location", { action: "status" });
    savedLocation = !!status.saved;
    nearbyActive = savedLocation && status.active !== false;
    if (status.saved) {
      areaInput.value = status.area || "";
      locationStatus.textContent = nearbyActive
        ? "Nearby discovery is on · " + (status.area || "Approximate area") + ". Your precise coordinates stay private."
        : "Location saved, but nearby discovery is paused. Resume it whenever you want to appear in nearby search.";
      byId("removeLocation").hidden = false;
      byId("toggleNearby").hidden = false;
      byId("toggleNearby").textContent = nearbyActive ? "Pause nearby" : "Resume nearby";
    } else {
      areaInput.value = "";
      locationStatus.textContent = "Save your location to unlock nearby search. Your precise coordinates are never shown publicly.";
      byId("removeLocation").hidden = true;
      byId("toggleNearby").hidden = true;
    }
    byId("searchNearby").disabled = !nearbyActive;
  } catch (error) {
    savedLocation = false;
    byId("searchNearby").disabled = true;
    locationStatus.textContent = "Could not check your saved location.";
    locationError.textContent = error.message || "Please try again.";
  }
}

byId("enableLocation").addEventListener("click", () => {
  locationError.textContent = "";
  const area = areaInput.value.trim() || "Nearby area";
  if (!navigator.geolocation) {
    locationError.textContent = "Location is not supported by this browser. Try another browser or device.";
    return;
  }
  const button = byId("enableLocation");
  button.disabled = true;
  button.textContent = "Getting location…";
  navigator.geolocation.getCurrentPosition(async (position) => {
    try {
      await api("/nearby/location", {
        action: "save",
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        area,
      });
      if (auth.currentUser) localStorage.removeItem("gn:nearby-nudge-dismissed:" + auth.currentUser.uid);
      await refreshLocation();
      toast("Your approximate location is saved.");
    } catch (error) {
      locationError.textContent = error.message || "Could not save your location.";
    } finally {
      button.disabled = false;
      button.innerHTML = '<span aria-hidden="true">⌖</span> Save my location';
    }
  }, (error) => {
    locationError.textContent = error.code === 1
      ? "Location permission was not granted. Allow it in browser settings if you want to save your location."
      : "Could not get your location. Check device location settings and try again.";
    button.disabled = false;
    button.innerHTML = '<span aria-hidden="true">⌖</span> Save my location';
  }, { enableHighAccuracy: false, timeout: 12000, maximumAge: 300000 });
});

byId("toggleNearby").addEventListener("click", async () => {
  const button = byId("toggleNearby");
  const action = nearbyActive ? "pause" : "resume";
  button.disabled = true;
  locationError.textContent = "";
  try {
    await api("/nearby/location", { action });
    await refreshLocation();
    toast(action === "pause" ? "Nearby discovery paused. You are hidden from new nearby searches." : "Nearby discovery resumed.");
    if (action === "pause") {
      results.innerHTML = '<div class="nearby-empty">Nearby discovery is paused. Resume it to search for local matches.</div>';
      byId("resultCount").textContent = "";
    }
  } catch (error) {
    locationError.textContent = error.message || "Could not update nearby discovery.";
  } finally {
    button.disabled = false;
  }
});

byId("removeLocation").addEventListener("click", async () => {
  const button = byId("removeLocation");
  button.disabled = true;
  locationError.textContent = "";
  try {
    await api("/nearby/location", { action: "remove" });
    savedLocation = false;
    await refreshLocation();
    results.innerHTML = '<div class="nearby-empty">Your saved location was deleted. Save it again whenever you want to join nearby discovery.</div>';
    byId("resultCount").textContent = "";
    toast("Saved location deleted.");
  } catch (error) {
    locationError.textContent = error.message || "Could not delete your location.";
  } finally {
    button.disabled = false;
  }
});

function renderResults(items) {
  if (!items.length) {
    results.innerHTML = '<div class="nearby-empty">No matching posts found within this distance. Try a wider radius or a different product name.</div>';
    return;
  }
  results.innerHTML = items.map((post) => {
    const type = post.type === "Dealer" ? "Dealer" : "Buyer";
    const verified = post.verified ? " · Verified" : "";
    return `<article class="nearby-post">
      <div class="nearby-post-top"><div><h3>${safe(post.product || "Product post")}</h3><div class="nearby-meta">${safe(post.author)} · ${safe(type)}${verified}</div></div><span class="nearby-distance">${safe(post.distanceBand || "Distance unavailable")}</span></div>
      <div class="nearby-meta">${safe(post.category)} · ${safe(post.nearbyArea || post.location || "Nearby area")}</div>
      <p>${safe(post.details || "No additional details provided.")}</p>
      ${post.targetPrice ? `<div class="nearby-price">${safe(post.targetPrice)}</div>` : ""}
      <a class="nearby-contact" href="messages.html?to=${encodeURIComponent(post.uid || "")}&post=${encodeURIComponent(post.id || "")}">Message about this post <span aria-hidden="true">→</span></a>
    </article>`;
  }).join("");
}

byId("nearbyForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  searchError.textContent = "";
  if (!savedLocation) {
    searchError.textContent = "Save your location first to use nearby search.";
    byId("location-settings").scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }
  const product = byId("productInput").value.trim();
  if (product.length < 2) return;
  const button = byId("searchNearby");
  button.disabled = true;
  button.textContent = "Searching…";
  results.innerHTML = '<div class="nearby-empty">Checking nearby users and matching their posts…</div>';
  try {
    const response = await api("/nearby/search", {
      product,
      category: byId("categoryInput").value,
      radius: Number(byId("radiusInput").value),
    });
    renderResults(response.results || []);
    byId("resultCount").textContent = (response.count || 0) + " matches";
  } catch (error) {
    results.innerHTML = '<div class="nearby-empty">Search could not be completed.</div>';
    searchError.textContent = error.message || "Please try again.";
  } finally {
    button.disabled = false;
    button.innerHTML = 'Find matching posts <span aria-hidden="true">→</span>';
  }
});

watchAuth(async (current) => {
  if (!current) {
    savedLocation = false;
    locationStatus.textContent = "Log in to save a location and unlock nearby search.";
    byId("enableLocation").disabled = true;
    byId("searchNearby").disabled = true;
    byId("removeLocation").hidden = true;
    byId("toggleNearby").hidden = true;
    return;
  }
  byId("enableLocation").disabled = false;
  byId("searchNearby").disabled = true;
  await refreshLocation();
});

if (location.hash === "#location-settings") {
  setTimeout(() => byId("location-settings").scrollIntoView({ behavior: "smooth" }), 250);
}
