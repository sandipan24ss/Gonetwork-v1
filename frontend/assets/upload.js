/* Product pictures, uploaded THROUGH our backend. The browser never sees the ImgBB key and
   never talks to the image host: it posts the bytes to /api/images/upload, and the server
   checks the login, the real file type, the size and the rate limit before forwarding them.
   Used by post.html and the dealer page. Pages that do not import this file do not change.

   Speed: a phone photo is 3-5 MB, almost all of it detail nobody sees in a 200px tile. Each
   picture is shrunk in the browser (max 1600px, JPEG) before it is sent, which is usually a
   10x smaller upload, and up to three pictures travel at the same time. The backend is
   unchanged: it still receives one ordinary image per request and still checks everything. */
import { api, report } from "./core.js";
import { esc, cleanImageLinks, imageFileProblem, imageCountLabel, MAX_IMAGE_BYTES } from "./utils.js";

const MAX_SIDE = 1600; // longest edge after shrinking; plenty for a feed tile and a full view
const JPEG_QUALITY = 0.82;
const SHRINK_ABOVE_BYTES = 300 * 1024; // already small: not worth re-encoding
const PARALLEL_UPLOADS = 3;
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;

let rulesPromise = null;

/* Type, size and count limits come from the backend so the page cannot drift from it. The answer
   is shared by every upload on the page, and a failed answer is never kept. */
function uploadRules() {
  if (!rulesPromise) {
    rulesPromise = api("/images/rules", {}).catch((e) => {
      rulesPromise = null;
      throw e;
    });
  }
  return rulesPromise;
}

/* Wake the server and fetch the rules while the person is still choosing a file. */
export function warmUpUploads() {
  uploadRules().catch(() => {});
}

async function decode(file) {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      /* fall through to the <img> route */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/* Shrink a photo before it leaves the phone. Anything that cannot be shrunk, or would not get
   smaller, is sent exactly as it was chosen. GIFs are never touched (they may be animated). */
export async function shrinkImage(file) {
  if (file.type === "image/gif" || file.size <= SHRINK_ABOVE_BYTES) return file;
  try {
    const bitmap = await decode(file);
    const width = bitmap.width;
    const height = bitmap.height;
    const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.fillStyle = "#fff"; // JPEG has no transparency: a transparent PNG must not turn black
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    if (typeof bitmap.close === "function") bitmap.close();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY));
    return blob && blob.size > 0 && blob.size < file.size ? blob : file;
  } catch {
    return file;
  }
}

/* Upload one file. Resolves to the https link the server got back from ImgBB.
   onProgress(0-100) reports how much of the picture has reached the server. */
export async function uploadImage(file, onProgress) {
  const problem = imageFileProblem(file);
  if (problem) throw new Error(problem);

  /* the rules and the shrinking run side by side, so neither waits for the other */
  const [limits, body] = await Promise.all([uploadRules(), shrinkImage(file)]);
  if (limits.configured === false) throw new Error("Image uploads are not available right now.");
  if (body.size > Math.min(limits.max_bytes || MAX_UPLOAD_BYTES, MAX_UPLOAD_BYTES))
    throw new Error("That picture is too large. The limit is 4 MB.");

  /* One request, raw bytes, same origin as every other API call. */
  const data = await api("/images/upload", null, { rawBody: body, onProgress });
  if (!data || !data.url)
    throw new Error("The picture was uploaded but no link came back. Please try again.");
  return data.url;
}

/* A small picker: choose pictures, see them at once, watch each one's percentage, remove any.
   Everything is markup-driven so the page stays accessible without JavaScript tricks. */
