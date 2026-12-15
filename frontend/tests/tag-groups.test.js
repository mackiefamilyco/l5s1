import test from "node:test";
import assert from "node:assert/strict";
import {
  countSelected,
  headerText,
  isCollapsible,
  startsExpanded,
} from "../js/tag-groups.js";

const tags = [{ key: "a" }, { key: "b" }, { key: "c" }];

test("countSelected counts only keys in the group", () => {
  assert.equal(countSelected(tags, new Set()), 0);
  assert.equal(countSelected(tags, new Set(["a", "c", "zzz"])), 2);
  assert.equal(countSelected(undefined, new Set(["a"])), 0);
});

test("startsExpanded only when a tag is selected", () => {
  assert.equal(startsExpanded(tags, new Set()), false);
  assert.equal(startsExpanded(tags, new Set(["b"])), true);
});

test("general is never collapsible", () => {
  assert.equal(isCollapsible("general"), false);
  assert.equal(isCollapsible("heart"), true);
});

test("headerText shows count only when > 0", () => {
  assert.equal(headerText("Heart", 0), "Heart");
  assert.equal(headerText("Heart", 2), "Heart · 2");
});
