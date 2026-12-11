/* Product pictures, uploaded THROUGH our backend. The browser never sees the ImgBB key and
   never talks to the image host: it posts the bytes to /api/images/upload, and the server
   checks the login, the real file type, the size and the rate limit before forwarding them.
   Used by post.html and the dealer page. Pages that do not import this file do not change. */
import { api, report } from "./core.js";
import { cleanImageLinks, imageFileProblem, imageCountLabel, MAX_IMAGE_BYTES } from "./utils.js";

let rules = null;

/* Type, size and count limits come from the backend so the page cannot drift from it. */
async function uploadRules() {
  if (rules) return rules;
  rules = await api("/images/rules", {});
  return rules;
}

/* Upload one file. Resolves to the https link the server got back from ImgBB. */
export async function uploadImage(file) {
  const problem = imageFileProblem(file);
  if (problem) throw new Error(problem);

  const limits = await uploadRules();
  if (limits.configured === false) throw new Error("Image uploads are not available right now.");
  if (file.size > Math.min(limits.max_bytes || MAX_IMAGE_BYTES, MAX_IMAGE_BYTES))
    throw new Error("That picture is too large. The limit is 5 MB.");

  /* One request, raw bytes, same origin as every other API call. */
  const data = await api("/images/upload", null, { rawBody: file });
  if (!data || !data.url)
    throw new Error("The picture was uploaded but no link came back. Please try again.");
  return data.url;
}

/* A small picker: drop zone, thumbnails, per-file progress and a remove button each.
   Everything is markup-driven so the page stays accessible without JavaScript tricks. */
export function createImagePicker({ inputId, listId, statusId, max = 6, onChange }) {
  const input = document.getElementById(inputId);
  const list = document.getElementById(listId);
  const status = document.getElementById(statusId);
  let urls = [];
  let busy = 0;

  function say(text, isError) {
    if (!status) return;
    status.textContent = text || "";
    status.classList.toggle("error", !!isError);
  }

  function render() {
    if (!list) return;
    list.innerHTML = urls
      .map(
        (url, index) => `
      <li class="thumb">
        <img src="${url}" alt="Product picture ${index + 1}" loading="lazy" decoding="async">
        <button type="button" class="thumb-x" data-remove="${index}"
          aria-label="Remove product picture ${index + 1}">×</button>
      </li>`,
      )
      .join("");
    if (onChange) onChange(urls.slice());
  }

  if (list) {
    list.addEventListener("click", (event) => {
      const button = event.target.closest("[data-remove]");
      if (!button) return;
      urls.splice(Number(button.dataset.remove), 1);
      render();
      say(imageCountLabel(urls.length) + " added.");
      if (input) input.focus({ preventScroll: true });
    });
  }

  if (input) {
    input.addEventListener("change", async () => {
      const files = [...(input.files || [])];
      if (!files.length) return;
      const room = Math.max(0, max - urls.length);
      if (room === 0) {
        say(`You can add up to ${max} pictures.`, true);
        input.value = "";
        return;
      }
      const chosen = files.slice(0, room);
      if (files.length > room)
        say(`Only ${max} pictures per post. The first ${room} were used.`, true);

      busy += 1;
      if (input) input.disabled = true;
      say(`Uploading ${chosen.length === 1 ? "picture" : chosen.length + " pictures"}…`);
      for (const [index, file] of chosen.entries()) {
        try {
          const url = await uploadImage(file);
          if (!urls.includes(url)) urls.push(url);
          render();
          say(`Uploaded ${index + 1} of ${chosen.length}…`);
        } catch (e) {
          report("upload: picture was not uploaded", e);
          say(e.message || "That picture could not be uploaded.", true);
        }
      }
      busy -= 1;
      if (input) {
        input.disabled = false;
        input.value = ""; // so picking the same file again still fires a change
      }
      say(imageCountLabel(urls.length) + " added.");
    });
  }

  return {
    /* the links to send with the post */
    urls: () => cleanImageLinks(urls, max),
    /* true while an upload is in flight, so a form submit can wait instead of losing a picture */
    isBusy: () => busy > 0,
    set(next) {
      urls = cleanImageLinks(next, max);
      render();
    },
    clear() {
      urls = [];
      render();
      say("");
    },
  };
}