export function createImagePicker({ inputId, listId, statusId, max = 6, onChange }) {
  const input = document.getElementById(inputId);
  const list = document.getElementById(listId);
  const status = document.getElementById(statusId);
  /* every slot, in the order the person chose them: { slot, url, preview, pct, failed } */
  let items = [];
  let nextKey = 1;
  let busy = 0;
  let idleWaiters = [];

  function say(text, isError) {
    if (!status) return;
    status.textContent = text || "";
    status.classList.toggle("error", !!isError);
  }

  const doneUrls = () => items.filter((item) => item.url).map((item) => item.url);

  function dropPreview(item) {
    if (item.preview) URL.revokeObjectURL(item.preview);
    item.preview = "";
  }

  function tile(item, index) {
    if (item.url) {
      return `
      <li class="thumb" data-slot="${item.slot}">
        <img src="${esc(item.url)}" alt="Product picture ${index + 1}" loading="lazy" decoding="async">
        <button type="button" class="thumb-x" data-remove="${item.slot}"
          aria-label="Remove product picture ${index + 1}">×</button>
      </li>`;
    }
    return `
      <li class="thumb pending" data-slot="${item.slot}">
        <img src="${esc(item.preview)}" alt="Picture ${index + 1}, uploading">
        <span class="thumb-progress" role="progressbar" aria-label="Uploading picture ${index + 1}"
          aria-valuemin="0" aria-valuemax="100" aria-valuenow="${item.pct}">
          <span class="thumb-pct">${pctText(item.pct)}</span>
          <span class="thumb-bar"><span style="width:${item.pct}%"></span></span>
        </span>
      </li>`;
  }

  const pctText = (pct) => (pct >= 100 ? "Saving…" : pct > 0 ? pct + "%" : "Preparing…");

  function render() {
    if (!list) return;
    list.innerHTML = items.map(tile).join("");
    if (onChange) onChange(doneUrls());
  }

  /* progress ticks change one number: update it in place so the thumbnails never reload */
  function paint(item) {
    if (!list) return;
    const node = list.querySelector(`[data-slot="${item.slot}"] .thumb-progress`);
    if (!node) return;
    node.setAttribute("aria-valuenow", String(item.pct));
    const label = node.querySelector(".thumb-pct");
    if (label) label.textContent = pctText(item.pct);
    const bar = node.querySelector(".thumb-bar > span");
    if (bar) bar.style.width = item.pct + "%";
  }

  function overall(batch) {
    const total = batch.reduce((sum, item) => sum + (item.url ? 100 : item.pct), 0);
    return Math.round(total / batch.length);
  }

  if (list) {
    list.addEventListener("click", (event) => {
      const button = event.target.closest("[data-remove]");
      if (!button) return;
      const at = items.findIndex((item) => String(item.slot) === button.dataset.remove);
      if (at < 0) return;
      dropPreview(items[at]);
      items.splice(at, 1);
      render();
      say(imageCountLabel(doneUrls().length) + " added.");
      if (input) input.focus({ preventScroll: true });
    });
  }

  async function uploadBatch(batch) {
    let cursor = 0;
    let failures = 0;
    const lastError = { message: "" };
    const refreshStatus = () =>
      say(
        `Uploading ${batch.length === 1 ? "picture" : batch.length + " pictures"}… ${overall(batch)}%`,
      );

    async function worker() {
      while (cursor < batch.length) {
        const item = batch[cursor++];
        try {
          const url = await uploadImage(item.file, (pct) => {
            item.pct = pct;
            paint(item);
            refreshStatus();
          });
          if (items.some((other) => other.url === url)) {
            items = items.filter((other) => other !== item); // the same picture twice
          } else {
            item.url = url;
          }
          dropPreview(item);
        } catch (e) {
          failures += 1;
          lastError.message = (e && e.message) || "That picture could not be uploaded.";
          report("upload: picture was not uploaded", e);
          dropPreview(item);
          items = items.filter((other) => other !== item);
        }
        item.file = null;
        render();
        refreshStatus();
      }
    }

    refreshStatus();
    await Promise.all(Array.from({ length: Math.min(PARALLEL_UPLOADS, batch.length) }, worker));
    return { failures, message: lastError.message };
  }

  if (input) {
    /* choosing the picker is the first sign of intent: wake the server now, not after the pick */
    input.addEventListener("click", warmUpUploads);
    input.addEventListener("change", async () => {
      const files = [...(input.files || [])];
      if (!files.length) return;
      const room = Math.max(0, max - items.length);
      if (room === 0) {
        say(`You can add up to ${max} pictures.`, true);
        input.value = "";
        return;
      }
      const chosen = files.slice(0, room);
      const overflow = files.length > room;

      /* a clearly bad file (wrong type, too big) is refused before it takes a slot */
      const batch = [];
      let refused = "";
      for (const file of chosen) {
        const problem = imageFileProblem(file);
        if (problem) {
          refused = problem;
          continue;
        }
        const item = {
          slot: nextKey++,
          url: "",
          file,
          preview: URL.createObjectURL(file),
          pct: 0,
        };
        batch.push(item);
        items.push(item);
      }
      input.value = ""; // so picking the same file again still fires a change
      if (!batch.length) {
        say(refused, true);
        return;
      }

      busy += 1;
      input.disabled = true;
      render(); // the pictures appear immediately, before a single byte is sent
      const result = await uploadBatch(batch);
      busy -= 1;
      input.disabled = false;
      render();

      const added = imageCountLabel(doneUrls().length) + " added.";
      if (result.failures) say(`${result.message} ${added}`, true);
      else if (refused) say(`${refused} ${added}`, true);
      else if (overflow) say(`Only ${max} pictures per post. The first ${room} were used. ${added}`, true);
      else say(added);

      if (busy === 0) {
        const waiters = idleWaiters;
        idleWaiters = [];
        waiters.forEach((resolve) => resolve());
      }
    });
  }

  return {
    /* the links to send with the post */
    urls: () => cleanImageLinks(doneUrls(), max),
    /* true while an upload is in flight, so a form submit can wait instead of losing a picture */
    isBusy: () => busy > 0,
    /* 0-100 across every picture on the form: finished ones count as 100, in-flight ones as their own % */
    progress() {
      if (!items.length) return 100;
      const total = items.reduce((sum, item) => sum + (item.url ? 100 : item.pct), 0);
      return Math.round(total / items.length);
    },
    /* resolves once every picture in flight has finished (immediately when none is) */
    whenIdle: () => (busy > 0 ? new Promise((resolve) => idleWaiters.push(resolve)) : Promise.resolve()),
    set(next) {
      items.forEach(dropPreview);
      items = cleanImageLinks(next, max).map((url) => ({ slot: nextKey++, url, preview: "", pct: 100 }));
      render();
    },
    clear() {
      items.forEach(dropPreview);
      items = [];
      render();
      say("");
    },
  };
}
