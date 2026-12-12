import {
  ref,
  get,
  onValue,
  query,
  orderByChild,
  limitToLast,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import {
  db,
  api,
  authenticate,
  authError,
  report,
  watchAuth,
  connectionState,
  reconnectNow,
  onTabResumed,
  onConnectionRestored,
} from "./core.js";
import {
  esc,
  initials,
  skeletonRows,
  skeletonBubbles,
  mergeOutbox,
  createToast,
  outboxForChat,
  addOutbox,
  setOutboxState,
  dropOutbox,
  recipientOf,
} from "./utils.js";

/* ---------- DATA MODEL ----------
   userChats/{myUid}/{chatId} = { withUid, withName, lastMessage, lastTime, unread, product }   <- my inbox (the index)
   chats/{chatId}/messages/{id} = { from, text, created, re? }                                  <- the conversation
   chatId = the two user ids, sorted, joined with "_"  -> same two people always share one chat   */
const chatIdFor = (a, b) => [a, b].sort().join("_");

const $ = (id) => document.getElementById(id);
const app = $("app"),
  listEl = $("chatList"),
  thread = $("thread"),
  input = $("msgInput"),
  sendBtn = $("sendBtn");

let user = null;
let chats = {}; // my inbox, live
let current = null; // { id, uid, name, product }
let stopMessages = null;
const INBOX_TIMEOUT_MS = 12000;
let inboxTimer = null;
let inboxAnswered = false;
let stopInbox = null;
let threadTimer = null;
let urlHandled = false;
let loadedMessages = [];
let messagesReady = false;
let sending = false;
let markingRead = false;
/* the conversation whose unread badge has already been cleared in this visit, so a
   live snapshot that still carries the old `unread` flag cannot trigger a second call */
let readClearedFor = null;
/* Messages written but not yet confirmed by the backend: { id, text, created, postId, state }.
   They live outside loadedMessages so a live snapshot can never drop them. */
let outbox = [];

/* ---------- helpers ---------- */
const toast = createToast("toast");
function shortTime(ts) {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return Math.floor(s / 60) + "m";
  if (s < 86400) return Math.floor(s / 3600) + "h";
  if (s < 7 * 86400) return Math.floor(s / 86400) + "d";
  return new Date(ts).toLocaleDateString([], { day: "numeric", month: "short" });
}
function stampText(ts) {
  const d = new Date(ts),
    now = new Date();
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (d.toDateString() === now.toDateString()) return time;
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return "Yesterday " + time;
  return d.toLocaleDateString([], { day: "numeric", month: "short" }) + ", " + time;
}

/* ---------- INBOX ---------- */
function inboxRows() {
  return Object.entries(chats)
    .map(([id, c]) => ({ id, ...c }))
    .sort((a, b) => (b.lastTime || 0) - (a.lastTime || 0));
}

function chatRow(r) {
  return `
    <button class="chat-item ${r.unread ? "unread" : ""} ${current && current.id === r.id ? "active" : ""}" data-id="${esc(r.id)}" ${current && current.id === r.id ? 'aria-current="true"' : ""}>
      <div class="avatar lg">${esc(initials(r.withName))}</div>
      <div class="chat-info">
        <div class="chat-name">${esc(r.withName || "GoNetwork user")}</div>
        <div class="chat-last">${esc(r.lastMessage || r.product || "")}</div>
      </div>
      <div class="chat-side">
        <span class="chat-time">${r.lastTime ? esc(shortTime(r.lastTime)) : ""}</span>
        ${r.unread ? '<span class="dot"><span class="sr-only">Unread</span></span>' : ""}
      </div>
    </button>`;
}

/* Empty states are a different shape entirely, so they keep the simple full render. */
function renderInboxEmpty(q) {
  listEl.innerHTML = q
    ? `<div class="empty"><p>No chats match "${esc(q)}".</p></div>`
    : `<div class="empty"><div class="ring">✉</div><h3>No messages yet</h3>
       <p>Tap <b>Message</b> on any post to start a conversation.</p>
       <a class="link" href="home.html">Browse posts</a></div>`;
  listEl.dataset.sig = "";
}

function renderInbox() {
  const q = $("searchChats").value.trim().toLowerCase();
  let rows = inboxRows();
  if (q)
    rows = rows.filter((r) =>
      String(r.withName || "")
        .toLowerCase()
        .includes(q),
    );

  if (!rows.length) return renderInboxEmpty(q);

  /* A new "2m" label or a read badge must not rebuild the whole list: that reset the
     scroll position and re-decoded every avatar. Compare first, repaint only on change. */
  const sig =
    (current ? current.id : "-") +
    "|" +
    rows
      .map((r) => [r.id, r.lastTime, r.unread, r.withName, r.lastMessage].join("\u0001"))
      .join("\u0002");
  if (sig === listEl.dataset.sig) return;
  listEl.dataset.sig = sig;
  listEl.innerHTML = rows.map(chatRow).join("");
}

/* ---------- keeps "5m" labels fresh without touching the list ---------- */
setInterval(() => {
  if (document.hidden || !listEl.dataset.sig) return;
  const times = new Map(inboxRows().map((r) => [r.id, r.lastTime]));
  for (const item of listEl.querySelectorAll(".chat-item")) {
    const ts = times.get(item.dataset.id);
    const label = item.querySelector(".chat-time");
    if (ts && label && label.textContent !== shortTime(ts)) label.textContent = shortTime(ts);
  }
}, 60000);
listEl.addEventListener("click", (e) => {
  const item = e.target.closest(".chat-item");
  if (!item) return;
  const id = item.dataset.id,
    c = chats[id];
  if (c) openChat({ id, uid: c.withUid, name: c.withName || "GoNetwork user", product: "" }, true);
});
/* Typing filters the (already loaded) list; a short debounce keeps a fast typist from running
   the filter on every keypress, and the signature check above skips identical results. */
let searchTimer = null;
$("searchChats").addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(renderInbox, 120);
});

