# GoNetwork — Local Buying, Better Deals, Stronger Connections

GoNetwork is a location-aware buying and dealer-discovery platform that helps people find one another for products, negotiate directly, and organise local or group purchases. Instead of relying only on distant marketplaces or scattered social-media posts, people can discover relevant buyers and dealers around a location, discuss requirements, compare offers, and coordinate with one another.

## Live project

- **Frontend:** https://gonetwork-v1-frontend-mu.vercel.app/
- **Backend API:** https://gonetwork-v1.vercel.app/
- **Health check:** https://gonetwork-v1.vercel.app/api/health

---

## 1. The problem we are solving

Buying and selling locally can be harder than it should be:

- Buyers may not know which nearby dealer has the product they need.
- Small dealers and local sellers can struggle to reach genuinely interested customers.
- People often have to search through multiple groups, posts, calls, and messages to compare prices.
- A buyer may need several units, or may be able to get a better price by connecting with other buyers.
- Negotiation and coordination are scattered across different platforms, making it harder to keep the product, seller, and conversation connected.

GoNetwork brings discovery, product requirements, dealer listings, group buying, and communication into one platform.

## 2. Who GoNetwork is for

- **Individual buyers:** people looking for a product, a better offer, or a seller nearby.
- **Bulk and group buyers:** people who need multiple units or want to combine demand with other buyers.
- **Local dealers and small businesses:** sellers who want to publish product listings and reach interested people in relevant locations.
- **Communities and local networks:** people who can coordinate demand and connect with one another around a shared purchase.

## 3. How it works

1. **Discover:** browse the feed, search posts, and filter by product category.
2. **Post a requirement:** describe the product, target price, quantity or other requirements, and location.
3. **Find relevant people:** use location-based discovery and group-buy matching to find people or listings that may fit the requirement.
4. **Connect:** express interest and contact the other person through in-platform messaging.
5. **Discuss and negotiate:** buyers and dealers can clarify specifications, discuss prices, and coordinate directly.
6. **Coordinate a purchase:** group-buy participants can join or leave a group, follow its progress, and communicate in its group chat.

GoNetwork helps people find and coordinate with one another. Any final price agreement, payment, delivery, or offline meeting is arranged by the participants themselves; the platform does not claim to process or guarantee those transactions.

## 4. Location-based discovery

Location is a key part of GoNetwork: a product listing is more useful when people can discover relevant demand and supply in the right area.

- A user can choose to save their location to the platform; location sharing is optional.
- Users can later manage their saved location from their profile.
- Nearby search uses the saved-location data to discover users around a searched location.
- The platform then checks those users' posts against the search request, so discovery is about relevant products as well as proximity.
- Location data is handled by the backend; the private `nearbyLocations` database area is not directly readable or writable by browsers under the supplied Realtime Database rules.

This approach is intended to help buyers find nearby dealers and help local sellers reach nearby demand, rather than showing only unrelated listings from far away.

## 5. Product and dealer features

- Buyer and dealer posts with product details, category, location, price, and descriptions.
- Product image uploads through a backend proxy, with ownership checks before images can be attached to a post.
- Dealer applications and a verification workflow.
- Verified dealer status is determined from backend/database state, not from a badge value supplied by the browser.
- Search, category filters, interest actions, and direct messaging.
- Group-buy creation, matching, joining, leaving, closing, progress, group chat, and a directional market-demand brief based on recent buyer posts.
- Advertised-price intelligence and similar-post warnings before publishing; both are advisory and do not guarantee a fair price or prevent a user from posting.
- Post editing, deletion, duplicate checks, and reporting.
- A verified dealer directory that exposes public business profile fields only; private phone and proof fields are not included.
- An admin area for dealer applications, users, posts, reports, and platform statistics.

---

## 6. Technical architecture

GoNetwork uses a deliberately separated frontend and backend.

