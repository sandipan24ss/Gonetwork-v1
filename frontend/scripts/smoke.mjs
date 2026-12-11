#!/usr/bin/env node
/* Zero-dependency smoke test. Catches the failure mode that shipped once:
   a page importing a name that a local module does not export (a missing named
   export kills the whole module, so the page renders nothing).
   Also checks that every local asset referenced by an HTML page exists. */

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";

const root = process.cwd();
const assetsDir = join(root, "assets");
const problems = [];
let importCount = 0;
let linkCount = 0;

/* ---------- helpers ---------- */
function exportedNames(source) {
  const names = new Set();
  for (const re of [
    /export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g,
    /export\s+(?:const|let|var|class)\s+([A-Za-z_$][\w$]*)/g,
  ])
    for (const m of source.matchAll(re)) names.add(m[1]);
  for (const m of source.matchAll(/export\s*\{([^}]+)\}/g))
    for (const part of m[1].split(",")) {
      const name = part
        .trim()
        .split(/\s+as\s+/)
        .pop();
      if (name) names.add(name.trim());
    }
  return names;
}

/* Reads import statements, following them across line breaks, keeping the start line. */
function findImports(source) {
  const lines = source.split("\n");
  const found = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*import\b/.test(lines[i])) continue;
    let text = lines[i];
    let j = i;
    while (!/\bfrom\s*["'][^"']+["']/.test(text) && j < lines.length - 1) {
      j++;
      text += " " + lines[j];
    }
    const m = text.match(
      /import\s*(?:\*\s*as\s*([\w$]+)|\{([^}]*)\}|([\w$]+))?\s*from\s*["']([^"']+)["']/,
    );
    if (m) found.push({ line: i + 1, named: m[2], fallback: m[1] || m[3], target: m[4] });
    i = j;
  }
  return found;
}

/* ---------- 1. every named import must exist in its local target module ---------- */
const modules = readdirSync(assetsDir).filter((f) => f.endsWith(".js"));
const sources = new Map(
  modules.map((f) => [join(assetsDir, f), readFileSync(join(assetsDir, f), "utf8")]),
);

for (const [file, source] of sources) {
  for (const imp of findImports(source)) {
    if (!imp.target.startsWith(".")) continue; // Firebase CDN modules are not on disk
    const target = join(dirname(file), imp.target);
    if (!existsSync(target)) {
      problems.push(`${file}:${imp.line} imports from ${imp.target} which does not exist`);
      continue;
    }
    const available = exportedNames(readFileSync(target, "utf8"));
    if (!imp.named && imp.fallback) importCount++;
    for (const part of (imp.named || "").split(",")) {
      const name = part.trim().split(/\s+as\s+/)[0];
      if (!name) continue;
      importCount++;
      if (!available.has(name))
        problems.push(`${file}:${imp.line} imports "${name}" but ${imp.target} does not export it`);
    }
  }
}

/* ---------- 2. every local href/src in an HTML page must exist ---------- */
const pages = readdirSync(root).filter((f) => f.endsWith(".html"));
for (const page of pages) {
  const html = readFileSync(join(root, page), "utf8");
  for (const m of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
    const url = m[1];
    if (/^(https?:|data:|mailto:|tel:|#|\/\/)/.test(url)) continue;
    const target = url.split("#")[0].split("?")[0];
    if (!target) continue;
    linkCount++;
    if (!existsSync(join(root, target))) problems.push(`${page} links to missing file ${target}`);
  }
}

/* ---------- 3. pages that must never be referenced (they do not exist) ---------- */
/* dealer.html used to be in this list because it did not exist. It exists now, so the guard
   keeps only the page that still does not. */
for (const name of ["loginsignup.html"]) {
  for (const page of pages)
    if (readFileSync(join(root, page), "utf8").includes(name))
      problems.push(`${page} references ${name}, which does not exist`);
  for (const [file, source] of sources)
    if (source.includes(name)) problems.push(`${file} references ${name}, which does not exist`);
}

/* ---------- 4. the service worker only pre-caches files that exist ---------- */
const swPath = join(root, "sw.js");
if (existsSync(swPath)) {
  const sw = readFileSync(swPath, "utf8");
  const list = sw.match(/const PRECACHE = \[([\s\S]*?)\];/);
  if (!list) problems.push("sw.js: no PRECACHE list found");
  else {
    for (const m of list[1].matchAll(/"([^"]+)"/g)) {
      const target = m[1];
      if (!existsSync(join(root, target))) problems.push(`sw.js pre-caches missing file ${target}`);
    }
  }
  if (/\/api\//.test(sw.split("self.addEventListener(\"fetch\"")[1] || "")) {
    // the fetch handler must never cache the API: the only /api/ mention allowed is the early return
    const handler = sw.split('self.addEventListener("fetch"')[1];
    if (!/startsWith\("\/api\/"\)\) return;/.test(handler))
      problems.push("sw.js: the fetch handler must return early for /api/ requests");
  }
}

if (problems.length) {
  console.error("smoke: FAILED (" + problems.length + " problems)");
  for (const problem of problems) console.error("  - " + problem);
  process.exit(1);
}

console.log(
  `smoke: ${pages.length} pages, ${modules.length} modules, ${importCount} imports, ${linkCount} local links OK`,
);