/* ---------- CONVERSATION ---------- */
function showList() {
  app.classList.remove("show-chat");
  document.body.classList.remove("in-chat");
}

function openChat(chat, pushHistory) {
  if (stopMessages) {
    stopMessages();
    stopMessages = null;
  }
  current = chat;
  loadedMessages = [];
  renderThread.lastId = null; // a new conversation must not reuse the last announced id
  messagesReady = false;
  app.classList.add("show-chat");
  document.body.classList.add("in-chat");
  if (pushHistory) history.pushState({ chat: chat.id }, "", "messages.html");

  $("chatView").style.display = "flex";
  $("headAvatar").textContent = initials(chat.name);
  $("headName").textContent = chat.name;
  $("headSub").textContent = chat.product ? "About: " + chat.product : "";
  renderDealerBadge(chat.verified); // the caller passes the flag it already has, if any
  input.value = "";
  sendBtn.disabled = true;
  delete thread.dataset.ready;
  renderThread.lastId = null;
  renderThread.sig = null; // force a rebuild for the new conversation
  renderThread();
  renderInbox();

  subscribeThread(chat.id);
  if (window.matchMedia("(min-width:800px)").matches) input.focus();
  else $("headName").focus();
}

/* The open conversation's live listener. Kept in a function of its own because a resume has to
   re-make it (a socket that died silently may never replay it) WITHOUT reopening the chat: reopening
   would clear the draft in the input, throw away the messages already on screen and jump the scroll
   position. This only swaps the subscription; everything the person can see stays exactly as it is. */
function subscribeThread(chatId, keep = false) {
  if (stopMessages) {
    stopMessages();
    stopMessages = null;
  }
  clearTimeout(threadTimer);
  if (!keep) messagesReady = false; // a first open shows the skeleton; a resume keeps the thread
  /* A socket that dies silently never calls back: without a deadline this page showed bubble
     skeletons for ever and the resume path could not tell "loading" from "gave up". The deadline
     only ever moves the page OUT of "loading" - it never throws anything away. */
  threadTimer = setTimeout(() => {
    if (messagesReady) return;
    messagesReady = true;
    renderThread();
  }, INBOX_TIMEOUT_MS);
  stopMessages = onValue(
    query(ref(db, `chats/${chatId}/messages`), orderByChild("created"), limitToLast(200)),
    (snap) => {
      clearTimeout(threadTimer);
      const list = [];
      snap.forEach((child) => {
        const v = child.val();
        if (v && v.text) list.push({ ...v, id: child.key });
      });
      loadedMessages = list;
      messagesReady = true;
      renderThread();
      markRead();
    },
    (err) => {
      clearTimeout(threadTimer);
      console.error(err);
      messagesReady = true;
      renderThread();
      toast("Couldn't load this chat.", "error");
    },
  );
}