| Layer | Technology | Responsibility |
|---|---|---|
| Frontend | HTML, CSS, JavaScript ES modules | Pages, user interactions, rendering, accessibility, and live read experiences |
| Backend | Python, FastAPI | Authenticated API routes, validation, permissions, business logic, rate limits, and controlled writes |
| Authentication | Firebase Authentication | User sign-in and ID tokens |
| Database | Firebase Realtime Database | Posts, profiles, chats, group buys, dealer state, indexes, and rate-limit counters |
| Server-side database access | Firebase Admin SDK | Trusted backend reads and writes |
| Hosting | Vercel | Frontend and backend deployment |

### Request and data flow

```text
User
  │
  ▼
Frontend page (HTML + CSS + JavaScript)
  │
  ├── Firebase Authentication: obtain current ID token
  │
  ├── Read-only Firebase listeners: live public / permitted data
  │
  └── POST request + ID token
          │
          ▼
     FastAPI backend
          │
          ├── Request Guard
          ├── Verify Firebase token
          ├── Apply rate limits
          ├── Validate input
          ├── Check ownership / role / permissions
          └── Execute business logic
                    │
                    ▼
          Firebase Admin SDK
                    │
                    ▼
          Firebase Realtime Database
```

**Important security boundary:** the browser can read only the data permitted by Firebase rules. It does not write application data directly. All state-changing actions are sent to the backend, where the caller and request are checked before the Admin SDK writes to the database.

## 7. Backend design: four focused modules

The backend is split by responsibility so shared security controls are not reimplemented independently in every route.

| File | Responsibility |
|---|---|
| `backend/main.py` | FastAPI application, route registration, authentication dependencies, admin-route protection, upload and health endpoints, and consistent exception responses |
| `backend/core.py` | Shared validation, sanitisation, Firebase connection, token verification, rate limiting, request Guard, and common API errors |
| `backend/logic.py` | Core product workflows: posts, profiles, interests, messages, reports, duplicate checks, group buys, and nearby discovery |
| `backend/dealer.py` | Dealer applications and verification, admin workflows, image upload rules, image proxying, and image ownership validation |

### One guarded path for API requests

The FastAPI application wraps requests in a shared Guard. The backend applies protections before business logic is allowed to change data:

- JSON-only handling for normal API requests.
- A 16 KB request-body limit for ordinary JSON requests.
- A separate bounded image-upload path, with a maximum upload size enforced while reading.
- Per-IP request throttling as a best-effort additional layer.
- Security response headers.
- Firebase ID-token verification on protected routes.
- Revocation checking by default, so logged-out or disabled-user tokens can be rejected.
- Consistent error responses rather than raw framework tracebacks.

The image upload endpoint is intentionally separate from JSON endpoints. Image bytes are sent to the backend, which validates them and proxies the upload to ImgBB. The ImgBB API key stays on the server and is not sent to the browser. **Important:** ImgBB is a third-party public image host; business-proof uploads are not private file storage, and anyone with the image URL may be able to view the file. Applicants are told this before uploading and should not submit documents they do not want accessible through that link.

### Authentication, permissions, and ownership

- The backend verifies the Firebase token rather than trusting a user ID sent by the browser.
- The authenticated UID used by handlers comes from the verified token.
- Admin-only routes check a Firebase custom claim through a shared admin dependency.
- The admin login route verifies its configured credentials before setting the claim; other admin routes remain protected.
- Dealer publishing permission is checked against the dealer's stored verification state.
- Ownership checks protect actions such as editing or deleting posts and attaching images.
- Message and group-buy operations validate the relationship between the participants and the relevant post or group.

### Input validation and sanitisation

The backend treats browser input as untrusted. Shared validators check:

- Expected data types and required fields.
- Minimum and maximum text lengths.
- Allowed product categories.
- Numeric prices and valid ranges.
- Phone-number character and length rules.
- Strict UID, record-key, and path formats.
- Group membership bounds and valid deadlines.
- Image URL format, allowed image host, maximum image count, and ownership.
- Unicode normalisation and removal of invisible or control characters that can disguise or reorder text.

