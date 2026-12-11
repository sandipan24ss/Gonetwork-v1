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
  if (picker.isBusy()) {
    setStatus("Pictures are still uploading. One moment…", true);
    return;
  }

  publishing = true;
  fields.disabled = true; // lock the form (your text stays in the boxes)
  publishBtn.innerHTML = '<span class="spin"></span>Publishing…';
  setStatus("Publishing your post…");
  const slowTimer = setTimeout(
    () => setStatus("Still working… the server may be waking up, please wait a few seconds."),
    4000,
  );

  try {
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
    publishBtn.classList.add("done");
    publishBtn.textContent = "✓ Published";
    setStatus("Your post is live. Taking you home…");
    setTimeout(() => {
      window.location.href = "home.html";
    }, 700);
  } catch (error) {
    clearTimeout(slowTimer);
    report("post: publish failed", error);
    setStatus(error.message || "Could not publish your post. Please try again.", true);
    resetForm();
  }
});

function setStatus(text, isError) {
  statusLine.textContent = text;
  statusLine.classList.toggle("error", !!isError);
  statusLine.setAttribute("role", isError ? "alert" : "status");
}
function resetForm() {
  publishing = false;
  fields.disabled = false;
  picker.clear(); // a failed post keeps its text, but a half-uploaded picture cannot linger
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