/* The badge comes from what the page already knows (the post someone arrived from carries the
   dealer flag), so opening a chat costs no extra read. */
function renderDealerBadge(verified) {
  const slot = document.getElementById("headDealer");
  if (!slot) return;
  slot.innerHTML =
    verified === true
      ? '<span class="verified-badge"><span aria-hidden="true">✓</span><span class="sr-only">Verified dealer</span></span>'
      : "";
}

function resetChatView() {
  if (stopMessages) {
    stopMessages();
    stopMessages = null;
  }
  current = null;
  $("chatView").style.display = "none";
  showList();
  renderInbox();
}

function closeChat() {
  if (history.state && history.state.chat) {
    history.back();
    return;
  }
  resetChatView();
  history.replaceState(null, "", "messages.html");
}
$("backBtn").addEventListener("click", closeChat);
addEventListener("popstate", () => {
  if (!current) return;
  resetChatView();
});

function renderThread() {
  if (!current) return;
  /* only the pending messages that belong to the conversation on screen */
  const items = mergeOutbox(loadedMessages, outboxForChat(outbox, current.id), user.uid);

  /* A snapshot that carries the same messages must not repaint the thread: rebuilding it threw
     away the scroll position, restarted CSS transitions and re-laid out every bubble. The
     signature covers everything the markup depends on (ids, text, send state, chat, load state). */
  const sig =
    current.id +
    "|" +
    Number(messagesReady) +
    "|" +
    items.map((m) => m.id + ":" + (m.state || "") + ":" + m.text.length).join(",");

  const announce = () => {
    const last = items[items.length - 1]; // announce new incoming messages only (not the whole thread)
    if (last && last.id !== renderThread.lastId && !last.pending) {
      if (renderThread.lastId && last.from !== user.uid)
        $("liveMsg").textContent = current.name + ": " + last.text;
      renderThread.lastId = last.id;
    }
  };

  if (sig === renderThread.sig) {
    announce();
    return;
  }
  renderThread.sig = sig;

  let html = `
    <div class="intro">
      <div class="avatar xl">${esc(initials(current.name))}</div>
      <strong>${esc(current.name)}</strong>
      <span>GoNetwork user</span>
    </div>`;

  if (!messagesReady) {
    html += skeletonBubbles();
  } else if (!items.length && current.product) {
    html += `<div class="about">You're messaging about: ${esc(current.product)}</div>`;
  }

  let prev = null,
    lastRe = "";
  items.forEach((m, i) => {
    const mine = m.from === user.uid;
    if (!prev || m.created - prev.created > 30 * 60 * 1000) {
      html += `<div class="stamp">${esc(stampText(m.created))}</div>`;
      prev = null;
    }
    if (m.re && m.re !== lastRe) {
      html += `<div class="about">About: ${esc(m.re)}</div>`;
      lastRe = m.re;
      prev = null;
    }
    const next = items[i + 1];
    const sameAsPrev = prev && prev.from === m.from;
    const sameAsNext =
      next &&
      next.from === m.from &&
      next.created - m.created <= 30 * 60 * 1000 &&
      (!next.re || next.re === lastRe);
    const stateClass = m.state === "failed" ? "failed" : m.state === "sending" ? "pending" : "";
    const retry =
      m.state === "failed"
        ? `<span class="msg-actions"><button class="msg-retry" data-action="retry" data-arg="${esc(
            m.id,
          )}" aria-label="Retry sending \u201C${esc(m.text)}\u201D">Retry</button>
        <button class="msg-discard" data-action="discard" data-arg="${esc(
          m.id,
        )}" aria-label="Discard unsent message \u201C${esc(m.text)}\u201D">Discard</button></span>`
        : "";
    const status =
      m.state === "failed"
        ? '<span class="msg-state" aria-hidden="true">Not sent</span>'
        : m.state === "sending"
          ? '<span class="msg-state" aria-hidden="true">Sending…</span>'
          : "";
    const statusSr =
      m.state === "failed"
        ? '<span class="sr-only">Not sent. Use the retry button.</span>'
        : m.state === "sending"
          ? '<span class="sr-only">Sending.</span>'
          : "";
    html += `<div class="msg ${mine ? "me" : "them"} ${sameAsPrev ? "join-prev" : ""} ${
      sameAsNext ? "join-next" : ""
    } ${stateClass}"><span class="sr-only">${mine ? "You" : esc(current.name)}: </span>${esc(
      m.text,
    )}${statusSr}</div>${status}${retry}`;
    prev = m;
  });

  const stick =
    thread.scrollHeight - thread.scrollTop - thread.clientHeight < 120 || !thread.dataset.ready;
  announce();
  thread.innerHTML = html;
  if (stick) thread.scrollTop = thread.scrollHeight;
  thread.dataset.ready = "1";
}

