/* dealer.html: apply to sell, track the application, and manage listings once approved.
   New page, so nothing here can change an existing screen. The rules live on the server;
   this file only reflects them, with clear states instead of silent failures. */
import {
  ref,
  get,
  query,
  orderByChild,
  equalTo,
  limitToFirst,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import { db, api, apiRead, report, watchAuth, onConnectionRestored, onTabResumed } from "./core.js";
import {
  esc,
  timeAgo,
  createToast,
  confirmDialog,
  applicationStatusText,
  withTimeout,
} from "./utils.js";
import { createImagePicker, uploadImage } from "./upload.js";

const toast = createToast();
const $ = (id) => document.getElementById(id);
const el = {
  checking: $("checking"),
  authBox: $("authBox"),
  statusCard: $("statusCard"),
  statusDot: $("statusDot"),
  statusText: $("statusText"),
  statusNote: $("statusNote"),
  statusActions: $("statusActions"),
  applyForm: $("applyForm"),
  applyError: $("applyError"),
  applyBtn: $("applyBtn"),
  listingCard: $("listingCard"),
  listingForm: $("listingForm"),
  listingError: $("listingError"),
  publishBtn: $("publishBtn"),
  cancelEdit: $("cancelEdit"),
  myListings: $("myListings"),
  proofStatus: $("proofStatus"),
  proofFile: $("proofFile"),
};

let user = null;
let dealer = { status: "none", verified: false, applied: false, note: "" };
let profile = {};
let listings = [];
let editingId = null;
let proofUrl = "";
let saving = false;
let dealerKnown = false; // true once the server has answered about THIS user at least once
let statusSeq = 0; // only the newest loadStatus() may draw: a slow old answer must not overwrite it

const picker = createImagePicker({
  inputId: "listingImages",
  listId: "listingThumbs",
  statusId: "listingImagesStatus",
  max: 6,
});

const PROFILE_TIMEOUT_MS = 8000;
const STATUS_TRIES = 3; // the server can be asleep: try again before showing an error
const STATUS_TIMEOUT_MS = 9000; // a cold server answers in a few seconds; longer means try again
const LISTINGS_TIMEOUT_MS = 12000; // a one-shot read with no answer is not "still loading"
let listingsTimer = null;
let listingsAnswered = false;

/* a read that failed because the socket was down should not need a page reload to recover */
onConnectionRestored(() => {
  if (user) loadStatus();
});

/* The tab came back: the application status and the listings were read once and are stale. A
   page that never got an answer (dealerKnown is false) asks again on every return. */
onTabResumed((plan) => {
  if (!user || saving) return;
  if (!dealerKnown || (plan && (plan.refetch || !plan.healthy))) loadStatus();
});

/* ---------- who is here ---------- */
watchAuth(async (current) => {
  if (!current || !user || current.uid !== user.uid) {
    dealerKnown = false;
    dealer = { status: "none", verified: false, applied: false, note: "" };
  }
  user = current;
  el.checking.style.display = "none";
  el.checking.setAttribute("aria-busy", "false");
  /* The answer arrived, so the page is usable: retire any card a slow start raised. */
  if (window.GNSession && GNSession.clearError) GNSession.clearError();
  /* No login, or the login check failed: show the sign-in form and let the person apply. The page
     must never sit on "Checking…" or hide the form behind an error card - the form is the point. */
  el.authBox.style.display = current ? "none" : "block";
  if (!current) {
    el.statusCard.style.display = "none";
    el.applyForm.style.display = "none";
    el.listingCard.style.display = "none";
    if (GNSession.status.auth === "failed") {
      GNSession.markBoot("ready", "dealer-auth-unknown");
    }
    return;
  }
  el.statusCard.style.display = "grid";
  /* Until the server answers, say so. The card used to show its default "Not applied" here, which
     looked like an answer and then sat there whenever the server was slow to wake up. */
  /* Step 1 is always the status check, on its own. The application form and the dealer dashboard
     stay hidden until the server has said which one this person should see. */
  if (!dealerKnown) renderStatusLoading();
  /* The profile only pre-fills a few boxes, so it must never hold the status check back. A one-shot
     Firebase read with no answer used to leave the page stuck here for ever. */
  loadProfile(current);
  await loadStatus();
});

async function loadProfile(current) {
  try {
    const snap = await withTimeout(
      get(ref(db, "users/" + current.uid)),
      PROFILE_TIMEOUT_MS,
      "The profile did not load in time.",
    );
    if (!user || user.uid !== current.uid) return;
    profile = snap.val() || {};
    prefill();
  } catch (e) {
    report("dealer: could not read the profile", e);
  }
}

/* Fills only boxes the person has not typed in, so a late profile never overwrites their typing. */
function prefill() {
  const fill = (id, value) => {
    const box = $(id);
    if (value && box && !box.value) box.value = value;
  };
  fill("business", profile.business);
  fill("phone", profile.phone);
  fill("location", profile.location);
  fill("listingLocation", profile.location);
}

/* ---------- status tracker ---------- */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* Ask the server for the application status, trying again when it does not answer. Resolves to the
   answer, or null once every try has failed or a newer request took over. */
async function fetchDealer(mine) {
  let lastError = null;
  for (let attempt = 1; attempt <= STATUS_TRIES; attempt += 1) {
    try {
      return await apiRead("/dealer/me", {}, { timeoutMs: STATUS_TIMEOUT_MS });
    } catch (e) {
      lastError = e;
      if (mine !== statusSeq) return null;
      if (/log in first/i.test(e.message || "")) break; // retrying cannot fix a missing login
      if (attempt < STATUS_TRIES) {
        if (!dealerKnown) {
          el.statusText.textContent = "Checking your application…";
          el.statusNote.textContent = `The server is waking up. Trying again (${attempt + 1} of ${STATUS_TRIES})…`;
        }
        await sleep(600 * attempt);
        if (mine !== statusSeq) return null;
      }
    }
  }
  report("dealer: could not read the application status", lastError);
  if (mine === statusSeq) toast((lastError && lastError.message) || "Could not read your dealer status.", "error");
  return null;
}

async function loadStatus() {
  const mine = ++statusSeq;
  const fresh = await fetchDealer(mine);
  if (mine !== statusSeq) return; // a newer request is already running
  if (!fresh) {
    /* A FAILED read is not "no application". It used to be turned into status "none", which put
       the Apply form in front of a dealer who was already approved or pending - after a tab sleep
       the page showed the wrong state and invited a second application. Keep what was known; if
       nothing was ever known, say so and offer a retry instead of guessing. */
    if (dealerKnown) return;
    renderStatusUnknown();
    return;
  }
  dealer = fresh;
  dealerKnown = true;
  renderStatus();
  /* only a verified dealer may publish, so only a verified dealer sees the listing form */
  if (dealer.status === "approved" && dealer.verified) {
    el.listingCard.style.display = "block";
    await loadListings();
  } else {
    el.listingCard.style.display = "none";
  }
}

function renderStatusLoading() {
  el.statusCard.setAttribute("aria-busy", "true");
  el.statusText.textContent = "Checking your application…";
  el.statusDot.className = "tracker-dot loading";
  el.statusNote.textContent = "This only takes a moment.";
  el.applyForm.style.display = "none";
  el.listingCard.style.display = "none";
  el.statusActions.innerHTML = "";
}

function renderStatusUnknown() {
  el.statusCard.setAttribute("aria-busy", "false");
  el.statusText.textContent = "We couldn't check your application";
  el.statusDot.className = "tracker-dot none";
  el.statusNote.textContent = "The server did not answer. Nothing has been lost; try again.";
  el.applyForm.style.display = "none";
  el.listingCard.style.display = "none";
  el.statusActions.innerHTML = "";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "dealer-cta ghost";
  button.textContent = "Try again";
  button.addEventListener("click", () => {
    renderStatusLoading();
    loadStatus();
  });
  el.statusActions.append(button);
}

function renderStatus() {
  el.statusCard.setAttribute("aria-busy", "false");
  const status = dealer.status || "none";
  el.statusText.textContent = applicationStatusText(status);
  el.statusDot.className = "tracker-dot " + status;
  el.statusNote.textContent =
    status === "approved" && !dealer.verified
      ? "Your account is approved but not verified yet, so listings stay off until that is fixed. Please contact support."
      : status === "pending"
        ? "Your application is with the admin team. You can withdraw it while it is waiting."
        : status === "rejected"
          ? dealer.note
            ? "Reason: " + dealer.note
            : "Your application was not approved. You can fix the details and apply again."
          : status === "approved" && dealer.verified
            ? `You are a verified dealer${dealer.business ? " (" + dealer.business + ")" : ""}. Your badge shows on every listing.`
            : status === "approved"
              ? ""
              : "Apply once, then publish product listings and sell offers.";

  /* the form is only offered when applying is actually possible */
  const canApply = status === "none" || status === "rejected" || status === "withdrawn";
  el.applyForm.style.display = canApply ? "block" : "none";
  if (canApply) el.applyBtn.textContent = status === "none" ? "Send application" : "Apply again";

  el.statusActions.innerHTML = "";
  if (status === "pending") {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "dealer-cta ghost";
    button.textContent = "Withdraw application";
    button.addEventListener("click", withdraw);
    el.statusActions.append(button);
  }
  if (status === "approved") {
    const link = document.createElement("a");
    link.className = "dealer-cta ghost";
    link.href = "home.html";
    link.textContent = "See your badge in the feed";
    el.statusActions.append(link);
  }
}

async function withdraw() {
  const sure = await confirmDialog({
    title: "Withdraw your application?",
    body: "You can apply again at any time.",
    confirmLabel: "Withdraw",
    cancelLabel: "Keep it",
  });
  if (!sure) return;
  try {
    await api("/dealer/withdraw", {});
    toast("Application withdrawn.");
    await loadStatus();
  } catch (e) {
    toast(e.message || "Could not withdraw the application.", "error");
  }
}

/* ---------- business proof upload ----------
   The picture starts uploading the moment it is chosen (the button stays as a retry), shows a
   percentage, and the application cannot be sent while it is still on its way. */
let proofBusy = false;

async function uploadProof() {
  const file = el.proofFile.files && el.proofFile.files[0];
  if (!file) {
    el.proofStatus.textContent = "Choose a picture of your document first.";
    el.proofStatus.classList.add("error");
    return;
  }
  if (proofBusy) return;
  proofBusy = true;
  const button = $("proofUpload");
  button.disabled = true;
  proofUrl = "";
  el.proofStatus.classList.remove("error");
  el.proofStatus.textContent = "Preparing…";
  try {
    proofUrl = await uploadImage(file, (pct) => {
      el.proofStatus.textContent = pct >= 100 ? "Saving…" : `Uploading… ${pct}%`;
    });
    el.proofStatus.textContent = "Proof uploaded ✓";
    $("proofThumbs").innerHTML = `
      <li class="thumb">
        <img src="${esc(proofUrl)}" alt="Your uploaded business proof" loading="lazy" decoding="async">
      </li>`;
  } catch (e) {
    report("dealer: proof upload failed", e);
    el.proofStatus.textContent = e.message || "That document could not be uploaded.";
    el.proofStatus.classList.add("error");
  }
  proofBusy = false;
  button.disabled = false;
}

el.proofFile?.addEventListener("change", () => {
  const file = el.proofFile.files && el.proofFile.files[0];
  $("proofThumbs").innerHTML = "";
  proofUrl = "";
  if (!file) {
    el.proofStatus.textContent = "";
    return;
  }
  uploadProof();
});
$("proofUpload")?.addEventListener("click", uploadProof);

/* ---------- application submit ---------- */
el.applyForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (saving) return;
  const body = {
    business: $("business").value.trim(),
    phone: $("phone").value.trim(),
    location: $("location").value.trim(),
    about: $("about").value.trim(),
    proof: proofUrl ? { url: proofUrl, kind: $("proofKind").value } : null,
  };
  if (!body.business || !body.phone || !body.location || body.about.length < 10) {
    setError(
      el.applyError,
      "Fill in every field. About your business needs at least 10 characters.",
    );
    return;
  }
  if (proofBusy) {
    setError(el.applyError, "Your proof is still uploading. One moment…");
    return;
  }
  if (!body.proof) {
    setError(el.applyError, "Upload your business proof before sending the application.");
    return;
  }
  saving = true;
  el.applyBtn.disabled = true;
  el.applyBtn.textContent = "Sending…";
  setError(el.applyError, "");
  try {
    await api("/dealer/apply", body);
    toast("Application sent. We will review it shortly.");
    el.applyForm.reset();
    $("proofThumbs").innerHTML = "";
    proofUrl = "";
    el.proofStatus.textContent = "";
    prefill();
    await loadStatus();
  } catch (e) {
    setError(el.applyError, e.message || "Could not send the application. Please try again.");
  }
  saving = false;
  el.applyBtn.disabled = false;
  el.applyBtn.textContent = dealer.status === "none" ? "Send application" : "Apply again";
});

