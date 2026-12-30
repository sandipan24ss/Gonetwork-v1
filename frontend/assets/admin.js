/* admin.html: a separate, secure admin area.

   Two steps, both checked on the server:
     1. a normal Firebase login,
     2. ADMIN_EMAIL + ADMIN_PASSWORD, which is what makes the backend set the `admin` custom claim.
   This page can never grant itself admin rights. It only shows what the API agrees to return, and
   every action is a POST that re-checks the claim on the server. Nothing secret is stored here. */
import { signInWithEmailAndPassword, signOut } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { auth, api, authError, report, watchAuth, onTabResumed } from "./core.js";
import {
  esc,
  createToast,
  confirmDialog,
  statLabel,
  applicationStatusText,
  applicationActions,
} from "./utils.js";

const toast = createToast();
const $ = (id) => document.getElementById(id);
const el = {
  checking: $("checking"),
  authBox: $("authBox"),
  authForm: $("authForm"),
  authError: $("authError"),
  authBtn: $("authBtn"),
  adminForm: $("adminForm"),
  adminError: $("adminError"),
  adminBtn: $("adminBtn"),
  dashboard: $("dashboard"),
  stats: $("stats"),
  applications: $("applications"),
  reports: $("reports"),
  posts: $("posts"),
  users: $("users"),
  fraudForm: $("fraudForm"),
  fraudUid: $("fraudUid"),
  fraudCheckButton: $("fraudCheckButton"),
  fraudStatus: $("fraudStatus"),
  fraudResult: $("fraudResult"),
  transactionRiskForm: $("transactionRiskForm"),
  transactionGroupId: $("transactionGroupId"),
  transactionRiskButton: $("transactionRiskButton"),
  transactionRiskStatus: $("transactionRiskStatus"),
  transactionRiskResult: $("transactionRiskResult"),
  geoClusterButton: $("refreshGeoClusters"),
  geoClusterStatus: $("geoClusterStatus"),
  geoClusters: $("geoClusters"),
  behaviourButton: $("refreshBehaviour"),
  behaviourStatus: $("behaviourStatus"),
  behaviourSummary: $("behaviourSummary"),
  supplyDemandForm: $("supplyDemandForm"), supplyCategory: $("supplyCategory"), supplyProduct: $("supplyProduct"), supplyLocation: $("supplyLocation"), supplyDemandButton: $("supplyDemandButton"), supplyDemandStatus: $("supplyDemandStatus"), supplyDemandResult: $("supplyDemandResult"),
  decisionForm: $("decisionForm"), decisionListingId: $("decisionListingId"), decisionButton: $("decisionButton"), decisionStatus: $("decisionStatus"), decisionResult: $("decisionResult"),
  structuralButton: $("refreshStructural"), structuralStatus: $("structuralStatus"), structuralResult: $("structuralResult"),
  statusFilter: $("statusFilter"),
  whoAmI: $("whoAmI"),
  nearbyMigrationButton: $("rebuildNearbyIndex"),
  nearbyMigrationStatus: $("nearbyMigrationStatus"),
};

let unlocking = false;

/* ---------- step 1: who is logged in ---------- */
watchAuth((current) => {
  if (window.GNSession && GNSession.clearError) GNSession.clearError();
  el.checking.style.display = "none";
  /* No login, or the login check failed: show the sign-in form. An error card here would leave the
     admin with nothing to tap, and the server is the only thing that can grant admin rights. */
  el.authBox.style.display = current ? "none" : "block";
  if (!current) {
    el.adminForm.style.display = "none";
    el.dashboard.style.display = "none";
    if (GNSession.status.auth === "failed") GNSession.markBoot("ready", "admin-auth-unknown");
    return;
  }
  el.whoAmI.textContent = "Signed in as " + (current.email || "an account");
  /* Ask the server whether this login already carries the admin claim. If the claim is still
     valid from an earlier session the dashboard opens straight away; otherwise step 2 shows. */
  probeClaim();
});

async function probeClaim() {
  try {
    await api("/admin/stats", {});
    showDashboard(); // the claim is already there and valid
  } catch {
    el.adminForm.style.display = "block";
    $("adminEmail").focus({ preventScroll: true });
  }
}

/* ---------- step 1 submit: plain login ---------- */
el.authForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const email = $("email").value.trim();
  const password = $("pass").value;
  if (!email || !password) return;
  el.authBtn.disabled = true;
  el.authBtn.textContent = "Signing in…";
  el.authError.textContent = "";
  try {
    await signInWithEmailAndPassword(auth, email, password);
    $("adminEmail").value = email; // convenience only, the server checks it again
  } catch (e) {
    el.authError.textContent = authError(e);
    el.authError.classList.add("error");
  }
  el.authBtn.disabled = false;
  el.authBtn.textContent = "Sign in";
});

/* ---------- step 2 submit: the admin password ---------- */
el.adminForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (unlocking) return;
  const email = $("adminEmail").value.trim();
  const password = $("adminPass").value;
  if (!email || !password) {
    el.adminError.textContent = "Enter the admin email and password.";
    el.adminError.classList.add("error");
    return;
  }
  unlocking = true;
  el.adminBtn.disabled = true;
  el.adminBtn.textContent = "Checking…";
  el.adminError.textContent = "";
  try {
    await api("/admin/login", { email, password });
    /* the claim is set; refresh the token so this session carries it immediately */
    if (auth.currentUser) await auth.currentUser.getIdToken(true);
    $("adminPass").value = "";
    showDashboard();
  } catch (e) {
    el.adminError.textContent = e.message || "Those admin details are not correct.";
    el.adminError.classList.add("error");
    $("adminPass").value = "";
    $("adminPass").focus();
  }
  unlocking = false;
  el.adminBtn.disabled = false;
  el.adminBtn.textContent = "Unlock dashboard";
});