function markRead() {
  if (!current || !user) return;
  const entry = chats[current.id];
  if (!entry || !entry.unread) return;
  /* One request per conversation was too strict: a message arriving WHILE the chat is open puts
     the flag back, and the guard then blocked the request for the rest of the visit, so the badge
     stayed lit. The guard now keys on the message it cleared - a newer lastTime is a new reason to
     ask, the same one is not. */
  const stamp = entry.lastTime || 0;
  if (markingRead) return;
  if (readClearedFor && readClearedFor.id === current.id && readClearedFor.stamp >= stamp) return;
  readClearedFor = { id: current.id, stamp, uid: current.uid };
  markingRead = true;
  api("/messages/read", { to: current.uid })
    .catch(() => {
      /* the clear did not happen: drop the stamp so the next snapshot tries again */
      if (readClearedFor && readClearedFor.id === current.id) readClearedFor = null;
    })
    .finally(() => {
      markingRead = false;
    });
}

input.addEventListener("input", () => {
  sendBtn.disabled = !input.value.trim();
});

$("composer").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text || !current || !user || sending) return;
  sending = true;

  /* the entry remembers which conversation and recipient it belongs to, so
     switching chats can never move a pending message or send it to the wrong person */
  const entry = {
    id: "out" + Date.now() + Math.random().toString(36).slice(2, 7),
    chatId: current.id,
    toUid: current.uid,
    text,
    created: Date.now(),
    postId: current.product ? current.postId || null : null,
    re: current.product || "",
    state: "sending",
  };
  current.product = "";
  current.postId = null;

  input.value = "";
  sendBtn.disabled = true;
  outbox = addOutbox(outbox, entry);
  renderThread();

  await deliver(entry);
  sending = false;
  input.focus();
});

/* Sends one outbox entry to the recipient it was written for. Never throws.
   Re-renders only when the entry's own conversation is the one on screen. */
async function deliver(entry) {
  const to = recipientOf(entry);
  if (!to) {
    outbox = setOutboxState(outbox, entry.id, { state: "failed", error: "Missing recipient." });
    renderIfOpen(entry.chatId);
    return;
  }
  const chatId = entry.chatId;

  try {
    await api("/messages/send", {
      to, // the recipient captured at send time, never current.uid
      text: entry.text,
      post: entry.postId,
    });

    /* keep the bubble until the server copy shows up, so the text never blinks away */
    const started = Date.now();
    const settle = () => {
      if (chatId !== (current && current.id)) {
        /* the user moved on; drop it quietly, it is on the server now */
        outbox = dropOutbox(outbox, entry.id);
        return;
      }
      const onServer = loadedMessages.some(
        (m) => m.text === entry.text && Math.abs(m.created - entry.created) < 15000,
      );
      if (onServer || Date.now() - started > 4000) {
        outbox = dropOutbox(outbox, entry.id);
        renderIfOpen(chatId);
      } else {
        setTimeout(settle, 250);
      }
    };
    outbox = setOutboxState(outbox, entry.id, { state: "sent" });
    renderIfOpen(chatId);
    setTimeout(settle, 250);
  } catch (err) {
    report("messages: send failed", err);
    outbox = setOutboxState(outbox, entry.id, {
      state: "failed",
      error: err.message || "Not sent",
    });
    renderIfOpen(chatId);
    toast(err.message || "Message not sent. Tap retry.", "error");
  }
}

/* Re-render the thread only if this conversation is still the open one. */
function renderIfOpen(chatId) {
  if (current && current.id === chatId) renderThread();
}

/* Retry a failed message. It is re-sent to its original recipient even if the
   user has since opened a different conversation. */
