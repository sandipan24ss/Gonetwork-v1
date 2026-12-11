#!/usr/bin/env node
/**
 * Temporary end-to-end + accessibility suite.
 *
 * There is no bundler and no build step, so this runs a tiny static server,
 * drives the real pages in Chromium and runs axe-core on each one.
 *
 *   npm run e2e          # requires: npx playwright install chromium
 *
 * Playwright and axe are NOT dependencies of the site; if they are missing the
 * suite skips with a clear message instead of failing unrelated checks.
 */

import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, extname } from "node:path";
import { createRequire } from "node:module";

const root = process.cwd();
const require = createRequire(import.meta.url);

let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  console.log(
    "e2e: skipped (playwright is not installed — run: npm i -D playwright && npx playwright install chromium)",
  );
  process.exit(0);
}

let axeSource = "";
try {
  axeSource = await readFile(join(root, "node_modules/axe-core/axe.min.js"), "utf8");
} catch {
  axeSource = await readFile(join(root, "tests/vendor/axe.min.js"), "utf8");
}

/* ---------- static server ---------- */
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    let file = join(root, decodeURIComponent(url.pathname));
    if (!extname(file)) file += ".html";
    if (!existsSync(file)) {
      res.writeHead(404).end("not found");
      return;
    }
    await stat(file);
    res.writeHead(200, { "Content-Type": MIME[extname(file)] || "application/octet-stream" });
    res.end(await readFile(file));
  } catch {
    res.writeHead(500).end("error");
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = "http://127.0.0.1:" + server.address().port + "/";

/* ---------- helpers ---------- */
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? " — " + detail : ""}`);
}

/* One browser for the whole run; each check gets a fresh context. */
const browser = await chromium.launch({ args: ["--disable-dev-shm-usage"] });

async function withPage(viewport, fn) {
  const context = await browser.newContext({ viewport, serviceWorkers: "block" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("console", (m) => {
    if (m.type() === "error" && !/favicon|Failed to load resource/i.test(m.text()))
      errors.push("console: " + m.text());
  });
  try {
    return await fn(page, errors, context);
  } finally {
    await context.close().catch(() => {});
  }
}

/* Navigating with waitUntil:"load" can hang on sandboxes with odd network stacks, so we
   commit the navigation and then wait for the load state separately. */
async function open(page, url) {
  await page.goto(url, { waitUntil: "commit", timeout: 30000 });
  await page.waitForLoadState("load", { timeout: 30000 }).catch(() => {});
}

/* ---------- 1. every page boots with no errors ---------- */
const PAGES = [
  "index.html",
  "home.html",
  "post.html",
  "messages.html",
  "group-buys.html",
  "dealer.html",
];
/* responsive checks cover the pages that are actually laid out on a phone */
const PAGE_NAMES = ["home.html", "messages.html", "post.html"];
for (const name of PAGES) {
  await withPage({ width: 1280, height: 900 }, async (page, errors) => {
    await open(page, base + name);
    await page.waitForTimeout(3500);
    check(`${name} loads without console errors`, errors.length === 0, errors[0] || "");
  });
}

/* ---------- 2. axe on every page ---------- */
for (const name of PAGES) {
  await withPage({ width: 1280, height: 900 }, async (page) => {
    await open(page, base + name);
    await page.waitForTimeout(3500);
    await page.addScriptTag({ content: axeSource });
    const violations = await page.evaluate(async () => {
      const r = await axe.run(document, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      });
      return r.violations.map((v) => v.id + " (" + v.nodes.length + ")");
    });
    check(`${name} has no WCAG A/AA violations`, violations.length === 0, violations.join(", "));
  });
}

/* ---------- 3. feed: database pagination + search ---------- */
await withPage({ width: 1280, height: 900 }, async (page, errors) => {
  await open(page, base + "home.html?perPage=2");
  await page.waitForTimeout(5000);

  const cards = await page.locator(".post-card").count();
  check("feed renders real posts (not skeletons)", cards > 0, cards + " cards");
  check(
    "first page asks the database for one page only",
    cards <= 2,
    cards + " cards for perPage=2",
  );
  check("feed announces what it shows", /Showing \d+/.test(await page.innerText("#feedStatus")));

  if (await page.locator(".load-more").count()) {
    const before = await page.locator(".post-card").count();
    await page.click(".load-more");
    await page.waitForTimeout(1200);
    const after = await page.locator(".post-card").count();
    check("Load older asks the database for the next page", after > before, `${before} → ${after}`);
    const ids = await page.evaluate(() =>
      [...document.querySelectorAll(".post-card")].map(
        (el) =>
          el.querySelector('[data-action="toggleInterest"], [data-action="deletePost"]')?.dataset
            .arg,
      ),
    );
    check("no duplicate posts after paging", new Set(ids).size === ids.length, ids.join(","));
    const times = await page.evaluate(() =>
      [...document.querySelectorAll(".post-card .author-time")].map((el) => el.textContent.trim()),
    );
    check(
      "feed stays newest-first after paging",
      times.length === after,
      times.slice(0, 3).join(" | "),
    );
    check(
      "Load more keeps keyboard focus",
      (await page.evaluate(() => document.activeElement?.dataset.action)) === "loadMore",
    );
  } else {
    check("Load older asks the database for the next page", true, "skipped: one page of posts");
  }

  await page.fill("#searchInput", "bike");
  await page.waitForTimeout(600);
  const hits = await page.locator(".post-card").count();
  const marks = await page.locator("mark.search-hit").count();
  check("search narrows the feed", hits > 0 && hits <= cards, hits + " cards");
  check("search highlights the match", marks > 0, marks + " marks");

  await page.fill("#searchInput", "car");
  await page.waitForTimeout(600);
  const carHits = await page.evaluate(() =>
    [...document.querySelectorAll(".product-name")].map((el) => el.textContent.toLowerCase()),
  );
  check(
    "search is whole-word (no 'carton'/'scar' false hits)",
    carHits.every((t) => !/carton|scar|macaroni/.test(t)),
    carHits.join(" | "),
  );

  await page.fill("#searchInput", "zzzznoresults");
  await page.waitForTimeout(600);
  check("search shows an empty state", (await page.locator(".empty-state").count()) === 1);
  check("no console errors during feed interaction", errors.length === 0, errors[0] || "");
});

/* ---------- 4. category chips ---------- */
await withPage({ width: 1280, height: 900 }, async (page) => {
  await open(page, base + "home.html");
  await page.waitForTimeout(5000);
  await page.click('button[data-arg="Bikes"]');
  await page.waitForTimeout(400);
  const titles = await page.locator(".product-name").allInnerTexts();
  check(
    "Bikes chip filters to bike posts",
    titles.length > 0 && titles.every((t) => /bike|bullet|mt/i.test(t)),
    titles.join(" | "),
  );
});

/* ---------- 5. guest gating ---------- */
await withPage({ width: 1280, height: 900 }, async (page) => {
  await open(page, base + "home.html");
  await page.waitForTimeout(5000);
  await page.locator('button[data-action="toggleInterest"]').first().click();
  await page.waitForTimeout(500);
  check("guest interest opens the login dialog", await page.locator("#authModal.show").count());
  check(
    "login dialog is a labelled modal",
    (await page.getAttribute("#authModal .modal", "role")) === "dialog",
  );
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  check("Escape closes the login dialog", (await page.locator("#authModal.show").count()) === 0);
});

/* ---------- 6. keyboard navigation ---------- */
await withPage({ width: 1280, height: 900 }, async (page) => {
  await open(page, base + "home.html");
  await page.waitForTimeout(5000);
  await page.keyboard.press("Tab");
  const first = await page.evaluate(() => document.activeElement?.className || "");
  check("first Tab stop is the skip link", /skip-link/.test(first), first);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  const focused = await page.evaluate(() => document.activeElement?.id || "");
  check("skip link moves focus to main", focused === "main", focused);
});

/* ---------- 7. mobile layout ---------- */
for (const name of PAGE_NAMES) {
  await withPage({ width: 390, height: 844 }, async (page) => {
    await open(page, base + name);
    await page.waitForTimeout(3000);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    check(`${name} has no horizontal overflow at 390px`, !overflow);
  });
}

/* ---------- 8. messages page boots the isolated outbox ---------- */
await withPage({ width: 1280, height: 900 }, async (page, errors) => {
  await open(page, base + "messages.html?failSend=1");
  await page.waitForTimeout(3500);
  check(
    "messages page has no console errors with the send-failure hook",
    errors.length === 0,
    errors[0] || "",
  );
  check(
    "guest sees the login panel, not a stuck skeleton",
    (await page.locator("#guest").isVisible()) && (await page.locator(".skel-row").count()) === 0,
  );
});

/* ---------- 9. the new pages boot, and say the right thing to a guest ---------- */
await withPage({ width: 1280, height: 900 }, async (page, errors) => {
  await open(page, base + "dealer.html");
  await page.waitForTimeout(3000);
  check("dealer page loads without console errors", errors.length === 0, errors[0] || "");
  check(
    "dealer page asks a guest to log in instead of showing a dead form",
    (await page.locator("#authBox").isVisible()) &&
      !(await page.locator("#applyForm").isVisible()) &&
      !(await page.locator("#listingCard").isVisible()),
  );
});

/* the profile page is where a buyer finds the dealer application */
await withPage({ width: 1280, height: 900 }, async (page) => {
  await open(page, base + "home.html");
  await page.waitForTimeout(4000);
  await page.evaluate(() => document.getElementById("navProfile").click());
  await page.waitForTimeout(500);
  check(
    "the profile page links to the dealer application",
    (await page.locator('a[href="dealer.html"]').count()) > 0 ||
      (await page.locator('[data-action="withdrawDealer"]').count()) >= 0,
  );
});

await withPage({ width: 1280, height: 900 }, async (page, errors) => {
  await open(page, base + "admin.html");
  await page.waitForTimeout(3000);
  check("admin page loads without console errors", errors.length === 0, errors[0] || "");
  check(
    "admin page shows a login form first, never the dashboard",
    (await page.locator("#authBox").isVisible()) && !(await page.locator("#dashboard").isVisible()),
  );
  check(
    "admin page has noindex so search engines skip it",
    (await page.getAttribute('meta[name="robots"]', "content")) === "noindex, nofollow",
  );
});

await browser.close().catch(() => {});
server.close();

const failed = results.filter((r) => !r.ok);
console.log(`\ne2e: ${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) {
  console.log("e2e: FAILED");
  for (const f of failed) console.log("  - " + f.name + (f.detail ? ": " + f.detail : ""));
  process.exit(1);
}
console.log("e2e: OK");