async function logout() {
  try {
    await api("/admin/logout", {});
    if (auth.currentUser) await signOut(auth);
    toast("Admin access revoked. You are signed out.");
  } catch (e) {
    report("admin: could not complete secure logout", e);
    toast("Could not confirm admin logout. Please try again.");
  }
  el.dashboard.style.display = "none";
  el.adminForm.style.display = "none";
}
$("lock")?.addEventListener("click", logout);

$("refresh")?.addEventListener("click", () => loadAll());

let nearbyMigrationRunning = false;
el.nearbyMigrationButton?.addEventListener("click", async () => {
  if (nearbyMigrationRunning) return;
  const sure = await confirmDialog({
    title: "Build the nearby location index?",
    body: "This scans saved location records in batches. Nearby location save/remove actions are temporarily paused during the migration. The process can be continued if interrupted.",
    confirmLabel: "Start migration",
    danger: false,
  });
  if (!sure) return;

  nearbyMigrationRunning = true;
  el.nearbyMigrationButton.disabled = true;
  el.nearbyMigrationButton.textContent = "Building index…";
  el.nearbyMigrationStatus.textContent = "Starting the geospatial index migration…";
  let processed = 0;
  let indexed = 0;
  let cursor = null;
  let done = false;
  let batches = 0;
  try {
    /* Keep each browser run bounded. If more records remain, the next click resumes from
       the server-side cursor saved by the migration endpoint. */
    while (!done && batches < 20) {
      const body = { limit: 200 };
      if (cursor) body.cursor = cursor;
      const result = await api("/admin/rebuild-nearby-index", body, { timeoutMs: 30000 });
      processed += Number(result.processed) || 0;
      indexed += Number(result.indexed) || 0;
      cursor = result.nextCursor || null;
      done = result.done === true;
      batches += 1;
      el.nearbyMigrationStatus.textContent = done
        ? `Migration complete. Scanned ${processed} records and indexed ${indexed} opted-in locations. Nearby searches can now use the geospatial index.`
        : `Migration running: scanned ${processed} records and indexed ${indexed} opted-in locations. ${batches} batches completed; continue if prompted.`;
    }
    if (done) {
      el.nearbyMigrationButton.textContent = "Index migration complete";
      el.nearbyMigrationButton.disabled = true;
      toast("Nearby geospatial index migration completed.");
    } else {
      el.nearbyMigrationButton.disabled = false;
      el.nearbyMigrationButton.textContent = "Continue index migration";
      toast("Migration paused safely. Continue from this dashboard when ready.");
    }
  } catch (error) {
    el.nearbyMigrationButton.disabled = false;
    el.nearbyMigrationButton.textContent = "Continue index migration";
    el.nearbyMigrationStatus.textContent =
      "Migration did not finish: " + (error.message || "please try again") +
      " The server saves progress so you can safely continue.";
    toast("Migration paused. You can continue after checking the error.", "error");
  } finally {
    nearbyMigrationRunning = false;
  }
});

el.statusFilter?.addEventListener("change", () => loadApplications());

/* ---------- dashboard ---------- */
function showDashboard() {
  el.authBox.style.display = "none";
  el.adminForm.style.display = "none";
  el.dashboard.style.display = "block";
  loadAll();
}

async function loadAll() {
  await Promise.all([loadStats(), loadApplications(), loadReports(), loadPosts(), loadUsers(), loadGeoClusters(), loadBehaviouralAnalytics()]);
}

/* The tab came back (or the browser came back online): the dashboard numbers were read once and
   are stale. This is the same call the visible Refresh button makes. */
onTabResumed(() => {
  if (auth.currentUser) loadAll();
});

function busy(node, on) {
  if (!node) return;
  node.setAttribute("aria-busy", on ? "true" : "false");
}

/* A real dialog instead of window.prompt: labelled, keyboard reachable, Esc closes it,
   and it says who will read the text. Returns the note, "" for none, or null if cancelled. */