async function retry(id) {
  const entry = outbox.find((m) => m.id === id);
  if (!entry || entry.state === "sending") return;
  outbox = setOutboxState(outbox, id, { state: "sending", error: "" });
  renderIfOpen(entry.chatId);
  await deliver(entry);
  const next = document.querySelector('[data-action="retry"]');
  if (next) next.focus({ preventScroll: true });
}

/* The composer keeps a failed draft out of the input box, so nothing is lost silently. */
function discardFailed(id, button) {
  const entry = outbox.find((m) => m.id === id);
  outbox = dropOutbox(outbox, id);
  renderIfOpen(entry ? entry.chatId : current && current.id);
  if (button) button.blur();
}

/* ---------- OPEN A CHAT FROM A POST (messages.html?to=<uid>&post=<postId>) ---------- */
async function handleUrl() {
  if (urlHandled) return;
  urlHandled = true;
  const params = new URLSearchParams(location.search);
  const to = params.get("to"),
    postId = params.get("post");
  if (!to) return;
  if (to === user.uid) {
    toast("That's your own post.");
    history.replaceState(null, "", "messages.html");
    return;
  }

  const id = chatIdFor(user.uid, to);
  let name = chats[id] && chats[id].withName,
    product = "",
    verified = false;
  if (postId) {
    try {
      const snap = await get(ref(db, "posts/" + postId));
      const post = snap.val();
      if (post && post.uid === to) {
        name = post.author || name;
        product = post.product || "";
        verified = post.verified === true;
      }
    } catch (e) {
      report("chat: could not read the post being discussed", e);
    }
  }
  history.replaceState(null, "", "messages.html");
  openChat(
    { id, uid: to, name: name || "GoNetwork user", product, verified, postId: postId || null },
    false,
  );
}

/* Loads (or reloads) the inbox. A function so a timeout can offer "Try again" without a page
   reload: the database listener is a live subscription, so re-asking is safe and cheap. */
/* `keep` = the inbox is already on screen (a resume). The rows stay until the fresh snapshot
   replaces them; only a first load shows the skeleton. Replacing a readable list with a shimmer on
   every return is why a resumed tab looked like it had "stopped loading". */
function loadInbox(keep = false) {
  if (!user) return;
  if (stopInbox) {
    stopInbox();
    stopInbox = null;
  }
  const keeping = keep === true && Object.keys(chats).length > 0;
  inboxAnswered = false;
  if (!keeping) listEl.innerHTML = skeletonRows();
  /* No deadline meant a silent database left this skeleton up for ever. */
  clearTimeout(inboxTimer);
  inboxTimer = setTimeout(() => {
    if (inboxAnswered) return;
    if (keeping) return; // something usable is on screen: do not replace it with an error
    const down = connectionState() === "down";
    listEl.innerHTML = down
      ? '<div class="empty"><h3>Couldn\'t load messages</h3><p>The connection to the database dropped. Reconnect to load your chats again — nothing is lost.</p><button type="button" class="btn btn-main" data-action="reconnectData">Reconnect</button></div>'
      : '<div class="empty"><h3>Couldn\'t load messages</h3><p>The database did not answer in time. Check your internet connection.</p><button type="button" class="btn btn-main" data-action="retryInbox">Try again</button></div>';
  }, INBOX_TIMEOUT_MS);
  stopInbox = onValue(
    ref(db, "userChats/" + user.uid),
    (snap) => {
      inboxAnswered = true;
      clearTimeout(inboxTimer);
      chats = snap.val() || {};
      renderInbox();
      if (current) markRead();
      handleUrl();
    },
    (err) => {
      inboxAnswered = true;
      clearTimeout(inboxTimer);
      console.error(err);
      listEl.innerHTML = `<div class="empty"><h3>Couldn't load messages</h3><p>Check your internet connection and the Firebase database rules, then refresh.</p></div>`;
    },
  );
}

