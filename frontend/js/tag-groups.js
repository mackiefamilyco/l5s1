/** Pure helpers for the collapsible tag groups on the entry form. */

export const ALWAYS_OPEN_PACK = "general";

/** Number of tags in `tags` ([{key}]) whose key is in the `selected` Set. */
export function countSelected(tags, selected) {
  let n = 0;
  for (const t of tags || []) if (selected.has(t.key)) n++;
  return n;
}

/** Collapsible = every group except General. */
export function isCollapsible(packKey) {
  return packKey !== ALWAYS_OPEN_PACK;
}

/** Groups with selected tags start expanded; others collapsed. */
export function startsExpanded(tags, selected) {
  return countSelected(tags, selected) > 0;
}

/** Header text: "Heart · 2", or just "Heart" when nothing is selected. */
export function headerText(label, count) {
  return count > 0 ? `${label} · ${count}` : label;
}
