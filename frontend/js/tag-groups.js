/** Pure helpers for the collapsible tag groups on the entry form. */

export const ALWAYS_OPEN_PACK = "general";
export const FAVORITES_GROUP_KEY = "favorites";

/** Number of tags in `tags` ([{key}]) whose key is in the `selected` Set. */
export function countSelected(tags, selected) {
  let n = 0;
  for (const t of tags || []) if (selected.has(t.key)) n++;
  return n;
}

/** Collapsible = every group except General and Favourites. */
export function isCollapsible(packKey) {
  return packKey !== ALWAYS_OPEN_PACK && packKey !== FAVORITES_GROUP_KEY;
}

/** Groups with selected tags start expanded; others collapsed. */
export function startsExpanded(tags, selected) {
  return countSelected(tags, selected) > 0;
}

/** Header text: "Heart · 2", or just "Heart" when nothing is selected. */
export function headerText(label, count) {
  return count > 0 ? `${label} · ${count}` : label;
}

/**
 * Prepend a pinned "Favourites" group ahead of the existing pack groups while
 * leaving every pack group untouched. Tags in `favoriteKeys` that are not
 * present in `groups`/`flatTags` (e.g. from a disabled pack) are skipped.
 */
export function prependFavoritesGroup(groups, flatTags, favoriteKeys) {
  const baseGroups = Array.isArray(groups) ? groups : [];
  const favList = Array.isArray(favoriteKeys) ? favoriteKeys : [];
  if (!favList.length) return baseGroups;

  const byKey = new Map();
  for (const g of baseGroups) {
    for (const t of g?.tags || []) {
      if (t?.key && !byKey.has(t.key)) byKey.set(t.key, t);
    }
  }
  for (const t of flatTags || []) {
    if (t?.key && !byKey.has(t.key)) byKey.set(t.key, t);
  }

  const seen = new Set();
  const favTags = [];
  for (const rawKey of favList) {
    const key = String(rawKey || "").trim();
    if (!key || seen.has(key)) continue;
    const hit = byKey.get(key);
    if (!hit) continue;
    seen.add(key);
    favTags.push(hit);
  }
  if (!favTags.length) return baseGroups;

  return [{ key: FAVORITES_GROUP_KEY, label: "Favourites", tags: favTags }, ...baseGroups];
}
