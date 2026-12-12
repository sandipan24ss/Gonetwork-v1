# GoNetwork

GoNetwork is a group-buying network. Buyers post what they need, similar buyers are matched, and they join together to get a better price.

- **Website (frontend):** plain HTML pages. https://gonetwork-taupe.vercel.app
- **Server (backend):** Python (FastAPI) with the Firebase Admin SDK. https://backend-nine-gules-nv2oc8a7yp.vercel.app
- **Login and database:** Firebase Authentication and Firebase Realtime Database.

---

## 1. The pages

| Page            | What it does                                                                                 |
| --------------- | -------------------------------------------------------------------------------------------- |
| `index.html`    | Landing page that explains the idea.                                                         |
| `home.html`     | Live feed of posts, search, categories, profile, log in / sign up. Works without logging in. |
| `post.html`     | Create a post (needs login).                                                                 |
| `messages.html` | Chats between two people, like Instagram messages (needs login).                             |

Group Buys (`group-buys.html`) is built and linked from the navigation on every page. The Dealer page is planned and not built yet.

---

## 2. How the frontend works

The frontend follows one simple rule:

> **Pages may READ from Firebase. Pages may never WRITE to Firebase. Every change goes through our backend.**

**Reading (direct from Firebase, live):**

- the feed of posts
- your own profile
- your own inbox and chat messages

New posts and messages show up without refreshing the page.

**Logging in (Firebase Authentication):**

- Sign up and log in happen in the browser with Firebase.
- After login, Firebase gives the user a **login token**, a short-lived proof of who they are.

**Changing anything (through the backend):**
Every page uses the shared `api()` helper from `assets/core.js`. When you tap a button, it:

1. gets your login token,
2. sends your request to the backend with the token,
3. shows the backend's answer, or a clear message if something went wrong.

```
Browser page  ──(1) action + login token──▶  Backend (Python)
                                                │ checks everything
                                                ▼
Browser page  ◀──(3) answer ───────────────  Firebase (backend writes)
       ▲                                        │
       └──────(2) live updates (read only)──────┘
```

**The backend address and the Firebase settings** live in one file, `assets/core.js`, which every page imports:

```js
export const API_BASE = "https://backend-nine-gules-nv2oc8a7yp.vercel.app"; // no "/" at the end
```

**Actions that go through the backend:**

| Action                                   | Request                                          |
| ---------------------------------------- | ------------------------------------------------ |
| Create post                              | `/api/post/create`                               |
| Delete post, show interest, save profile | `/api/home/delete-post`, `/interest`, `/profile` |
| Send message, mark as read               | `/api/messages/send`, `/read`                    |

The pages also do small checks (for example, phone number length) so users get instant feedback. These checks are for convenience only. **The real checks are on the server**, because anyone can bypass a web page.

**Safe display:** all text from other users is escaped before it is shown (`escapeHTML`), so nobody can inject code into a page through a post or message.

---

## 3. How the backend keeps everything secure

The backend has three files:

| File       | Job                                                                                                  |
| ---------- | ---------------------------------------------------------------------------------------------------- |
| `main.py`  | The front door. Lists the routes, turns errors into clean answers, wraps every request in the Guard. |
| `logic.py` | What each action does: posts, profile, messages, group buys, matching.                               |
| `core.py`  | Shared tools: checking input, rate limits, Firebase connection, login check, the Guard.              |

### Every request goes through these steps

**Step 1: The Guard (before any code runs)**

- Rejects bodies bigger than 16 KB, including tricky ones that don't say their size.
- Accepts only JSON.
- Slows down any single IP address that sends too many requests.
- Adds security headers to every answer (no sniffing, no framing, no caching).

**Step 2: Who are you?**

- The login token is verified with Firebase on the server. A fake, expired or malformed token is refused with a clear message.
- Tokens of users who logged out or were disabled are rejected too.
- The user id always comes from the verified token and **never from the request**, so nobody can act as someone else.

**Step 3: Slow down spammers**

- Each user has limits per action (for example, a few posts per 10 minutes, a limited number of messages per minute).
- There is also a limit for messages to one single person.
- The counters are stored in the database, so they work on Vercel's serverless servers. (A counter in memory would reset all the time.)
- Bad requests count too, so someone can't hammer the server with junk.