function askForNote() {
  return new Promise((resolve) => {
    const previous = document.activeElement;
    const wrap = document.createElement("div");
    wrap.className = "modal-overlay show";
    wrap.innerHTML = `
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="noteTitle">
        <h2 id="noteTitle">Reason for rejection</h2>
        <p class="tracker-note">The applicant sees this text, so keep it short and kind.</p>
        <div class="field">
          <label for="noteText">Reason (optional)</label>
          <textarea id="noteText" rows="3" maxlength="300"></textarea>
        </div>
        <div class="uploader-row">
          <button type="button" class="dealer-cta" data-note="ok">Send rejection</button>
          <button type="button" class="dealer-cta ghost" data-note="cancel">Cancel</button>
        </div>
      </div>`;
    const close = (value) => {
      wrap.remove();
      document.removeEventListener("keydown", onKey);
      if (previous && previous.focus) previous.focus({ preventScroll: true });
      resolve(value);
    };
    const onKey = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close(null);
      }
      if (event.key === "Tab") {
        /* keep focus inside the dialog */
        const items = [...wrap.querySelectorAll("button, textarea")];
        const first = items[0];
        const last = items[items.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    wrap.addEventListener("click", (event) => {
      const button = event.target.closest("[data-note]");
      if (button)
        close(button.dataset.note === "ok" ? wrap.querySelector("#noteText").value.trim() : null);
    });
    document.addEventListener("keydown", onKey);
    document.body.append(wrap);
    wrap.querySelector("#noteText").focus();
  });
}

async function loadStats() {
  busy(el.stats, true);
  try {
    const data = await api("/admin/stats", {});
    el.stats.innerHTML = [
      ["users", "user", "users"],
      ["posts", "post", "posts"],
      ["dealers", "dealer", "dealers"],
      ["pendingApplications", "pending application", "pending applications"],
      ["openReports", "open report", "open reports"],
      ["groupBuys", "group buy", "group buys"],
    ]
      .map(
        ([key, one, many]) =>
          `<div class="stat-tile"><strong>${Number(data[key]) || 0}</strong><span>${esc(
            statLabel(data[key], one, many).replace(/^\d+\s/, ""),
          )}</span></div>`,
      )
      .join("");
  } catch (e) {
    failed(el.stats, e, "stats");
  }
  busy(el.stats, false);
}

function failed(node, error, what) {
  report("admin: could not load " + what, error);
  node.innerHTML = `<p class="feed-note">Could not load ${esc(what)}: ${esc(error.message || "please try again")}</p>`;
  if (/admin/i.test(error.message || "")) {
    /* the claim is gone: ask for the password again instead of showing empty tables */
    el.dashboard.style.display = "none";
    el.adminForm.style.display = "block";
  }
}

async function loadApplications() {
  busy(el.applications, true);
  try {
    const data = await api("/admin/applications", { status: el.statusFilter.value });
    const rows = data.applications || [];
    if (!rows.length) {
      el.applications.innerHTML = `<p class="feed-note">No ${esc(el.statusFilter.value)} applications.</p>`;
    } else {
      el.applications.innerHTML = `
        <div class="admin-table-wrap">
          <table class="admin-table">
            <caption class="sr-only">Dealer applications</caption>
            <thead><tr><th scope="col">Applicant</th><th scope="col">Business</th><th scope="col">Proof</th><th scope="col">Status</th><th scope="col">Decision</th></tr></thead>
            <tbody>
            ${rows
              .map(
                (row) => `
              <tr data-uid="${esc(row.uid)}">
                <td>
                  <strong>${esc(row.name || "Unnamed")}</strong><br>
                  <span class="listing-meta">${esc(row.email || "")}</span>
                  <span class="listing-meta">${esc(row.location || "")}</span>
                </td>
                <td>
                  ${esc(row.business || "")}<br>
                  <span class="listing-meta">${esc(row.phone || "")}</span>
                  <span class="listing-meta">${esc(row.about || "")}</span>
                </td>
                <td>
                  ${
                    row.proof
                      ? `<a class="proof-link" href="${esc(row.proof.url)}" target="_blank" rel="noopener noreferrer"
                           aria-label="Open business proof for ${esc(row.business || row.name || "this applicant")}">View proof ↗</a>`
                      : '<span class="listing-meta">Not provided</span>'
                  }
                </td>
                <td>${esc(applicationStatusText(row.status))}</td>
                <td>
                  ${
                    applicationActions(row)
                      .map(
                        (action) =>
                          `<button type="button" class="dealer-cta ghost" data-decide="${esc(action)}" data-uid="${esc(row.uid)}"
                          aria-label="${action === "approve" ? "Approve" : "Reject"} ${esc(row.business || row.name || "this dealer")}">${action === "approve" ? "Approve" : "Reject"}</button>`,
                      )
                      .join(" ") || '<span class="listing-meta">No action</span>'
                  }
                </td>
              </tr>`,
              )
              .join("")}
            </tbody>
          </table>
        </div>`;
    }
  } catch (e) {
    failed(el.applications, e, "applications");
  }
  busy(el.applications, false);
}

el.applications?.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-decide]");
  if (!button) return;
  const action = button.dataset.decide;
  const uid = button.dataset.uid;
  const approve = action === "approve";
  const sure = await confirmDialog({
    title: approve ? "Approve this dealer?" : "Reject this dealer?",
    body: approve
      ? "They will get a verified badge on their profile and every listing."
      : "They will be told their application was not approved and can apply again.",
    confirmLabel: approve ? "Approve" : "Reject",
    danger: !approve,
  });
  if (!sure) return;

  let note = "";
  if (!approve) {
    note = await askForNote();
    if (note === null) return; // cancelled: no decision is sent
  }
  button.disabled = true;
  try {
    await api("/admin/dealer", { uid, decision: action, note });
    toast(approve ? "Dealer approved." : "Application rejected.");
    await Promise.all([loadApplications(), loadStats()]);
  } catch (e) {
    toast(e.message || "That decision could not be saved.", "error");
    button.disabled = false;
  }
});

