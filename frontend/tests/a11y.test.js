import test from "node:test";
import assert from "node:assert/strict";
import { nextFocusIndex, nextTabIndex } from "../js/a11y.js";

test("nextFocusIndex wraps forward and backward within a dialog focus trap", () => {
  assert.equal(nextFocusIndex(0, 3, false), 1);
  assert.equal(nextFocusIndex(2, 3, false), 0);
  assert.equal(nextFocusIndex(0, 3, true), 2);
  assert.equal(nextFocusIndex(1, 3, true), 0);
  assert.equal(nextFocusIndex(-1, 3, false), 0);
  assert.equal(nextFocusIndex(-1, 3, true), 2);
  assert.equal(nextFocusIndex(0, 0, false), -1);
});

test("nextTabIndex handles ArrowLeft, ArrowRight, Home, End with wraparound", () => {
  assert.equal(nextTabIndex(0, 3, "ArrowRight"), 1);
  assert.equal(nextTabIndex(2, 3, "ArrowRight"), 0);
  assert.equal(nextTabIndex(0, 3, "ArrowLeft"), 2);
  assert.equal(nextTabIndex(1, 3, "ArrowLeft"), 0);
  assert.equal(nextTabIndex(2, 3, "Home"), 0);
  assert.equal(nextTabIndex(0, 3, "End"), 2);
  assert.equal(nextTabIndex(1, 3, "Enter"), null);
  assert.equal(nextTabIndex(0, 0, "ArrowRight"), null);
});