/* ---------- listings ---------- */
async function loadListings() {
  el.myListings.setAttribute("aria-busy", "true");
  /* A one-shot read here had no deadline: a silent database left aria-busy="true" for ever. */
  clearTimeout(listingsTimer);
  listingsTimer = setTimeout(() => {
    if (listingsAnswered) return;
    el.myListings.innerHTML =
      '<p class="feed-note">Your listings did not load in time. Check your connection and try again.</p>';
    el.myListings.setAttribute("aria-busy", "false");
  }, LISTINGS_TIMEOUT_MS);
  listingsAnswered = false;
  try {
    /* Only this dealer's listings, newest first, capped: the browser never downloads the table.
       The database rules keep the read scoped the same way the feed does. */
    const snap = await withTimeout(
      get(query(ref(db, "posts"), orderByChild("uid"), equalTo(user.uid), limitToFirst(50))),
      LISTINGS_TIMEOUT_MS,
      "The database did not answer.",
    );
    const mine = snap.val() || {};
    listings = Object.entries(mine)
      .map(([id, post]) => ({ id, ...post }))
      .filter((post) => post.type === "Dealer")
      .sort((a, b) => (b.created || 0) - (a.created || 0));
    renderListings();
  } catch (e) {
    report("dealer: could not read your listings", e);
    el.myListings.innerHTML =
      '<p class="feed-note">Your listings could not be loaded. Check your connection, then come back to this tab or refresh.</p>';
  }
  listingsAnswered = true;
  clearTimeout(listingsTimer);
  el.myListings.setAttribute("aria-busy", "false");
}

