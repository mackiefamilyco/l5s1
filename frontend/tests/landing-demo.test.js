import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEMO_SEED, addDemoEntry, describeEntry, painLevel } from "../js/landing-demo.js";

const FRONTEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("addDemoEntry prepends, filters unknown tags, caps length, is pure", () => {
  const out = addDemoEntry(DEMO_SEED, 7, ["Stiff", "Bogus"]);
  assert.equal(out.length, 4);
  assert.deepEqual(out[0].tags, ["Stiff"]);
  assert.equal(DEMO_SEED.length, 3);
  let list = DEMO_SEED;
  for (let i = 0; i < 10; i++) list = addDemoEntry(list, 2, []);
  assert.equal(list.length, 6);
});

test("addDemoEntry ignores invalid pain", () => {
  assert.equal(addDemoEntry(DEMO_SEED, 0, []).length, 3);
  assert.equal(addDemoEntry(DEMO_SEED, 11, []).length, 3);
  assert.equal(addDemoEntry(DEMO_SEED, "x", []).length, 3);
});

test("painLevel and describeEntry", () => {
  assert.equal(painLevel(3), "low");
  assert.equal(painLevel(5), "mid");
  assert.equal(painLevel(9), "high");
  assert.equal(describeEntry({ pain: 4, tags: [], when: "Now" }), "Now — pain 4. No tags");
});

test("demo module makes no network or storage calls", () => {
  const src = fs.readFileSync(path.join(FRONTEND_DIR, "js", "landing-demo.js"), "utf8");
  const code = src.replace(/\/\*[\s\S]*?\*\//, "");
  for (const bad of ["fetch(", "localStorage", "sessionStorage", "indexedDB", "XMLHttpRequest", "sendBeacon"]) {
    assert.ok(!code.includes(bad), bad);
  }
});
