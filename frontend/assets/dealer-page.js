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
import { db, api, report, watchAuth } from "./core.js";
import { esc, timeAgo, createToast, confirmDialog, applicationStatusText } from "./utils.js";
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

const picker = createImagePicker({
  inputId: "listingImages",
  listId: "listingThumbs",
  statusId: "listingImagesStatus",
  max: 6,
});

/* ---------- who is here ---------- */
watchAuth(async (current) => {
  user = current;
  el.checking.style.display = "none";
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
  try {
    const snap = await get(ref(db, "users/" + current.uid));
    profile = snap.val() || {};
    prefill();
  } catch (e) {
    report("dealer: could not read the profile", e);
  }
  await loadStatus();
});

function prefill() {
  if (profile.business) $("business").value = profile.business;
  if (profile.phone) $("phone").value = profile.phone;
  if (profile.location) {
    $("location").value = profile.location;
    $("listingLocation").value = profile.location;
  }
}

/* ---------- status tracker ---------- */
async function loadStatus() {
  try {
    dealer = await api("/dealer/me", {});
  } catch (e) {
    report("dealer: could not read the application status", e);
    dealer = { status: "none", verified: false, applied: false };
    toast(e.message || "Could not read your dealer status.", "error");
  }
  renderStatus();
  /* only a verified dealer may publish, so only a verified dealer sees the listing form */
  if (dealer.status === "approved" && dealer.verified) {
    el.listingCard.style.display = "block";
    await loadListings();
  } else {
    el.listingCard.style.display = "none";
  }
}

function renderStatus() {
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

/* ---------- business proof upload ---------- */
el.proofFile?.addEventListener("change", () => {
  const file = el.proofFile.files && el.proofFile.files[0];
  if (!file) return;
  el.proofStatus.textContent = file.name;
});

$("proofUpload")?.addEventListener("click", async (event) => {
  const file = el.proofFile.files && el.proofFile.files[0];
  if (!file) {
    el.proofStatus.textContent = "Choose a picture of your document first.";
    el.proofStatus.classList.add("error");
    return;
  }
  const button = event.currentTarget;
  button.disabled = true;
  el.proofStatus.classList.remove("error");
  el.proofStatus.textContent = "Uploading…";
  try {
    proofUrl = await uploadImage(file);
    el.proofStatus.textContent = "Proof uploaded.";
    $("proofThumbs").innerHTML = `
      <li class="thumb">
        <img src="${esc(proofUrl)}" alt="Your uploaded business proof" loading="lazy" decoding="async">
      </li>`;
  } catch (e) {
    report("dealer: proof upload failed", e);
    el.proofStatus.textContent = e.message || "That document could not be uploaded.";
    el.proofStatus.classList.add("error");
  }
  button.disabled = false;
});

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
  try {
    /* Only this dealer's listings, newest first, capped: the browser never downloads the table.
       The database rules keep the read scoped the same way the feed does. */
    const snap = await get(
      query(ref(db, "posts"), orderByChild("uid"), equalTo(user.uid), limitToFirst(50)),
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
      '<p class="feed-note">Your listings could not be loaded. Please refresh.</p>';
  }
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
  if (picker.isBusy()) {
    setError(el.listingError, "Pictures are still uploading. One moment…");
    return;
  }
  const body = {
    category: $("category").value,
    product: $("product").value.trim(),
    location: $("listingLocation").value.trim(),
    price: Number($("price").value),
    details: $("details").value.trim(),
    type: "Dealer",
    images: picker.urls(),
  };
  if (
    !body.category ||
    !body.product ||
    !body.location ||
    !(body.price > 0) ||
    body.details.length < 10
  ) {
    setError(el.listingError, "Fill in every field. Details need at least 10 characters.");
    return;
  }
  saving = true;
  el.publishBtn.disabled = true;
  el.publishBtn.textContent = editingId ? "Saving…" : "Publishing…";
  setError(el.listingError, "");
  try {
    if (editingId) {
      await api("/post/edit", {
        id: editingId,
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
});

function setError(node, text) {
  if (!node) return;
  node.textContent = text || "";
  node.classList.toggle("error", !!text);
}
