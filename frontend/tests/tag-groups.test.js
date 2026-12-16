import test from "node:test";
import assert from "node:assert/strict";
import {
  FAVORITES_GROUP_KEY,
  countSelected,
  headerText,
  isCollapsible,
  prependFavoritesGroup,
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

test("general and favorites are never collapsible", () => {
  assert.equal(isCollapsible("general"), false);
  assert.equal(isCollapsible(FAVORITES_GROUP_KEY), false);
  assert.equal(isCollapsible("heart"), true);
});

test("headerText shows count only when > 0", () => {
  assert.equal(headerText("Heart", 0), "Heart");
  assert.equal(headerText("Heart", 2), "Heart · 2");
});

test("prependFavoritesGroup pins Favourites at top while preserving pack groups", () => {
  const groups = [
    { key: "general", label: "General", tags: [{ key: "left", label: "Left" }] },
    {
      key: "stenosis",
      label: "Stenosis",
      tags: [
        { key: "lower-back", label: "Lower back" },
        { key: "leg", label: "Leg" },
      ],
    },
  ];

  // Empty favourites returns original groups unchanged
  assert.deepEqual(prependFavoritesGroup(groups, [], []), groups);

  // Pins matching keys in order, skips disabled/unknown keys, deduplicates, keeps pack groups intact
  const out = prependFavoritesGroup(groups, [], ["lower-back", "bp-high", "left", "lower-back"]);
  assert.equal(out.length, 3);
  assert.equal(out[0].key, "favorites");
  assert.equal(out[0].label, "Favourites");
  assert.deepEqual(
    out[0].tags.map((t) => t.key),
    ["lower-back", "left"]
  );
  assert.equal(out[1].key, "general");
  assert.equal(out[2].key, "stenosis");
  assert.deepEqual(
    out[2].tags.map((t) => t.key),
    ["lower-back", "leg"]
  );
});