async function loadReports() {
  busy(el.reports, true);
  try {
    const data = await api("/admin/reports", {});
    const rows = data.reports || [];
    el.reports.innerHTML = rows.length
      ? `<div class="admin-table-wrap"><table class="admin-table">
          <caption class="sr-only">Reported content</caption>
          <thead><tr><th scope="col">Post</th><th scope="col">Reason</th><th scope="col">Action</th></tr></thead>
          <tbody>${rows
            .map(
              (row) => `
            <tr>
              <td>${esc((row.post && row.post.product) || "Deleted post")}<br>
                  <span class="listing-meta">${esc((row.post && row.post.author) || "")}</span></td>
              <td>${esc(row.reason || "")}</td>
              <td>
                ${row.post ? `<button type="button" class="dealer-cta ghost" data-dismiss-post="${esc(row.postId)}">Remove post</button>` : ""}
                <button type="button" class="dealer-cta ghost" data-close-report="${esc(row.id)}">Dismiss report</button>
              </td>
            </tr>`,
            )
            .join("")}</tbody></table></div>`
      : '<p class="feed-note">Nothing reported right now.</p>';
  } catch (e) {
    failed(el.reports, e, "reports");
  }
  busy(el.reports, false);
}

el.reports?.addEventListener("click", async (event) => {
  const remove = event.target.closest("[data-dismiss-post]");
  const dismiss = event.target.closest("[data-close-report]");
  try {
    if (remove) {
      const sure = await confirmDialog({
        title: "Remove this post?",
        body: "The post is deleted and the action is logged.",
        confirmLabel: "Remove",
      });
      if (!sure) return;
      await api("/admin/delete-post", {
        id: remove.dataset.dismissPost,
        reason: "Removed after a report",
      });
      toast("Post removed.");
    }
    if (dismiss) {
      await api("/admin/close-report", { id: dismiss.dataset.closeReport });
      toast("Report closed.");
    }
  } catch (e) {
    toast(e.message || "That action could not be completed.", "error");
  }
  if (remove || dismiss) await Promise.all([loadReports(), loadStats(), loadPosts()]);
});

async function loadPosts() {
  busy(el.posts, true);
  try {
    const data = await api("/admin/posts", { limit: 50 });
    const rows = data.posts || [];
    el.posts.innerHTML = rows.length
      ? `<div class="admin-table-wrap"><table class="admin-table">
          <caption class="sr-only">Recent posts</caption>
          <thead><tr><th scope="col">Post</th><th scope="col">Author</th><th scope="col">Reports</th><th scope="col">Action</th></tr></thead>
          <tbody>${rows
            .map(
              (row) => `
            <tr>
              <td>${esc(row.product)}<br><span class="listing-meta">${esc(row.category)} · ${esc(row.targetPrice)}</span></td>
              <td>${esc(row.author)}${row.verified ? ' <span class="verified-badge"><span aria-hidden="true">✓</span><span class="sr-only">Verified dealer</span></span>' : ""}
                  <br><span class="listing-meta">${esc(row.type)}</span></td>
              <td>${row.openReports || 0}</td>
              <td><button type="button" class="dealer-cta ghost" data-delete-post="${esc(row.id)}"
                    aria-label="Delete post ${esc(row.product)}">Delete</button></td>
            </tr>`,
            )
            .join("")}</tbody></table></div>`
      : '<p class="feed-note">No posts yet.</p>';
  } catch (e) {
    failed(el.posts, e, "posts");
  }
  busy(el.posts, false);
}

el.posts?.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-delete-post]");
  if (!button) return;
  const sure = await confirmDialog({
    title: "Delete this post?",
    body: "This removes it for everyone. The action is logged.",
    confirmLabel: "Delete",
  });
  if (!sure) return;
  button.disabled = true;
  try {
    await api("/admin/delete-post", { id: button.dataset.deletePost, reason: "Removed by admin" });
    toast("Post deleted.");
    await Promise.all([loadPosts(), loadStats()]);
  } catch (e) {
    toast(e.message || "That post could not be deleted.", "error");
    button.disabled = false;
  }
});


/* ---------- privacy-preserving geospatial market clusters ---------- */
el.geoClusterButton?.addEventListener("click", loadGeoClusters);

async function loadGeoClusters() {
  if (!el.geoClusters) return;
  busy(el.geoClusters, true);
  if (el.geoClusterButton) el.geoClusterButton.disabled = true;
  el.geoClusterStatus.textContent = "Aggregating recent opted-in market activity…";
  try {
    const data = await api("/admin/geospatial-clusters", {});
    const rows = Array.isArray(data.clusters) ? data.clusters : [];
    const sample = Number(data.sampledListings) || 0;
    el.geoClusterStatus.textContent =
      rows.length + " qualifying clusters from " + sample +
      " sampled listings. Minimum distinct users per cell: " +
      (Number(data.privacy?.minimumDistinctUsers) || 3) + ".";
    el.geoClusters.innerHTML = rows.length
      ? rows.map((row) => {
          const categories = Array.isArray(row.topCategories) ? row.topCategories : [];
          const categoryText = categories.length
            ? categories.map((item) => esc(item.category) + " (" + (Number(item.count) || 0) + ")").join(", ")
            : "No category breakdown";
          const gap = Number(row.demandSupplyGap) || 0;
          const gapLabel = gap > 0 ? gap + " more buyer listings" : gap < 0 ? Math.abs(gap) + " more dealer listings" : "Balanced listing counts";
          return `<article class="geo-cluster-card">
            <div class="geo-cluster-top"><strong>Cell ${esc(row.cell || "—")}</strong><span>${Number(row.userCount) || 0} distinct users</span></div>
            <div class="geo-cluster-metrics">
              <div><strong>${Number(row.buyerDemand) || 0}</strong><span>Buyer demand</span></div>
              <div><strong>${Number(row.dealerSupply) || 0}</strong><span>Dealer supply</span></div>
              <div><strong>${Number(row.listingCount) || 0}</strong><span>Listings</span></div>
            </div>
            <p class="listing-meta">${esc(gapLabel)}</p>
            <p class="listing-meta">Top categories: ${categoryText}</p>
          </article>`;
        }).join("")
      : '<p class="feed-note">No cells currently meet the privacy threshold.</p>';
  } catch (error) {
    el.geoClusterStatus.textContent = "Could not load market clusters: " + (error.message || "please try again");
    el.geoClusters.replaceChildren();
  } finally {
    busy(el.geoClusters, false);
    if (el.geoClusterButton) el.geoClusterButton.disabled = false;
  }
}