Only recognised fields are used to build stored records. Server-controlled values such as user identity, timestamps, and record metadata are set by the backend.

### Rate limiting

Rate limits are action-specific rather than relying on one generic limit. The configured limits include:

| Action | Configured limit |
|---|---|
| General authenticated API use | 240 requests per minute per user |
| Create posts | 5 per 10 minutes and 30 per day |
| Messages | 40 per minute and 600 per day |
| Messages to one recipient | 15 per minute |
| Read/mark-read actions | 120 per minute |
| Group matching | 30 per minute |
| Create group buys | 5 per hour and 20 per day |
| Dealer applications | 3 per hour and 6 per day |
| Image uploads | 30 per hour and 120 per day |
| Nearby/location actions | 20 per minute and 300 per day |

The counters are stored in Firebase rather than only in process memory, which is important for serverless deployments where requests can reach different instances. Counter updates use database transactions to reduce race conditions between concurrent requests. If the rate-limit transaction cannot be completed, the backend fails closed for that request instead of silently bypassing the limit.

The per-IP throttle is explicitly best-effort and instance-local; the database-backed per-user limits are the main action-level control.

**Frontend security headers on Vercel:** the frontend deployment includes `frontend/vercel.json`, which declares the browser security headers for Vercel. The `frontend/_headers` file is a Cloudflare Pages convention and is not read by Vercel. The Vercel project must use `frontend/` as its project root for that configuration to apply. The FastAPI backend separately adds its own response headers through the backend Guard. Confirm the deployed frontend response headers after each hosting configuration change; repository configuration alone does not prove what the live deployment is serving.

### Database rules: defence in depth

The supplied `backend/firebase-database.rules.json` starts with global read and write denial. It then grants only narrowly scoped reads:

- Posts and group-buy listings can be read publicly.
- A user can read their own private profile, inbox, and user-group index.
- Chat access is restricted to a user who belongs to that chat.
- Group chat and membership access is restricted to group members.
- Dealer records are readable by the owner or an admin.
- Rate-limit counters, moderation reports/logs, admin logs, uploads, and nearby-location records are closed to direct browser access.
- Browser writes are denied; the backend uses the Admin SDK for authorised writes.

These rules provide a second boundary if someone bypasses the website and tries to access Firebase directly.

### Safe and consistent error handling

- Validation errors return a clear client message and an appropriate 4xx status.
- Missing or invalid authentication is rejected.
- Forbidden actions and missing records return controlled responses.
- Rate-limit violations return a 429 response.
- Database/service problems return a safe temporary-service message.
- Unexpected server failures are logged with a reference ID; the client receives a generic response rather than internal exception details.
- FastAPI request-validation and HTTP errors are converted into a consistent JSON response shape: `{"detail":"..."}`.

Secrets such as Firebase service-account credentials, admin credentials, and the image-host API key belong in deployment environment variables. They must never be committed to frontend code or exposed to the browser.

---

## 8. Frontend structure and reliability

The frontend is made of focused HTML pages and shared JavaScript/CSS modules rather than one large application file.

### Main pages

| Page | Purpose |
|---|---|
| `index.html` | Landing page and entry point |
| `home.html` | Main feed, search, categories, profile, and buyer/dealer posts |
| `post.html` | Create and manage product posts |
| `nearby.html` | Location-based people and post discovery |
| `dealer.html` | Dealer application and dealer-related experience |
| `dealers.html` | Verified dealer directory |
| `group-buys.html` | Group-buy discovery, creation, membership, and group progress |
| `messages.html` | One-to-one conversations |
| `admin.html` | Protected administration tools |

### Shared frontend modules

The `frontend/assets/` directory separates shared responsibilities:

