import test from "node:test";
import assert from "node:assert/strict";
import {
  formatUTCShortDate,
  renderPainTrendChart,
  resolveLastVisitState,
  sliceTimeline,
} from "../js/summary-chart.js";

test("renderPainTrendChart returns empty string when there are no pain readings", () => {
  assert.equal(renderPainTrendChart([]), "");
  assert.equal(
    renderPainTrendChart([
      { date: "2026-12-10", count: 2, pain_count: 0, avg_pain: null, min_pain: null, max_pain: null },
    ]),
    ""
  );
});

test("renderPainTrendChart outputs CSP-safe SVG with avg line, whiskers, role=img, and data table", () => {
  const html = renderPainTrendChart(
    [
      { date: "2026-12-01", count: 2, pain_count: 2, avg_pain: 3.5, min_pain: 2, max_pain: 5 },
      { date: "2026-12-03", count: 1, pain_count: 0, avg_pain: null, min_pain: null, max_pain: null },
      { date: "2026-12-05", count: 3, pain_count: 3, avg_pain: 7.0, min_pain: 6, max_pain: 8 },
    ],
    { tableId: "test-tbl", locale: "en-US" }
  );

  assert.ok(html.includes('role="img"'));
  assert.ok(html.includes("aria-label="));
  assert.ok(html.includes("chart-avg-line"));
  assert.ok(html.includes("chart-whisker"));
  assert.ok(html.includes('id="test-tbl"'));
  assert.ok(html.includes("Dec 1"));
  assert.ok(html.includes("Dec 5"));
  assert.equal(html.includes("Dec 3"), false); // pain_count 0 excluded from pain chart
  assert.equal(/style\s*=/i.test(html), false, "must contain zero inline style attributes");
});

test("renderPainTrendChart handles single day without polyline", () => {
  const html = renderPainTrendChart(
    [{ date: "2026-12-10", count: 1, pain_count: 1, avg_pain: 4, min_pain: 4, max_pain: 4 }],
    { locale: "en-US" }
  );
  assert.ok(html.includes("chart-avg-dot"));
  assert.equal(html.includes("chart-avg-line"), false);
  assert.equal(html.includes("chart-whisker"), false);
  assert.ok(html.includes("Dec 10"));
});

test("formatUTCShortDate never shifts calendar day across US timezones", () => {
  const prev = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
  try {
    assert.equal(formatUTCShortDate("2026-12-10", "en-US"), "Dec 10");
  } finally {
    if (prev === undefined) delete process.env.TZ;
    else process.env.TZ = prev;
  }
});

test("sliceTimeline truncates at 40 and toggles to show all", () => {
  const rows = Array.from({ length: 55 }, (_, i) => ({ id: i + 1 }));
  const collapsed = sliceTimeline(rows, false);
  assert.equal(collapsed.visible.length, 40);
  assert.equal(collapsed.visible[0].id, 55); // newest first
  assert.equal(collapsed.truncated, true);
  assert.equal(collapsed.label, "Showing 40 of 55");
  assert.equal(collapsed.buttonLabel, "Show all");

  const expanded = sliceTimeline(rows, true);
  assert.equal(expanded.visible.length, 55);
  assert.equal(expanded.truncated, false);
  assert.equal(expanded.label, "Showing all 55 entries");
  assert.equal(expanded.buttonLabel, "Show fewer");

  const short = sliceTimeline(rows.slice(0, 12), false);
  assert.equal(short.visible.length, 12);
  assert.equal(short.hasMore, false);
  assert.equal(short.label, "");
});

test("resolveLastVisitState handles global default, pack override, fallback, and none", () => {
  const globalOnly = resolveLastVisitState({
    packFilter: "all",
    lastVisitAt: "2026-11-15T00:00:00Z",
    lastVisitByPack: { heart: "2026-12-01" },
    effectiveLastVisitAt: "2026-11-15T00:00:00Z",
    lastVisitSource: "default",
    locale: "en-US",
  });
  assert.equal(globalOnly.isPackMode, false);
  assert.equal(globalOnly.inputValue, "2026-11-15");
  assert.equal(globalOnly.effectiveDate, "2026-11-15");
  assert.equal(globalOnly.canClear, true);

  const packOwn = resolveLastVisitState({
    packFilter: "heart",
    packLabel: "Heart",
    lastVisitAt: "2026-11-15T00:00:00Z",
    lastVisitByPack: { heart: "2026-12-01" },
    effectiveLastVisitAt: "2026-12-01T00:00:00Z",
    lastVisitSource: "pack",
    locale: "en-US",
  });
  assert.equal(packOwn.isPackMode, true);
  assert.equal(packOwn.inputValue, "2026-12-01");
  assert.equal(packOwn.effectiveDate, "2026-12-01");
  assert.equal(packOwn.source, "pack");
  assert.equal(packOwn.canClear, true);
  assert.match(packOwn.sourceNote, /Heart visit date/);

  const packFallback = resolveLastVisitState({
    packFilter: "stenosis",
    packLabel: "Stenosis / spine",
    lastVisitAt: "2026-11-15T00:00:00Z",
    lastVisitByPack: { heart: "2026-12-01" },
    effectiveLastVisitAt: "2026-11-15T00:00:00Z",
    lastVisitSource: "default",
    locale: "en-US",
  });
  assert.equal(packFallback.isPackMode, true);
  assert.equal(packFallback.inputValue, "");
  assert.equal(packFallback.effectiveDate, "2026-11-15");
  assert.equal(packFallback.source, "default");
  assert.equal(packFallback.canClear, false);
  assert.match(packFallback.sourceNote, /default fallback/);
});
