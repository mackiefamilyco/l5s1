import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FRONTEND_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => fs.readFileSync(path.join(FRONTEND_DIR, f), "utf8");

test("landing footer links to /privacy and /terms (no coming-soon text)", () => {
  const html = read("landing.html");
  assert.ok(html.includes('<a href="/privacy">Privacy policy</a>'));
  assert.ok(html.includes('<a href="/terms">Terms of use</a>'));
  assert.ok(!/coming soon/i.test(html));
});

test("legal pages have no placeholders, draft markers or inline styles", () => {
  for (const f of ["privacy.html", "terms.html"]) {
    const html = read(f);
    assert.ok(!/\[[^\]]*\]/.test(html), `${f} has placeholder`);
    assert.ok(!html.includes("DRAFT"), `${f} has DRAFT`);
    assert.ok(!html.includes("<style"), `${f} has <style`);
  }
});

test("sw.js precaches legal pages tolerantly and never serves the app shell for them", () => {
  const sw = read("sw.js");
  const strict = sw.slice(sw.indexOf("const PRECACHE = ["), sw.indexOf("const PRECACHE_OPTIONAL"));
  assert.ok(!strict.includes('"/privacy"') && !strict.includes('"/terms"'));
  const optional = sw.slice(sw.indexOf("const PRECACHE_OPTIONAL"), sw.indexOf("function isCacheableImage"));
  assert.ok(optional.includes('"/privacy"') && optional.includes('"/terms"'));
  assert.ok(sw.includes("!LEGAL_PATHS.includes(url.pathname)"));
});