/* ---------- LOGIN STATE ---------- */
watchAuth(async (current_) => {
  if (!current_ && GNSession.status.auth === "failed") {
    /* the login state could not be read: an error the user can act on, not a hidden app */
    $("authChecking").style.display = "none";
    $("guest").style.display = "none";
    app.style.display = "none";
    GNSession.showError(
      "We couldn't check your login",
      "The connection to the login service did not answer, so your messages can't be shown yet.",
    );
    return;
  }
  user = current_;
  $("authChecking").style.display = "none"; // login state is now known
  clearTimeout(inboxTimer);
  if (stopInbox) {
    stopInbox();
    stopInbox = null;
  }
  if (stopMessages) {
    stopMessages();
    stopMessages = null;
  }
  current = null;
  chats = {};

  if (!user) {
    app.style.visibility = "hidden";
    app.style.display = "none";
    $("guest").style.display = "block";
    document.body.classList.remove("in-chat");
    return;
  }
  $("guest").style.display = "none";
  app.style.display = "grid";
  app.style.visibility = "visible";

  loadInbox();
});

/* ---------- LOGIN / SIGN UP FORM ---------- */
const authForm = $("authForm"),
  authErr = $("authErr"),
  authGo = $("authGo");
let mode = "login";
function setMode(m) {
  mode = m;
  const su = m === "signup";
  authForm.classList.toggle("is-signup", su);
  $("authName").required = su;
  $("authTitle").textContent = su ? "Create an account" : "Log in to see your messages";
  authGo.textContent = su ? "Create account" : "Log in";
  authErr.textContent = "";
  $("authSwitch").innerHTML = su
    ? 'Already have an account? <button type="button" data-m="login">Log in</button>'
    : 'New here? <button type="button" data-m="signup">Create an account</button>';
}
$("authSwitch").addEventListener("click", (e) => {
  const m = e.target.dataset && e.target.dataset.m;
  if (m) setMode(m);
});
setMode("login");

authForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  authErr.textContent = "";
  const label = authGo.textContent;
  authGo.disabled = true;
  authGo.textContent = "Please wait…";
  try {
    const email = $("authEmail").value.trim(),
      password = $("authPass").value;
    const name = mode === "signup" ? $("authName").value.trim() : "";
    await authenticate(mode, { name, email, password });
  } catch (err) {
    authErr.textContent = authError(err);
    authGo.textContent = label;
  }
  authGo.disabled = false;
});

/* retry / discard buttons inside a bubble are delegated from the thread */
thread.addEventListener("click", (event) => {
  const el = event.target.closest("[data-action]");
  if (!el) return;
  const id = el.dataset.arg;
  if (el.dataset.action === "retry") retry(id);
  else if (el.dataset.action === "discard") discardFailed(id, el);
});

/* "Try again" in the inbox error state: a failed read is recoverable without a reload */
listEl.addEventListener("click", (event) => {
  const retry = event.target.closest('[data-action="retryInbox"]');
  if (retry) {
    loadInbox();
    return;
  }
  const reconnect = event.target.closest('[data-action="reconnectData"]');
  if (reconnect) {
    reconnect.disabled = true;
    reconnect.textContent = "Reconnecting…";
    if (!reconnectNow()) location.reload();
    setTimeout(loadInbox, 1500);
  }
});

/* the socket returning is not the same as the browser coming back online: re-ask when it does */
onConnectionRestored(() => {
  if (user && !Object.keys(chats).length) loadInbox();
});

/* The tab came back. Two things go stale while a phone sleeps: the inbox, and the OPEN
   conversation's listener (the SDK may never replay it on a socket that died silently). Both are
   re-subscribed, which is safe: each one cancels its previous subscription first. */
onTabResumed((plan) => {
  if (!user) return;
  if (!plan || !plan.refetch) return; // a short switch: nothing went stale, touch nothing
  loadInbox(true); // keep what is on screen until the fresh snapshot arrives
  if (!current) {
    renderInbox();
    return;
  }
  /* Re-subscribe the open conversation, in place. NOT openChat(): that clears the composer, drops
     the already-loaded messages and re-anchors the scroll - a resume must not throw away a
     half-typed reply. Only the listener is replaced; the draft, the messages and the scroll
     position are carried over, and the next snapshot is applied by the existing renderer. */
  const scroll = thread.scrollTop;
  const atBottom =
    thread.scrollHeight - thread.scrollTop - thread.clientHeight < 120 || !thread.dataset.ready;
  subscribeThread(current.id, true); // true = keep loadedMessages and the draft, swap only the listen
  renderThread();
  thread.scrollTop = atBottom ? thread.scrollHeight : scroll;
});

/* keep "5m / 2h" labels fresh */
setInterval(() => {
  if (user && !current) renderInbox();
}, 60000);