function renderListings() {
  if (!listings.length) {
    el.myListings.innerHTML =
      '<p class="feed-note">No listings yet. Publish your first one above; it appears in the home feed right away.</p>';
    return;
  }
  el.myListings.innerHTML = `
    <ul class="listing-list">
      ${listings
        .map(
          (post) => `
        <li class="listing-row" data-id="${esc(post.id)}">
          <div>
            <strong>${esc(post.product || "Listing")}</strong>
            <span class="listing-meta">${esc(post.targetPrice || "")} · ${esc(timeAgo(post.created))}</span>
          </div>
          <div class="listing-actions">
            <button type="button" class="dealer-cta ghost" data-edit="${esc(post.id)}"
              aria-label="Edit listing ${esc(post.product || "")}">Edit</button>
            <button type="button" class="dealer-cta ghost" data-delete="${esc(post.id)}"
              aria-label="Delete listing ${esc(post.product || "")}">Delete</button>
          </div>
        </li>`,
        )
        .join("")}
    </ul>`;
}

el.myListings?.addEventListener("click", async (event) => {
  const edit = event.target.closest("[data-edit]");
  const del = event.target.closest("[data-delete]");
  if (edit) startEdit(edit.dataset.edit);
  if (del) await removeListing(del.dataset.delete, del);
});

