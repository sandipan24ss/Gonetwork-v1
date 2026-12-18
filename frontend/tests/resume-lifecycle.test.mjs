/* Lifecycle regression tests for ordinary browser + Firebase SDK behaviour. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (name) => readFileSync(join(root, "assets", name), "utf8");

test("the page records hidden time using the wall clock", () => {
  const core = read("core.js");
  assert.match(core, /return Date\.now\(\)/);
  assert.doesNotMatch(core.replace(/\/\*[\s\S]*?\*\//g, ""), /performance\.now\(\)/);
});

test("freeze and resume events cover browsers that suspend background tabs", () => {
  const core = read("core.js");
  assert.match(core, /document\.addEventListener\("freeze"/);
  assert.match(core, /document\.addEventListener\("resume"/);
  assert.match(core, /window\.addEventListener\("pageshow"/);
  assert.match(core, /window\.addEventListener\("online"/);
});

test("a restored page refreshes its data without restarting Firebase", () => {
  const core = read("core.js");
  assert.match(core, /Math\.max\(hiddenFor\(\), RESUME\.restoreTrustMs\)/);
  assert.match(core, /refetch: plan\.refetch \|\| !healthy/);
  const code = core.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(code, /goOffline|goOnline|reconnectDatabase/);
});

test("one event burst shares a single resume run", () => {
  const core = read("core.js");
  assert.match(core, /if \(resuming\) return resuming/);
  assert.match(core, /waited < RESUME\.debounceMs/);
});

test("Firebase reconnect notification is transition-based", () => {
  const core = read("core.js");
  assert.match(core, /if \(was === "down"\)/);
  assert.match(core, /CONNECTIVITY\.down\.splice\(0\)/);
  assert.match(core, /onConnectionRestored\(fn\)/);
});

test("a resume does not force-refresh Firebase authentication", () => {
  const core = read("core.js");
  assert.doesNotMatch(core, /getIdToken\(true\)/);
  assert.doesNotMatch(core, /refreshLoginToken/);
});

test("session recovery uses the normal reload action only", () => {
  const session = read("session.js");
  assert.match(session, /Reload the page/);
  assert.doesNotMatch(session, /GNReconnect|Reconnect to the database|autoHeal/);
});
