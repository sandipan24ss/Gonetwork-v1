import { ref, get } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import { db, api, authenticate, authError, report, watchAuth } from "./core.js";
import { createImagePicker } from "./upload.js";

const form = document.getElementById("postForm");
const publishBtn = document.getElementById("publishBtn");
const fields = document.getElementById("postFields");
const statusLine = document.getElementById("postStatus");
let publishing = false;
const authBox = document.getElementById("authBox");
const checking = document.getElementById("checking");
let user = null;
let profile = {};
let dealerStatus = { status: "none", verified: false };
const picker = createImagePicker({
  inputId: "postImages",
  listId: "postThumbs",
  statusId: "postImagesStatus",
  max: 6,
});

/* ---------- who is logged in? ---------- */
watchAuth(async (current) => {
  user = current;
  checking.style.display = "none";
  if (!current && GNSession.status.auth === "failed") {
    /* Nobody can post without a verified login, so the honest state is an error, not a form. */
    authBox.style.display = "none";
    form.style.display = "none";
    GNSession.showError(
      "We couldn't check your login",
      "Posting needs your account, and the login service did not answer. Reload to try again.",
    );
    return;
  }
  authBox.style.display = current ? "none" : "block";
  form.style.display = current ? "block" : "none";
  profile = {};
  if (current) {
    try {
      const snap = await get(ref(db, "users/" + current.uid));
      profile = snap.val() || {};
      const loc = document.getElementById("location");
      if (!loc.value && profile.location) loc.value = profile.location; // save typing
      const dealer = await api("/dealer/me", {}).catch(() => null);
      if (dealer) dealerStatus = dealer;
      showDealerOptions();
    } catch (e) {
      report("post: could not prefill the location from the profile", e);
    }
  }
});

/* Pictures are offered to everyone. The "sell as a dealer" switch only appears for an
   approved dealer; the server refuses a dealer listing from anyone else. */
function showDealerOptions() {
  document.getElementById("imagesField").style.display = "block";
  if (dealerStatus.verified) {
    document.getElementById("listingField").style.display = "block";
    document.getElementById("dealerLine").style.display = "none";
  } else if (dealerStatus.status === "pending") {
    document.getElementById("dealerLine").innerHTML =
      "<span>Dealer application under review. You can sell as soon as it is approved.</span>";
  } else if (dealerStatus.status === "approved") {
    document.getElementById("dealerLine").innerHTML =
      "<span>Your dealer account is approved but not verified yet. Please contact support.</span>";
  }
}

/* ---------- publish ---------- */
form.addEventListener("submit", async function (event) {
  event.preventDefault();
  if (!user) return;

  if (publishing) return; // never send the same post twice

  const category = document.getElementById("category").value.trim();
  const product = document.getElementById("product").value.trim();
  const location = document.getElementById("location").value.trim();
  const priceNumber = Number(document.getElementById("price").value);
  const details = document.getElementById("details").value.trim();

  if (!category || !product || !location || !details || !(priceNumber > 0)) {
    setStatus("Please fill in all required fields.", true);
    return;
  }
  publishing = true;
  fields.disabled = true; // lock the form (your text stays in the boxes)
  setStatus("");
  startProgress();
  const slowTimer = setTimeout(
    () => setStatus("Still working… the server may be waking up, please wait a few seconds."),
    8000,
  );

  try {
    /* pictures still travelling are waited for, not refused: nothing the person picked is lost */
    if (picker.isBusy()) {
      progressPhase = "pictures";
      setStatus("Finishing your picture uploads…");
      await picker.whenIdle();
      setStatus("");
    }
    progressPhase = "publishing";
    const selling = document.getElementById("listingType").value === "dealer";
    await api("/post/create", {
      category,
      product,
      location,
      price: priceNumber,
      details,
      type: selling ? "Dealer" : "Buyer",
      images: picker.urls(),
    });
    clearTimeout(slowTimer);
    finishProgress();
    publishBtn.classList.add("done");
    publishBtn.textContent = "✓ Published · 100%";
    setStatus("Your post is live. Taking you home…");
    setTimeout(() => {
      window.location.href = "home.html";
    }, 700);
  } catch (error) {
    clearTimeout(slowTimer);
    stopProgress();
    report("post: publish failed", error);
    setStatus(error.message || "Could not publish your post. Please try again.", true);
    resetForm(true); // the pictures already uploaded are fine: keep them for the retry
  }
});