function startEdit(id) {
  const post = listings.find((item) => item.id === id);
  if (!post) return;
  editingId = id;
  $("category").value = post.category || "";
  $("product").value = post.product || "";
  $("price").value = post.targetPriceValue || "";
  $("listingLocation").value = post.location || "";
  $("details").value = post.details || "";
  picker.set(post.images || []);
  el.publishBtn.textContent = "Save changes";
  el.cancelEdit.style.display = "inline-flex";
  $("listingForm").scrollIntoView({ block: "start", behavior: "smooth" });
  $("product").focus({ preventScroll: true });
}

async function removeListing(id, button) {
  const sure = await confirmDialog({
    title: "Delete this listing?",
    body: "Buyers will no longer see it. This cannot be undone.",
    confirmLabel: "Delete",
  });
  if (!sure) return;
  button.disabled = true;
  try {
    await api("/home/delete-post", { id });
    toast("Listing deleted.");
    await loadListings();
  } catch (e) {
    toast(e.message || "Could not delete that listing.", "error");
    button.disabled = false;
  }
}

el.cancelEdit?.addEventListener("click", () => {
  editingId = null;
  el.listingForm.reset();
  picker.clear();
  el.publishBtn.textContent = "Publish listing";
  el.cancelEdit.style.display = "none";
  setError(el.listingError, "");
});