- `core.js` — Firebase setup, API helper, authentication state, and shared application services.
- `session.js` — session/loading watchdog and recovery behaviour.
- `utils.js` — reusable helpers for escaping, search, pagination, outbox, group progress, and UI labels.
- `a11y.js` and `a11y.css` — accessibility helpers, dialog focus behaviour, focus styles, and reduced-motion support.
- `offline.js` — offline-state detection and user-facing status announcement.
- `upload.js` — product image selection and upload flow.
- Page-specific JS/CSS modules — home, posts, messages, group buys, nearby search, dealer, landing page, and admin behaviour.

This separation makes page-specific changes easier to isolate while keeping authentication, API calls, accessibility, and common utilities consistent.

### Frontend error and recovery handling

The frontend includes recovery paths for unreliable mobile connections and browser tab lifecycle events:

- A shared session watchdog prevents pages from remaining indefinitely in a loading/checking state.
- When a tab returns from the background or a frozen state, the app probes and rebuilds the relevant connection instead of assuming the old Firebase connection is still healthy.
- Recovery attempts are coordinated to avoid overlapping reconnect work.
- A visible recovery/refresh escape hatch is available when a page cannot recover normally.
- Failed message sends remain in a local outbox with a visible not-sent state and a retry action, instead of disappearing.
- Offline state is announced and shown to the user.
- API failures are surfaced through shared UI handling rather than silently failing.
- Shared navigation and page-specific back behaviour provide a fallback when browser history is unavailable.

### Performance and mobile stability improvements

The project includes specific regression protections and fixes for issues encountered during development:

- Responsive layout constraints and box sizing to prevent horizontal page overflow.
- Mobile-friendly form controls and safe-area spacing.
- Stable search/nearby page sizing to avoid accidental horizontal movement and zoom-related layout problems.
- Login panel sizing and internal scrolling on smaller screens.
- Feed pagination to avoid loading the entire post history at once.
- Group membership indexing to avoid a separate membership lookup for every group card; a bounded fallback is used if the index is unavailable.
- Identical overlapping read-only API requests share one in-flight request; completed results are not cached, so later refreshes remain fresh.
- Shared loading and reconnect handling to reduce stuck-page experiences when switching tabs or returning to the site.

### Search and pagination behaviour

- The feed is paginated, with a live newest-post window and older-page loading.
- Search uses word-aware matching and highlights matches.
- Filters and search reset pagination appropriately.
- Duplicate records are merged/deduplicated as new live data arrives.
- Pagination regression tests cover ordering, cursor boundaries, equal timestamps, and newly arriving posts while older pages have already been loaded.

### Accessibility

Accessibility work includes semantic labels, visible keyboard focus, dialog focus management, skip-link keyboard navigation, reduced-motion handling, live-region announcements, and accessible status/progress text. The browser E2E suite is configured to run axe-core checks against the pages.

---

## 9. Testing and verification

The repository includes automated backend and frontend test suites:

| Suite | What it covers |
|---|---|
| Backend pytest suite | Core API logic, validation, permissions, dealer workflows, location privacy, intelligence, and regression behaviour |
| Frontend Node suite | Configuration, helpers, pagination, authentication updates, session resume, recovery lifecycle, and regression behaviour |

The frontend also includes:
- A smoke-check script for local imports, page asset references, and missing local links.
- ESLint and TypeScript checks.
- A Playwright/Chromium end-to-end script for page boot, browser console errors, accessibility checks, keyboard navigation, pagination, search, guest gating, mobile overflow, and failed-message retry behaviour.

**Manual verification:** the project owner has also manually checked the live workflows and behaviours. The automated test count above is the number of test declarations present in the repository; it should not be read as a claim that every test was run in this README-writing session. The Playwright E2E suite is a separate command and requires its browser dependencies.

### Run the checks

Backend:

```bash
cd backend
pip install -r requirements.txt
pytest -q
```

Frontend:

```bash
cd frontend
npm install
npm run check
```

Optional browser end-to-end checks:

```bash
cd frontend
npm run e2e
```