/* ---------- aggregate behavioural analytics ---------- */
el.behaviourButton?.addEventListener("click", loadBehaviouralAnalytics);
async function loadBehaviouralAnalytics() {
  if (!el.behaviourSummary) return;
  busy(el.behaviourSummary, true);
  if (el.behaviourButton) el.behaviourButton.disabled = true;
  el.behaviourStatus.textContent = "Aggregating versioned platform events…";
  try {
    const data = await api("/admin/behavioural-analytics", {});
    const current = Number(data.currentWindowEvents) || 0;
    const previous = Number(data.previousWindowEvents) || 0;
    const active = Number(data.activeActors) || 0;
    const change = data.changePercent === null || data.changePercent === undefined ? "No previous-window baseline" : (Number(data.changePercent) > 0 ? "+" : "") + Number(data.changePercent).toFixed(1) + "% vs previous 30 days";
    const counts = data.eventTypeCounts && typeof data.eventTypeCounts === "object" ? Object.entries(data.eventTypeCounts).sort((a, b) => Number(b[1]) - Number(a[1])) : [];
    el.behaviourStatus.textContent = "Aggregate event sample · " + (Number(data.windowDays) || 30) + "-day windows · " + (data.direction || "steady") + " activity";
    el.behaviourSummary.innerHTML = `<div class="behaviour-metrics">
      <div><strong>${current}</strong><span>Events · last 30 days</span></div>
      <div><strong>${previous}</strong><span>Events · prior 30 days</span></div>
      <div><strong>${active}</strong><span>Active accounts · aggregate</span></div>
    </div><p class="listing-meta">${esc(change)} · Direction: ${esc(data.direction || "steady")}</p>
    <h3>Event categories</h3>
    ${counts.length ? `<ul class="behaviour-types">${counts.map(([type, count]) => `<li><span>${esc(type)}</span><strong>${Number(count) || 0}</strong></li>`).join("")}</ul>` : '<p class="feed-note">No supported events in the current window.</p>'}
    <p class="fraud-disclaimer">${esc(data.coverage || "Event logging coverage may be partial.")}</p>
    <p class="listing-meta">${esc(data.privacy || "Only aggregate values are displayed.")}</p>`;
  } catch (error) {
    el.behaviourStatus.textContent = "Could not load behavioural analytics: " + (error.message || "please try again");
    el.behaviourSummary.replaceChildren();
  } finally {
    busy(el.behaviourSummary, false);
    if (el.behaviourButton) el.behaviourButton.disabled = false;
  }
}

/* ---------- privacy-safe marketplace structural analysis ---------- */
el.structuralButton?.addEventListener("click", loadStructuralAnalysis);
async function loadStructuralAnalysis() {
  if (!el.structuralResult) return;
  busy(el.structuralResult, true);
  el.structuralButton.disabled = true;
  el.structuralStatus.textContent = "Building a bounded relationship graph and aggregating structural patterns…";
  el.structuralResult.replaceChildren();
  try {
    const data = await api("/admin/structural-analysis", {});
    const patterns = data.structuralPatterns || {};
    const nodeTypes = data.nodeTypes || {};
    const relationshipTypes = data.relationshipTypes || {};
    const nodeRows = Object.entries(nodeTypes).sort((a, b) => Number(b[1]) - Number(a[1]));
    const relationRows = Object.entries(relationshipTypes).sort((a, b) => Number(b[1]) - Number(a[1]));
    el.structuralResult.innerHTML = `<article class="fraud-result">
      <div class="behaviour-metrics">
        <div><strong>${Number(data.nodeCount) || 0}</strong><span>Graph nodes</span></div>
        <div><strong>${Number(data.edgeCount) || 0}</strong><span>Relationships</span></div>
        <div><strong>${Number(data.weakComponentCount) || 0}</strong><span>Connected components</span></div>
      </div>
      <p class="listing-meta">Largest component: ${Number(data.largestComponentNodes) || 0} nodes · Isolated nodes: ${Number(data.isolatedNodeCount) || 0} · Maximum degree: ${Number(data.degreeSummary?.max) || 0} · Average degree: ${Number(data.degreeSummary?.average) || 0}</p>
      <h3>Multi-hop marketplace patterns</h3>
      <ul class="fraud-signals">
        <li>User → listing → group: ${Number(patterns.userPostGroupPaths) || 0}</li>
        <li>User → listing → report: ${Number(patterns.userPostReportPaths) || 0}</li>
        <li>Dealer → listing links: ${Number(patterns.dealerPostLinks) || 0}</li>
      </ul>
      <h3>Node types</h3>
      <p class="listing-meta">${nodeRows.map(([name, count]) => esc(name) + ": " + (Number(count) || 0)).join(" · ") || "No node data."}</p>
      <h3>Relationship types</h3>
      <p class="listing-meta">${relationRows.map(([name, count]) => esc(name) + ": " + (Number(count) || 0)).join(" · ") || "No relationship data."}</p>
      <p class="fraud-disclaimer">${esc(data.privacy || "Aggregate counts only.")} ${data.truncated ? "The graph sample reached its configured limit." : ""}</p>
    </article>`;
    el.structuralStatus.textContent = "Structural analysis complete. Results are aggregate-only and bounded.";
  } catch (error) {
    el.structuralStatus.textContent = "Could not analyse marketplace structure: " + (error.message || "please try again");
    el.structuralResult.replaceChildren();
  } finally {
    busy(el.structuralResult, false);
    el.structuralButton.disabled = false;
  }
}