el.listingForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (saving) return;
  const draft = {
    category: $("category").value,
    product: $("product").value.trim(),
    location: $("listingLocation").value.trim(),
    price: Number($("price").value),
    details: $("details").value.trim(),
  };
  if (
    !draft.category ||
    !draft.product ||
    !draft.location ||
    !(draft.price > 0) ||
    draft.details.length < 10
  ) {
    setError(el.listingError, "Fill in every field. Details need at least 10 characters.");
    return;
  }
  saving = true;
  el.publishBtn.disabled = true;
  setError(el.listingError, "");
  /* pictures still on their way are waited for (with a live percentage), never refused */
  if (picker.isBusy()) {
    const tick = setInterval(() => {
      el.publishBtn.textContent = `Uploading pictures… ${picker.progress()}%`;
    }, 200);
    el.publishBtn.textContent = `Uploading pictures… ${picker.progress()}%`;
    await picker.whenIdle();
    clearInterval(tick);
  }
  const body = { ...draft, type: "Dealer", images: picker.urls() };
  el.publishBtn.textContent = editingId ? "Saving…" : "Publishing…";
  try {
    if (editingId) {
      await api("/post/edit", {
        id: editingId,
        product: body.product,
        category: body.category,
        location: body.location,
        details: body.details,
        price: body.price,
        images: body.images,
      });
      toast("Listing updated.");
    } else {
      await api("/post/create", body);
      toast("Listing published.");
    }
    editingId = null;
    el.listingForm.reset();
    picker.clear();
    el.cancelEdit.style.display = "none";
    el.publishBtn.textContent = "Publish listing";
    await loadListings();
  } catch (e) {
    setError(el.listingError, e.message || "Could not save the listing. Please try again.");
  }
  saving = false;
  el.publishBtn.disabled = false;
  el.publishBtn.textContent = editingId ? "Save changes" : "Publish listing";
});

function setError(node, text) {
  if (!node) return;
  node.textContent = text || "";
  node.classList.toggle("error", !!text);
}
