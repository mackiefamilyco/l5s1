import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  appTarget,
  isStandalone,
  shouldEnterApp,
} from "../js/landing-route.js";

const FRONTEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("plain browser visit stays on landing", () => {
  assert.equal(shouldEnterApp({}), false);
  assert.equal(shouldEnterApp({ standalone: false }), false);
});

test("any standalone launch goes to the app, even without a remembered username", () => {
  assert.equal(shouldEnterApp({ standalone: true }), true);
});

test("in-page anchors are never treated as app deep links", () => {
  // The skip link (#main) and #demo must stay on the landing page.
  assert.equal(shouldEnterApp({ hash: "#main" }), false);
  assert.equal(shouldEnterApp({ hash: "#demo" }), false);
  assert.equal(shouldEnterApp({ standalone: false, hash: "#summary" }), false);
});

test("landing.js does not redirect on hash alone", () => {
  const src = fs.readFileSync(path.join(FRONTEND_DIR, "js", "landing.js"), "utf8");
  assert.ok(!/shouldEnterApp\(\{[^}]*hash/.test(src));
});

test("appTarget preserves query and hash", () => {
  assert.equal(appTarget(), "/app");
  assert.equal(appTarget("?mode=partner", "#x"), "/app?mode=partner#x");
});

test("isStandalone checks navigator.standalone and display-mode", () => {
  assert.equal(isStandalone({ navigator: { standalone: true } }), true);
  assert.equal(
    isStandalone({ navigator: {}, matchMedia: () => ({ matches: true }) }),
    true
  );
  assert.equal(isStandalone({ navigator: {}, matchMedia: () => ({ matches: false }) }), false);
  assert.equal(isStandalone({}), false);
});

test("landing.html is CSP-safe and avoids banned copy", () => {
  const html = fs.readFileSync(path.join(FRONTEND_DIR, "landing.html"), "utf8");
  assert.ok(!/<style[\s>]/i.test(html), "no <style> blocks");
  assert.ok(!/\sstyle=/i.test(html), "no inline style attributes");
  assert.ok(!/<script(?![^>]*\ssrc=)/i.test(html), "no inline scripts");
  const text = html.replace(/<[^>]+>/g, " ").toLowerCase();
  for (const word of ["hipaa", "fda", "clinical", "clinician", "secure", "security", "private", "encrypted"]) {
    assert.ok(!text.includes(word), `banned word: ${word}`);
  }
  assert.ok(html.includes('href="/app"'), "sign-in links to /app");
});

test("sw.js precaches landing assets and the /app shell, not /", () => {
  const sw = fs.readFileSync(path.join(FRONTEND_DIR, "sw.js"), "utf8");
  assert.ok(sw.includes('"/app"'));
  assert.ok(!/PRECACHE = \[\s*"\/",/.test(sw), "PRECACHE must not contain /");
  assert.ok(sw.includes('"/css/landing.css"'));
  assert.ok(sw.includes('"/js/landing-route.js"'));
  assert.ok(sw.includes('"/js/landing-demo.js"'));
  // landing extras are tolerant (allSettled); /app stays in the strict list
  assert.ok(sw.includes("PRECACHE_OPTIONAL"));
  assert.ok(sw.includes("Promise.allSettled"));
  const strict = sw.slice(sw.indexOf("const PRECACHE = ["), sw.indexOf("const PRECACHE_OPTIONAL"));
  assert.ok(strict.includes("APP_SHELL"));
  assert.ok(!strict.includes("landing"));
});