`npm run check` runs linting, Node tests, smoke checks, and type checking. The Playwright E2E suite is separate.

---

## 10. Reliability lessons: issues addressed and regressions guarded against

GoNetwork's development included fixing real problems rather than only adding visible features. The codebase contains regression coverage for several failure modes:

| Problem encountered or risk | Protection / improvement |
|---|---|
| A page could remain stuck on a loading/checking state | Shared watchdog, bounded waits, visible recovery path |
| A mobile tab could return with a stale or disconnected data connection | Resume/freeze lifecycle detection and coordinated reconnection |
| Reconnect attempts could overlap or clear the wrong status | Shared recovery run and status handling tests |
| A failed message could disappear from the conversation | Persistent outbox state and retry behaviour |
| A newly arriving post could break older-page pagination | Order-aware cursor and pagination regression tests |
| Equal timestamps could cause duplicate or missing feed records | Stable key tie-breaking and deduplication |
| Group membership checks could become expensive as groups grow | User-to-group membership index with a bounded fallback |
| Browser input could contain malformed values or path-like IDs | Server-side validation, sanitisation, and strict identifier formats |
| Concurrent requests could race rate-limit counters | Database transaction-based counter updates |
| A browser could attempt direct database writes | Realtime Database write denial and backend-only writes |
| A user could claim dealer/admin status from the frontend | Backend-verified dealer state and Firebase admin custom claims |
| An image-host secret could be exposed in browser requests | Backend image proxy keeps the API key server-side |
| Narrow mobile screens could cause horizontal overflow or awkward login panels | Responsive CSS constraints, safe-area handling, and mobile regression checks |
| Missing imports or broken local page assets could prevent a page from loading | ESLint import checks and the frontend smoke script |

These safeguards are part of the product's reliability and security design, not just cosmetic polish.

---

## 11. Project status and scope

GoNetwork is a working hackathon project with a deployed frontend and backend. It provides product discovery, buyer/dealer posts, direct communication, location-based discovery, dealer verification workflows, and group-buy coordination.

The platform helps users discover and coordinate; it does not guarantee the legitimacy of every user or listing, guarantee a negotiated price, process payments, or supervise offline meetups. Users should verify product details, seller identity, payment arrangements, and meeting plans independently.

## 12. Closing

**GoNetwork connects local demand with local supply.** By bringing location-aware discovery, dealer connections, negotiation, and group buying into one platform, it aims to make finding the right people and reaching a better deal simpler, more organised, and more accessible.


## 11. Suggested live demo flow

A short walkthrough can show the complete buyer-to-dealer journey without implying that GoNetwork processes payments or guarantees a deal:

1. **Start in the feed:** search for a product and show the category/location filters.
2. **Show a buyer requirement:** open a post and explain how people can express interest and message the author.
3. **Show nearby discovery:** explain that location sharing is optional, can be paused or deleted, and search results disclose distance bands rather than exact distances.
4. **Show group buying:** open Group Buys, inspect an existing group, then show the demand brief for a product. Explain that it counts buyer posts in recent time windows, not completed purchases.
5. **Show listing intelligence:** on Create Post, demonstrate advertised-price comparisons and similar-post warnings. Explain that these are advisory signals, not verified transaction prices or automatic moderation.
6. **Show dealer trust boundaries:** open the verified dealer directory and explain that only approved/verified accounts appear, with private phone and proof fields excluded from the directory response.
7. **Show reporting and administration:** demonstrate the user report flow and, if an authorised admin account is available, the admin review tools. Reports are allegations for human review, not proof of wrongdoing.

**Demo integrity:** use accounts and records that are actually available in the environment. Do not present empty or unavailable data as a working live result, and do not claim a deployment is updated until the relevant frontend and backend deployments have been confirmed. A verified badge indicates GoNetwork's account approval state; it is not a guarantee of product quality, seller honesty, delivery, or transaction safety.