/* ---------- publish progress: one bar and a percentage for pictures + posting ----------
   The picture part is real (bytes sent). The posting part is one short request with no byte
   count, so it eases toward 95% and jumps to 100% only when the server has answered. */
const progressBox = document.getElementById("postProgress");
const progressFill = progressBox ? progressBox.querySelector("span") : null;
let progressTimer = null;
let progressPhase = "publishing";
let progressValue = 0;

function drawProgress(value) {
  progressValue = Math.max(progressValue, Math.min(100, Math.round(value)));
  if (progressBox) {
    progressBox.hidden = false;
    progressBox.setAttribute("aria-valuenow", String(progressValue));
  }
  if (progressFill) progressFill.style.width = progressValue + "%";
  if (publishBtn && !publishBtn.classList.contains("done"))
    publishBtn.innerHTML = `<span class="spin"></span>${
      progressPhase === "pictures" ? "Uploading pictures" : "Publishing"
    }… ${progressValue}%`;
}
function startProgress() {
  progressValue = 0;
  progressPhase = picker.isBusy() ? "pictures" : "publishing";
  drawProgress(3);
  clearInterval(progressTimer);
  progressTimer = setInterval(() => {
    if (progressPhase === "pictures") {
      drawProgress(picker.progress() * 0.5); // pictures are the first half of the bar
    } else {
      const floor = Math.max(progressValue, picker.urls().length || picker.isBusy() ? 50 : 5);
      drawProgress(floor + (95 - floor) * 0.08);
    }
  }, 150);
}
function stopProgress() {
  clearInterval(progressTimer);
  progressTimer = null;
  progressValue = 0;
  if (progressBox) {
    progressBox.hidden = true;
    progressBox.setAttribute("aria-valuenow", "0");
  }
  if (progressFill) progressFill.style.width = "0%";
}
function finishProgress() {
  clearInterval(progressTimer);
  progressTimer = null;
  progressValue = 100;
  if (progressBox) progressBox.setAttribute("aria-valuenow", "100");
  if (progressFill) progressFill.style.width = "100%";
}

function setStatus(text, isError) {
  statusLine.textContent = text;
  statusLine.classList.toggle("error", !!isError);
  statusLine.setAttribute("role", isError ? "alert" : "status");
}
function resetForm(keepPictures) {
  publishing = false;
  fields.disabled = false;
  stopProgress();
  if (!keepPictures) picker.clear();
  publishBtn.classList.remove("done");
  publishBtn.textContent = "Publish Post";
}
// coming back with the Back button should not show a stuck "Published" button
addEventListener("pageshow", (event) => {
  if (event.persisted) {
    resetForm();
    setStatus("");
  }
});

/* ---------- login / sign up (shown only to guests) ---------- */
const authForm = document.getElementById("authForm");
const authErr = document.getElementById("authErr");
const authGo = document.getElementById("authGo");
let mode = "login";

function setMode(m) {
  mode = m;
  const signup = m === "signup";
  authForm.classList.toggle("is-signup", signup);
  document.getElementById("authName").required = signup;
  document.getElementById("authTitle").textContent = signup
    ? "Create an account to post"
    : "Log in to post";
  authGo.textContent = signup ? "Create account" : "Log in";
  authErr.textContent = "";
  document.getElementById("authSwitch").innerHTML = signup
    ? 'Already have an account? <button type="button" data-m="login">Log in</button>'
    : 'New here? <button type="button" data-m="signup">Create an account</button>';
}
document.getElementById("authSwitch").addEventListener("click", (e) => {
  const m = e.target.dataset && e.target.dataset.m;
  if (m) setMode(m);
});
setMode("login");

authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  authErr.textContent = "";
  const label = authGo.textContent;
  authGo.disabled = true;
  authGo.textContent = "Please wait…";
  try {
    const email = document.getElementById("authEmail").value.trim();
    const password = document.getElementById("authPass").value;
    const name = mode === "signup" ? document.getElementById("authName").value.trim() : "";
    await authenticate(mode, { name, email, password });
    // onAuthStateChanged now swaps the login box for the post form
  } catch (e) {
    authErr.textContent = authError(e);
    authGo.textContent = label;
  }
  authGo.disabled = false;
});