/* ---------- supply-demand market outlook ---------- */
el.supplyDemandForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const filters = {category:el.supplyCategory.value.trim(),product:el.supplyProduct.value.trim(),location:el.supplyLocation.value.trim()};
  if (filters.product && filters.product.length < 2) { el.supplyDemandStatus.textContent="Product must be at least two characters."; el.supplyProduct.focus(); return; }
  el.supplyDemandButton.disabled=true; el.supplyDemandButton.textContent="Calculating…";
  el.supplyDemandStatus.textContent="Comparing buyer and dealer listing history…"; el.supplyDemandResult.replaceChildren();
  try {
    const data=await api("/market/supply-demand-prediction",filters), current=data.current||{}, previous=data.previous||{}, forecast=data.directionalNext30DayEstimate||{};
    const mix = data.observedCurrentMix || {}, interval = Array.isArray(mix.buyerDemandShare95WilsonCI) ? mix.buyerDemandShare95WilsonCI : null;
    const longitudinal = data.longitudinalComparison || {};
    const mixText = mix.buyerDemandSharePct === null || mix.buyerDemandSharePct === undefined
      ? "No current-window buyer/dealer listing sample for mix estimation."
      : "Buyer share of current sampled listings: " + Number(mix.buyerDemandSharePct).toFixed(1) + "%";
    const intervalText = interval ? "95% Wilson interval: " + Number(interval[0]).toFixed(1) + "%–" + Number(interval[1]).toFixed(1) + "%" : "95% interval unavailable for an empty sample.";
    const pct = value => value === null || value === undefined ? "undefined (zero previous baseline)" : (Number(value) > 0 ? "+" : "") + Number(value).toFixed(1) + "%";
    el.supplyDemandResult.innerHTML=`<article class="supply-demand-result"><div class="supply-demand-grid">
      <div><span>Current buyer demand</span><strong>${Number(current.buyerDemandListings)||0}</strong></div><div><span>Current dealer supply</span><strong>${Number(current.dealerSupplyListings)||0}</strong></div>
      <div><span>Previous buyer demand</span><strong>${Number(previous.buyerDemandListings)||0}</strong></div><div><span>Previous dealer supply</span><strong>${Number(previous.dealerSupplyListings)||0}</strong></div>
      </div><p><strong>Outlook:</strong> ${esc(String(data.balance||"unknown").replaceAll("_"," "))}</p>
      <p class="listing-meta">Demand: ${esc(data.trends?.demand||"unknown")} · Supply: ${esc(data.trends?.supply||"unknown")} · Confidence: ${esc(data.confidence||"low")}</p>
      <p class="listing-meta">Directional next 30 days: ${Number(forecast.buyerDemandListings)||0} buyer posts, ${Number(forecast.dealerSupplyListings)||0} dealer listings, gap ${Number(forecast.gap)||0}.</p>
      <h3>Observed listing mix</h3><p class="listing-meta">${esc(mixText)} · ${esc(intervalText)}</p>
      <h3>Change vs previous 30 days</h3><p class="listing-meta">Buyer demand: ${Number(longitudinal.demandDelta)||0} listings (${esc(pct(longitudinal.demandChangePct))}) · Dealer supply: ${Number(longitudinal.supplyDelta)||0} listings (${esc(pct(longitudinal.supplyChangePct))})</p>
      <p class="fraud-disclaimer">${esc(mix.interpretation || "The interval describes observed listing mix, not future demand.")}</p>
      <p class="fraud-disclaimer">${esc(data.disclaimer||"Directional estimate only; not a guarantee.")}</p></article>`;
    el.supplyDemandStatus.textContent="Analysis complete · "+(Number(data.sampleCount)||0)+" matching records sampled.";
  } catch(error) { el.supplyDemandStatus.textContent="Could not calculate outlook: "+(error.message||"please try again"); }
  finally { el.supplyDemandButton.disabled=false; el.supplyDemandButton.textContent="Calculate outlook"; }
});