**Step 4: Is the data valid?** Nothing from the browser is trusted:

- the right type, minimum and maximum lengths
- category must be on our list
- price must be a clean number in a sane range
- phone must be digits and symbols only, with a valid length
- ids must match a strict pattern (this stops path tricks like `../users`)
- invisible and text-direction-flipping characters are removed
- extra fields sent by an attacker are ignored; only known fields are read

**Step 5: Are you allowed?**

- Only the owner can delete, edit or close their own item.
- You can't message yourself or show interest in your own post.
- A message is tagged with a product only if that post really belongs to the person you are messaging.

**Step 6: Save safely**

- The server sets `uid`, `type` and `created` itself.
- Related writes (a message plus both inboxes) are saved **all together or not at all**.
- Seats in a group buy use transactions, so the last seat can only be taken once and the same person can't join twice.

### Error handling

- Every error comes back in one format: `{"detail": "One clear sentence"}`.
- Expected problems (bad input, not logged in, not allowed, not found, too many requests) get the right status code and a friendly message.
- If the database is down, the user sees "Service is busy. Please try again", and the details go to the server log.
- If something unexpected crashes, the user only sees a generic message with a **reference id**. The real error stays in the server log and is never shown to the user.
- If the Firebase key is missing or wrong, the server says it isn't set up correctly. It never shows the key or any setup details.
- Secrets are only in environment variables, never in the code or pages.

### Database rules (a second wall)

Even if someone skips our pages, Firebase itself refuses to let browsers write:

- every `.write` is `false`
- posts and group buys can be read by everyone
- a profile, an inbox and a chat can only be read by the person they belong to
- rate limits and reports are closed completely

Only the backend can write, because the Firebase Admin key bypasses the rules and lives only on the server.

---

## 4. Setup

**Backend (Vercel) environment variables:**

| Name                       | Value                                                                          |
| -------------------------- | ------------------------------------------------------------------------------ |
| `FIREBASE_SERVICE_ACCOUNT` | The whole contents of the Firebase service account key file.                   |
| `ALLOWED_ORIGINS`          | The frontend address, `https://gonetwork-taupe.vercel.app`. No `/` at the end. |

**Firebase console:**

1. Authentication → turn on Email/Password.
2. Authentication → Settings → Authorized domains → add the frontend address.
3. Realtime Database → Rules → paste `firebase-database.rules.json` → Publish (after the backend works).
4. Google Cloud console → Credentials → restrict the web API key to the frontend address.

**Check the backend:** open `https://backend-nine-gules-nv2oc8a7yp.vercel.app/api/health`. It should show `{"status":"ok"}`.

**Never** put the service account key in the frontend or on GitHub.

---

## 5. Known limits (honest list)

- The Dealer page is not built yet. Group Buys **is** built: `group-buys.html` uses the `/group-buys/*` backend routes.
- Who is interested in a post is stored inside the public post. The count is shown, but the ids are technically readable. Planned fix: keep them in a private place.
- The backend was tested with a fake database and direct request tests (101 checks). Test the live site yourself after each deploy: sign up, post, message, show interest.
- The per-IP throttle is per server instance. The per-user limits in the database are the main protection.

---

## 6. Shared files and accessibility

- `assets/<page>.js` and `assets/<page>.css`: the code and styles of each page (the HTML files only hold the markup).
- `assets/utils.js`: small tested helpers (`esc`, `initials`, `timeAgo`) and `bindActions` (replaces inline `onclick`).
- `npm test` runs the helper tests in `tests/`.
- `assets/core.js`: Firebase setup, `api()` helper, login error texts (one copy for all pages).
- `assets/a11y.js` + `assets/a11y.css`: labels, dialog focus handling, focus kept after list re-renders, focus ring, reduced motion.
- The pages are loaded as ES modules, so open them through a web server (Vercel, or `npx serve`), not by double-clicking the file.

## 7. Checks (run before every push)

```bash
npm install
npm run check   # lint + unit tests + smoke + typecheck
```

- `npm run lint` — ESLint, including `import/named` (a page importing a name the module does not
  export fails the build, because a missing named export kills the whole page).
