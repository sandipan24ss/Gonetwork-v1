import { api } from "./core.js";

/* User-facing market intelligence. All values are advisory and derived from existing listings. */
const $ = (id) => document.getElementById(id);
const money = (value) => Number(value).toLocaleString("en-IN", { maximumFractionDigits: 0 });

function addPanel(anchor, id, label) {
  let panel = $(id);
  if (!panel) {
    panel = document.createElement("p");
    panel.id = id;
    panel.className = "hint";
    panel.setAttribute("role", "status");
    panel.setAttribute("aria-live", "polite");
    panel.style.cssText = "margin:8px 0;padding:10px 12px;border:1px solid #d7e7ec;border-radius:10px;background:#f4fafc;color:#31515c;line-height:1.5";
    anchor.insertAdjacentElement("afterend", panel);
  }
  panel.textContent = label || "";
  return panel;
}

function bindPriceIntelligence({ product, category, location, price, anchor, panelId }) {
  if (!product || !anchor) return;
  const panel = addPanel(anchor, panelId, "Enter a product name to see comparable advertised dealer prices.");
  let timer;
  let request = 0;
  const refresh = () => {
    clearTimeout(timer);
    const name = product.value.trim();
    if (name.length < 2) {
      panel.textContent = "Enter a product name to see comparable advertised dealer prices.";
      return;
    }
    timer = setTimeout(async () => {
      const ticket = ++request;
      panel.textContent = "Checking comparable advertised dealer prices…";
      try {
        const result = await api("/market/price-intelligence", {
          product: name,
          category: category?.value || "",
          location: location?.value.trim() || "",
        });
        if (ticket !== request) return;
        if (!result.sampleCount) {
          panel.textContent = "No comparable dealer prices found in the sampled listings yet.";
          return;
        }
        const range = result.low != null && result.high != null
          ? `Typical range ₹${money(result.low)}–₹${money(result.high)}`
          : "Price range unavailable";
        panel.textContent = `${range} · median ₹${money(result.median)} · ${result.sampleCount} advertised listing(s) · ${result.confidence} confidence. Advertised prices only, not confirmed sale prices.`;
      } catch (error) {
        if (ticket === request) panel.textContent = "Price comparison is temporarily unavailable.";
      }
    }, 450);
  };
  [product, category, location, price].filter(Boolean).forEach((field) => {
    field.addEventListener("input", refresh);
    field.addEventListener("change", refresh);
  });
  refresh();
}

const postForm = $("postForm");
if (postForm) {
  const product = $("product");
  bindPriceIntelligence({
    product, category: $("category"), location: $("location"), price: $("price"),
    anchor: $("productHint"), panelId: "postPriceInsight",
  });

  /* Capture before post.js's normal submit handler. The user can still publish after seeing
     possible matches; this is a nudge, never a hard block. */
  let duplicateApproved = false;
  postForm.addEventListener("submit", async (event) => {
    if (duplicateApproved) {
      duplicateApproved = false;
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    const category = $("category").value.trim();
    const name = product.value.trim();
    const location = $("location").value.trim();
    const price = Number($("price").value);
    const details = $("details").value.trim();
    if (!category || name.length < 2 || location.length < 2 || !details || !(price > 0)) {
      postForm.reportValidity();
      return;
    }
    const button = $("publishBtn");
    button.disabled = true;
    try {
      const result = await api("/post/check-duplicates", {
        category, product: name, location, price, details, type: "Buyer", images: [],
      });
      if (result.possibleDuplicate && result.matches?.length) {
        const preview = result.matches.slice(0, 3).map((row) =>
          `• ${row.product || "Similar product"} — ${row.location || "Location not listed"} (match ${Math.round(Number(row.score || 0) * 100)}%)`
        ).join("\n");
        const proceed = window.confirm(
          `We found ${result.matches.length} similar buyer post(s):\n\n${preview}\n\nYou can still publish, but consider joining an existing group or contacting the buyers. Publish anyway?`
        );
        if (!proceed) return;
      }
      duplicateApproved = true;
      postForm.requestSubmit(button);
    } catch (error) {
      /* A failed advisory check must not prevent the normal publish flow. */
      duplicateApproved = true;
      postForm.requestSubmit(button);
    } finally {
      button.disabled = false;
    }
  }, true);
}

const groupProduct = $("gProduct");
if (groupProduct) {
  bindPriceIntelligence({
    product: groupProduct, category: $("gCategory"), location: $("gLocation"), price: $("gPrice"),
    anchor: groupProduct, panelId: "groupPriceInsight",
  });

  const checkButton = $("gCheck");
  if (checkButton) {
    checkButton.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      const product = groupProduct.value.trim();
      if (product.length < 2) {
        $("gErr").textContent = "Type the product name first.";
        return;
      }
      checkButton.disabled = true;
      $("gErr").textContent = "";
      const hint = $("gHint");
      hint.textContent = "Finding and ranking relevant open groups…";
      hint.classList.add("show");
      try {
        const price = Number(String($("gPrice").value).replace(/[ ,₹]/g, ""));
        const result = await api("/group-buys/optimise", {
          product,
          location: $("gLocation").value.trim(),
          ...(price > 0 ? { price } : {}),
        });
        const rows = (result.opportunities || []).slice(0, 3);
        const lines = rows.map((row) => {
          const s = row.signals || {};
          return `${row.product} · ${row.location} · match ${Math.round(row.score)}% · ${row.membersNeeded} more needed (product ${Math.round((s.productSimilarity || 0) * 100)}%, location ${Math.round((s.locationFit || 0) * 100)}%, price ${Math.round((s.priceFit || 0) * 100)}%, readiness ${Math.round((s.readiness || 0) * 100)}%)`;
        });
        hint.textContent = rows.length
          ? `Top matching groups:\n${lines.join("\n")}\nSuggested minimum group size: ${result.suggestedMinimumMembers}. Rankings are suggestions; existing group terms are unchanged.`
          : `No suitable open group found. Suggested minimum group size: ${result.suggestedMinimumMembers}. You could start a new group.`;
        hint.style.whiteSpace = "pre-line";
      } catch (error) {
        $("gErr").textContent = error.message || "Couldn't rank group matches.";
      } finally {
        checkButton.disabled = false;
      }
    }, true);
  }
}