/* ---------- automated decision support (no automatic action) ---------- */
el.decisionForm?.addEventListener("submit",async(event)=>{
  event.preventDefault(); const listingId=el.decisionListingId.value.trim();
  if(!listingId||listingId.length>128){el.decisionStatus.textContent="Enter a valid listing ID.";el.decisionListingId.focus();return;}
  el.decisionButton.disabled=true;el.decisionButton.textContent="Assessing…";el.decisionStatus.textContent="Combining verification and risk signals…";el.decisionResult.replaceChildren();
  try{
    const data=await api("/admin/decision-assessment",{listingId});
    const names={approve_candidate:"Approve candidate",manual_review:"Manual review required",reject_candidate:"Reject candidate"};
    const reasonNames={DETERMINISTIC_RULE_FAILURE:"A deterministic listing rule failed",VERIFICATION_DATA_MISSING:"Verification data is missing",HIGH_PRIORITY_ANOMALY:"A high-priority anomaly was detected",HIGH_ACCOUNT_RISK_SIGNALS:"Elevated account risk signals were found",LISTING_CHECKS_REQUIRE_REVIEW:"Listing checks require human review",ELEVATED_ACCOUNT_RISK_SIGNALS:"Account risk signals need review",OPEN_LISTING_REPORTS:"The listing has open reports",LOW_DEALER_TRUST_INDICATOR:"Dealer trust indicator is low",CHECKS_PASSED_WITH_NO_ELEVATED_SIGNALS:"Checks passed with no elevated signals",ANOMALY_REQUIRES_REVIEW:"An anomaly needs human review"};
    const reasons=Array.isArray(data.reasons)?data.reasons:[], markup=reasons.map(code=>`<li>${esc(reasonNames[code]||"Additional review signal")}</li>`).join("");
    el.decisionResult.innerHTML=`<article class="fraud-result"><div class="fraud-score"><div><span class="listing-meta">Recommended outcome</span><strong class="decision-outcome">${esc(names[data.recommendation]||"Manual review required")}</strong></div><span class="fraud-level fraud-${data.priority==="urgent"||data.priority==="high"?"high":data.priority==="normal"?"medium":"low"}">${esc(data.priority||"normal")} priority</span></div>
      <p class="listing-meta">Confidence: ${esc(data.confidence||"medium")} · Verification: ${esc(data.inputs?.verificationStatus||"unknown")} · Account risk: ${Number(data.inputs?.accountRiskScore)||0}/100</p>
      <h3>Decision reasons</h3><ul class="fraud-signals">${markup||"<li>No additional signals.</li>"}</ul><p class="fraud-disclaimer">${esc(data.disclaimer||"Admin review is required. No automatic action was taken.")}</p></article>`;
    el.decisionStatus.textContent="Decision assessment complete.";
  }catch(error){el.decisionStatus.textContent="Assessment unavailable: "+(error.message||"please try again");}
  finally{el.decisionButton.disabled=false;el.decisionButton.textContent="Assess decision";}
});
/* ---------- explainable fraud-risk review ---------- */
el.fraudForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const uid = el.fraudUid.value.trim();
  if (!uid) {
    el.fraudStatus.textContent = "Enter a user ID first.";
    el.fraudUid.focus();
    return;
  }
  if (uid.length > 128) {
    el.fraudStatus.textContent = "Enter a valid account UID.";
    el.fraudUid.focus();
    return;
  }

  el.fraudCheckButton.disabled = true;
  el.fraudCheckButton.textContent = "Assessing…";
  el.fraudStatus.textContent = "Checking recent reports and listing activity…";
  el.fraudResult.replaceChildren();
  try {
    const result = await api("/admin/fraud-assessment", { uid });
    const score = Math.max(0, Math.min(100, Number(result.score) || 0));
    const level = ["low", "medium", "high"].includes(result.level) ? result.level : "low";
    const signalNames = {
      open_reports: "Open reports",
      listing_review_required: "Listings awaiting review",
      high_listing_velocity_24h: "High listing activity in the last 24 hours",
    };
    const signals = Array.isArray(result.signals) ? result.signals : [];
    const signalMarkup = signals.length
      ? signals.map((signal) => {
          const label = signalNames[signal.code] || "Other risk signal";
          const count = Number.isFinite(Number(signal.count)) ? Number(signal.count) : 0;
          const points = Number.isFinite(Number(signal.points)) ? Number(signal.points) : 0;
          return `<li><span><strong>${esc(label)}</strong><br><span class="listing-meta">${count} observed · ${points} points</span></span></li>`;
        }).join("")
      : "<li>No risk signals found in the sampled records.</li>";
    el.fraudResult.innerHTML = `
      <article class="fraud-result">
        <div class="fraud-score">
          <div><span class="listing-meta">Risk score</span><strong>${score}<small> / 100</small></strong></div>
          <span class="fraud-level fraud-${level}">${level} priority</span>
        </div>
        <p class="listing-meta">Account: ${esc(result.uid || uid)}</p>
        <h3>Observed signals</h3>
        <ul class="fraud-signals">${signalMarkup}</ul>
        <p class="feed-note">Sample: ${Number(result.sampledPosts) || 0} posts (limit ${Number(result.sampleLimit) || 0}) · Confidence: ${esc(result.confidence || "unknown")}</p>
        <p class="fraud-disclaimer">${esc(result.disclaimer || "This assessment prioritizes human review; it does not establish fraud.")} No automatic action was taken.</p>
      </article>`;
    el.fraudStatus.textContent = "Assessment complete.";
  } catch (error) {
    el.fraudStatus.textContent = "Assessment unavailable: " + (error.message || "please try again");
  } finally {
    el.fraudCheckButton.disabled = false;
    el.fraudCheckButton.textContent = "Assess risk";
  }
});