- `npm test` — unit tests for the pure helpers in `assets/utils.js`.
- `npm run smoke` — no browser needed: checks that every named import resolves inside `assets/`,
  that every local `href`/`src` in the five HTML pages exists, and that nothing links to a page that
  does not exist.
- `npm run typecheck` — `tsc --noEmit` over `assets/utils.js` via `jsconfig.json`.
- `npm run format` — Prettier for `assets/`, `tests/` and `scripts/`.

## 8. What each check covers

| Command             | Catches                                                                                                                                                                                                                                                                                                                     |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run lint`      | style, unused code, and `import/named` (a page importing a name its module does not export)                                                                                                                                                                                                                                 |
| `npm test`          | pure helpers: escaping, category mapping, skeletons, search words + word boundaries, highlight, pagination, outbox merging, group-buy progress, and that `package.json` scripts point at real files + the CSP covers every origin                                                                                           |
| `npm run smoke`     | the ES-module import graph, every local `href`/`src`, and links to pages that do not exist                                                                                                                                                                                                                                  |
| `npm run typecheck` | `tsc --noEmit` over `assets/utils.js`                                                                                                                                                                                                                                                                                       |
| `npm run e2e`       | real Chromium: every page boots with no console errors, axe-core (WCAG 2.0/2.1 A+AA) on all five pages, feed pagination + "Load more" focus, whole-word search with highlighting, empty states, category chips, guest login gating, skip-link keyboard path, no horizontal overflow at 390 px, failed-message retry control |

`npm run e2e` needs a browser once: `npm i -D playwright axe-core && npx playwright install chromium`.
It is deliberately **not** part of `npm run check`, so the fast gate works on a machine without a browser.

## 9. Reliability behaviours worth knowing

- **Feed pagination.** 10 posts per page, one "Load more" button that reports what is left and keeps
  keyboard focus after re-rendering. Filters and search reset to the first page. `?perPage=N` overrides
  the page size for QA.
- **Search.** Whole-word matching (`car` matches "Cars & Car Accessories" but not "carton" or "scar"),
  every word must match, matches are highlighted with `<mark>`, and the live region announces
  "Showing X of Y posts for “query” in All".
- **Messages.** A message that fails to send stays in an **outbox** instead of vanishing: the bubble is
  marked "Not sent", a **Retry** button re-sends the same text, and the screen-reader text says so. The
  outbox is kept outside the live snapshot so an incoming update can never drop a pending message.
- **Group buys.** Membership is resolved from one index (`userGroups/{uid}`) instead of one read per
  group; if the index is unavailable the fallback only probes the groups on the current page. Each card
  shows progress with an `aria-valuetext` sentence and a "N more members needed" / "Ready to buy" line.
- **Offline.** `assets/offline.js` sets `data-net="offline"` on `<html>` and announces it in a polite
  live region, so a banner appears instead of a mysterious failed write.
- **Local QA hooks (localhost only).** `?api=<url>` points the frontend at another backend
  (`localStorage.gn_api_base` persists it) and `?failSend=1` makes `/messages/send` fail so the retry
  path can be exercised without a backend change.

## 10. Pagination, outbox and membership semantics

**Feed / group buys: database pagination.**
The first page is a live listener on the newest `PAGE_SIZE` records
(`orderByChild("created")` + `limitToFirst(n)`). "Load older …" issues a real range read
(`endBefore(oldest.created, oldest.id)` + `limitToFirst(n)`), so older records come from the
database instead of a slice of whatever was already downloaded. Every merge runs
`dedupeById()` + `sortNewestFirst()`, so overlapping pages cannot duplicate or reorder rows.
The end state is explicit: the control only says "You've reached the oldest …" once the
database returns no older rows; otherwise it keeps offering "Load older …".
Search and filters work on the records already loaded, and show that caveat in the feed note.

**Messages: outbox is per conversation.**
Each pending message stores the `chatId` and `toUid` it was written for. Rendering only ever
merges the outbox entries of the open conversation (`outboxForChat`), so a pending message cannot
leak into another chat. Retry sends to `recipientOf(entry)` — the recipient captured at send
time — never to whoever happens to be selected now. Switching chats leaves the outbox untouched;
a fresh send still delivers after you navigate away, and its bubble is dropped quietly once the
server copy exists. Failed messages show "Not sent" with **Retry** and **Discard**.

**Group buys: membership always settles.**
`loadMembership()` first tries the single `/userGroups/{uid}` index; if that is missing or not
readable it probes per group, but only for groups that are visible and still unresolved
(`missingMemberships`). `membershipReady` is set as soon as every visible group has an answer,
so the "Loading your groups…" skeleton can never hang. `loadMore()` calls `loadMembership()`
again, so groups revealed by paging get checked and the *Joined* filter plus Join/Leave buttons
stay correct. A request ticket drops stale responses when a newer load starts.

**Signup is identical everywhere.**
The landing page now calls `authenticate("signup", …)` from `core.js` like every other page, so
the Firebase account, the display name and `/users/{uid}` are created the same way. A missing
name is reported before the account is created, and profile-write failures are logged through
`report()` instead of being swallowed.

## 11. Dealer system, product pictures and the admin dashboard

Everything in sections 1-10 still applies. This section covers what was **added**, and where the
old behaviour is deliberately unchanged.

### Pages

| Page | Who it is for | What it does |
|---|---|---|
| `dealer.html` | any logged-in user | Apply to sell, track the application, and (once approved) publish, edit and delete listings with pictures |
| `admin.html` | the admin account only | Counts, dealer applications with the business proof, approve/reject, reported content, post removal, account disabling |

Both pages are plain HTML + one ES module, like the rest of the site. No build step was added.

### The badge

`verified` on a post or profile is never something the page can set. The backend writes it from the
dealer row, and the feed draws the badge with `verifiedBadge()` / `roleLabel()` in `utils.js`:

* the label reads `VERIFIED DEALER` only when `verified === true` (a `"true"` string does not count),
* the tick is `aria-hidden`, and a screen reader hears "Verified dealer" as text,
* an unverified "Dealer" post still says `DEALER`, never "verified".

### Pictures

`assets/upload.js` holds the picker and the upload. Everything goes **through our backend**:

1. `POST /api/images/rules` gives the type, size and count limits (no key, no endpoint).
2. `POST /api/images/upload` sends the raw file bytes to our API, which checks the login, the real
   file type (from the bytes, not the header), the size and the rate limit, then forwards the
   picture to ImgBB with a key that never leaves the server.
3. The returned link is stored against that user, and only those links can be attached to a post.

So the browser never reaches a third-party origin: the Content-Security-Policy only needs ImgBB in
`img-src` (to display pictures), not in `connect-src`.

The picker refuses the wrong file type or a file over 5 MB before any network call, shows per-file
progress, and each thumbnail has a labelled remove button. A form cannot be submitted while a
picture is still uploading, so a picture is never lost silently.

### The admin area

Two steps, both checked on the server: a normal Firebase login, then `ADMIN_EMAIL` +
`ADMIN_PASSWORD`. Only the backend can set the `admin` custom claim, and every admin route
re-checks it. The page contains no credentials, is `noindex, nofollow`, and "Lock dashboard"
removes the claim again.

### What did not change

* the five existing pages keep their markup, styles and behaviour,
* the existing API routes are untouched apart from `create_post` gaining `verified` and optional
  `images` fields, and `edit_post` accepting `images`,
* search, filters, paging, the message outbox and group-buys membership work exactly as before.

### New tests

* `tests/utils.test.mjs` - 9 new checks (badge truth table, label, image link cleaning, file
  checks, picture counts, stat captions, application actions, status wording, progress)
* `tests/config.test.mjs` - 3 new checks (CSP shows ImgBB pictures but blocks a browser upload to
  it; the page uploads through `/api/images/upload` with the login token and handles no key; no
  page hard-codes a server secret) and `admin.html` added to the link check
* `tests/e2e.mjs` - 6 new browser checks (`dealer.html` and `admin.html` load with no console
  errors and no axe violations, a guest is asked to log in instead of seeing a dead form, the
  profile links to the dealer application, the admin page never shows the dashboard before login,
  and the page is not indexable)