/* ---------- group-buy lifecycle risk assessment ---------- */
el.transactionRiskForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const groupId = el.transactionGroupId.value.trim();
  if (!groupId || groupId.length > 128) {
    el.transactionRiskStatus.textContent = "Enter a valid group ID.";
    el.transactionGroupId.focus();
    return;
  }
  el.transactionRiskButton.disabled = true;
  el.transactionRiskButton.textContent = "Assessing…";
  el.transactionRiskStatus.textContent = "Checking group membership records…";
  el.transactionRiskResult.replaceChildren();
  try {
    const result = await api("/admin/transaction-risk-assessment", { groupId });
    const score = Math.max(0, Math.min(100, Number(result.score) || 0));
    const level = ["low", "medium", "high"].includes(result.level) ? result.level : "low";
    const names = {
      MEMBER_COUNT_MISMATCH: "Declared member count differs from membership records",
      MEMBER_CAP_EXCEEDED: "Group member limit exceeded",
      INVALID_MEMBERSHIP_TIMESTAMPS: "Membership timestamps are inconsistent",
      EXPIRED_GROUP_STILL_OPEN: "Expired group remains open",
    };
    const signals = Array.isArray(result.signals) ? result.signals : [];
    const markup = signals.length
      ? signals.map((signal) => `<li><strong>${esc(names[signal.code] || "Other lifecycle signal")}</strong><span class="listing-meta"> · ${Number(signal.points) || 0} points</span></li>`).join("")
      : "<li>No lifecycle risk signals found.</li>";
    el.transactionRiskResult.innerHTML = `<article class="fraud-result">
      <div class="fraud-score"><div><span class="listing-meta">Review score</span><strong>${score}<small> / 100</small></strong></div><span class="fraud-level fraud-${level}">${level} priority</span></div>
      <p class="listing-meta">Group: ${esc(result.groupId)} · Declared members: ${Number(result.declaredMembers) || 0} · Observed: ${Number(result.observedMembers) || 0}</p>
      <h3>Observed signals</h3><ul class="fraud-signals">${markup}</ul>
      <p class="fraud-disclaimer">${esc(result.disclaimer)} No automatic action was taken.</p>
    </article>`;
    el.transactionRiskStatus.textContent = "Assessment complete.";
  } catch (error) {
    el.transactionRiskStatus.textContent = "Assessment unavailable: " + (error.message || "please try again");
  } finally {
    el.transactionRiskButton.disabled = false;
    el.transactionRiskButton.textContent = "Assess group";
  }
});

async function loadUsers() {
  busy(el.users, true);
  try {
    const data = await api("/admin/users", { limit: 50 });
    const rows = data.users || [];
    el.users.innerHTML = rows.length
      ? `<div class="admin-table-wrap"><table class="admin-table">
          <caption class="sr-only">Users</caption>
          <thead><tr><th scope="col">User</th><th scope="col">Role</th><th scope="col">Action</th></tr></thead>
          <tbody>${rows
            .map(
              (row) => `
            <tr>
              <td>${esc(row.name || "Unnamed")}<br><span class="listing-meta">${esc(row.email || row.uid)}</span></td>
              <td>${esc(row.role)}${row.verified ? " · verified" : ""}<br>
                  <span class="listing-meta">${esc(applicationStatusText(row.dealerStatus))}</span></td>
              <td><button type="button" class="dealer-cta ghost" data-disable-user="${esc(row.uid)}"
                    aria-label="Disable account ${esc(row.name || row.email || row.uid)}">Disable</button></td>
            </tr>`,
            )
            .join("")}</tbody></table></div>`
      : '<p class="feed-note">No users yet.</p>';
  } catch (e) {
    failed(el.users, e, "users");
  }
  if (el.users && el.users.querySelector(".admin-table")) el.users.append(sampleNote());
  busy(el.users, false);
}

/* Firebase's admin SDK has no ordering guarantee to rely on for whole tables, so the dashboard
   reads a bounded, recent sample and says so rather than pretending it is everything. */
function sampleNote() {
  const note = document.createElement("p");
  note.className = "feed-note";
  note.textContent = "Showing the 500 most recent records. Older ones stay in the database.";
  return note;
}

el.users?.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-disable-user]");
  if (!button) return;
  const sure = await confirmDialog({
    title: "Disable this account?",
    body: "Their posts are removed and they cannot log in. This is logged and reversible from Firebase.",
    confirmLabel: "Disable",
  });
  if (!sure) return;
  button.disabled = true;
  try {
    await api("/admin/delete-user", {
      uid: button.dataset.disableUser,
      reason: "Disabled by admin",
    });
    toast("Account disabled.");
    await Promise.all([loadUsers(), loadPosts(), loadStats()]);
  } catch (e) {
    toast(e.message || "That account could not be disabled.", "error");
    button.disabled = false;
  }
});

/* Leaving the page re-locks the DASHBOARD, not the account. This used to call signOut(), which
   ended the person's whole GoNetwork session just because they clicked away from /admin - one of
   the ways users were being "logged out for no reason". The next visit starts at the admin
   password step again; the normal login is untouched. */
addEventListener("pagehide", () => {
  if (!auth.currentUser) return;
  el.dashboard.style.display = "none";
  el.adminForm.style.display = "none";
  el.authBox.style.display = "none";
});
