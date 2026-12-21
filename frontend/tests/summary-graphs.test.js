import test from "node:test";
import assert from "node:assert/strict";
import {
  computeDailyCalendarStats,
  computeDayOfWeekStats,
  computePeriodComparison,
  computeSeverityMix,
  computeTimeOfDayStats,
  computeWeeklyTagSeries,
  formatDoctorAvgDelta,
  prepareTagPainStats,
  renderDailyCalendarGrid,
  renderDoctorSparklineAndMix,
  renderPeriodComparisonChart,
  renderTagPainLollipopChart,
  renderTimingPatternsChart,
  renderWeeklyTagFrequencyChart,
} from "../js/summary-graphs.js";

function assertCSPSafeAndAccessible(html, label) {
  assert.ok(html.length > 0, `${label}: expected non-empty HTML`);
  assert.equal(/\sstyle\s*=/i.test(html), false, `${label}: must contain zero inline style attributes`);
  assert.equal(/<(?:style|script)\b/i.test(html), false, `${label}: must contain zero <style>/<script> blocks`);
  assert.ok(html.includes('role="img"'), `${label}: SVG must include role="img"`);
  assert.ok(html.includes("aria-label="), `${label}: SVG must include aria-label`);
  assert.ok(html.includes("<title>"), `${label}: SVG must include <title> tooltips`);
  assert.ok(html.includes("chart-table-toggle"), `${label}: must include toggleable data table button`);
  assert.ok(html.includes('aria-expanded="false"'), `${label}: table toggle must start aria-expanded="false"`);
  assert.ok(html.includes("no-print"), `${label}: table toggle must carry .no-print`);
}

/* ——— Graph 1: Doctor sheet compact pain sparkline + severity-mix strip ——— */

test("Graph 1: computeSeverityMix splits 1-3, 4-6, 7-10 cleanly and keeps zero buckets at 0%", () => {
  const hist = [0, 2, 3, 3, 5, 4, 4, 3, 2, 1, 1]; // mild=8, mod=13, sev=7, total=28
  const mix = computeSeverityMix(hist);
  assert.equal(mix.mild, 8);
  assert.equal(mix.moderate, 13);
  assert.equal(mix.severe, 7);
  assert.equal(mix.total, 28);
  assert.equal(mix.mildPct + mix.moderatePct + mix.severePct, 100);
  assert.equal(mix.mildPct, 29);
  assert.equal(mix.moderatePct, 46);
  assert.equal(mix.severePct, 25);

  // Zero severe must remain 0%
  const noSev = computeSeverityMix([0, 1, 0, 0, 199, 0, 0, 0, 0, 0, 0]);
  assert.equal(noSev.severePct, 0);
  assert.equal(noSev.mildPct + noSev.moderatePct, 100);
});

test("Graph 1: renderDoctorSparklineAndMix hides when pain_count == 0 and renders both SVGs with patterns and partner diamonds", () => {
  assert.equal(renderDoctorSparklineAndMix({ pain_count: 0, daily: [], pain_histogram: [] }), "");

  const summary = {
    pain_count: 8,
    daily: [
      { date: "2026-12-01", count: 2, pain_count: 2, avg_pain: 3.0, min_pain: 2, max_pain: 4 },
      { date: "2026-12-05", count: 3, pain_count: 3, avg_pain: 6.0, min_pain: 5, max_pain: 7 },
      { date: "2026-12-10", count: 3, pain_count: 3, avg_pain: 8.0, min_pain: 7, max_pain: 9 },
    ],
    pain_histogram: [0, 0, 1, 0, 1, 1, 1, 2, 1, 1, 0],
    observations: [
      { created_at: "2026-12-05T14:00:00Z", author_name: "Sam", short_notes: "Stiff walk" },
    ],
  };

  const html = renderDoctorSparklineAndMix(summary, { idPrefix: "doc1", locale: "en-US" });
  assertCSPSafeAndAccessible(html, "Graph 1");
  assert.ok(html.includes('viewBox="0 0 540 74"'));
  assert.ok(html.includes('viewBox="0 0 540 22"'));
  assert.ok(html.includes("ds-spark-thresh"));
  assert.ok(html.includes("ds-spark-line"));
  assert.ok(html.includes("ds-spark-whisker"));
  assert.ok(html.includes("ds-spark-worst-dot"));
  assert.ok(html.includes("Peak 9 (Dec 10)"));
  assert.ok(html.includes("ds-obs-diamond"));
  assert.ok(html.includes("<pattern"));
  assert.ok(html.includes("doc1-ds-pat-mod"));
  assert.ok(html.includes("doc1-ds-pat-sev"));
  assert.match(html, /Mild \d+% \(1\) · Moderate \d+% \(3\) · Severe \d+% \(4\)/);
  assert.ok(html.includes('id="doc1-ds-chart-table"'));

  // Single day omits polyline
  const single = renderDoctorSparklineAndMix(
    {
      pain_count: 1,
      daily: [{ date: "2026-12-10", count: 1, pain_count: 1, avg_pain: 5, min_pain: 5, max_pain: 5 }],
      pain_histogram: [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0],
    },
    { idPrefix: "one", locale: "en-US" }
  );
  assert.equal(single.includes("ds-spark-line"), false);
  assert.ok(single.includes("ds-spark-worst-dot"));
});

/* ——— Graph 2: Pain by tag lollipop chart ——— */

test("Graph 2: renderTagPainLollipopChart enforces n>=3 with/without, caps at 10, shows caption and low-sample table rows", () => {
  const lowSampleOnly = [
    { key: "leg", count: 2, pain_count: 2, avg_pain: 7.0, without_pain_count: 10, avg_pain_without: 4.0, delta: 3.0 },
    { key: "back", count: 10, pain_count: 10, avg_pain: 5.0, without_pain_count: 2, avg_pain_without: 4.0, delta: 1.0 },
  ];
  assert.equal(renderTagPainLollipopChart(lowSampleOnly, { painCount: 12 }), "");
  assert.equal(
    renderTagPainLollipopChart(
      [{ key: "burning", count: 4, pain_count: 4, avg_pain: 7.2, without_pain_count: 4, avg_pain_without: 4.8, delta: 2.4 }],
      { painCount: 2 }
    ),
    ""
  );

  const stats = [
    { key: "burning", count: 12, pain_count: 11, avg_pain: 7.2, without_pain_count: 15, avg_pain_without: 4.8, delta: 2.4 },
    { key: "walk-ok", count: 6, pain_count: 6, avg_pain: 3.1, without_pain_count: 20, avg_pain_without: 6.0, delta: -2.9 },
    { key: "rare", count: 2, pain_count: 2, avg_pain: 8.5, without_pain_count: 24, avg_pain_without: 5.0, delta: 3.5 },
  ];

  const prepared = prepareTagPainStats(stats, {
    labelForTag: (k) => ({ burning: "Burning pain", "walk-ok": "Short walk", rare: "Rare tag" }[k] || k),
  });
  assert.equal(prepared.plotted.length, 2);
  assert.equal(prepared.plotted[0].key, "burning");
  assert.equal(prepared.omittedLowSample.length, 1);

  const html = renderTagPainLollipopChart(stats, {
    painCount: 26,
    overallAvgPain: 5.4,
    labelForTag: (k) => ({ burning: "Burning pain", "walk-ok": "Short walk", rare: "Rare tag" }[k] || k),
    tableId: "tp-tbl",
  });
  assertCSPSafeAndAccessible(html, "Graph 2");
  assert.ok(html.includes('viewBox="0 0 360 '));
  assert.ok(html.includes("lollipop-overall-line"));
  assert.ok(html.includes("lollipop-without"));
  assert.ok(html.includes("lollipop-with"));
  assert.ok(html.includes("7.2 vs 4.8 (+2.4, n=11)"));
  assert.ok(html.includes("3.1 vs 6.0 (−2.9, n=6)"));
  assert.ok(html.includes("Average pain on entries with vs. without each tag (association only, not cause and effect)."));
  assert.ok(html.includes("1 low-sample tag"));
  assert.ok(html.includes("Rare tag (low n)"));
  assert.ok(html.includes('id="tp-tbl"'));
});

/* ——— Graph 3: Time-of-day & day-of-week pain patterns ——— */

test("Graph 3: timing patterns hide below 5 pain readings, bucket local hours/days, dim n<3, and compare weekday vs weekend", () => {
  const prevTZ = process.env.TZ;
  process.env.TZ = "UTC";
  try {
    // Fewer than 5 pain readings -> hidden (even with extra pain=0 entries)
    const tooFew = [
      { created_at: "2026-12-07T08:00:00Z", pain_level: 5 },
      { created_at: "2026-12-08T14:00:00Z", pain_level: 6 },
      { created_at: "2026-12-09T19:00:00Z", pain_level: 7 },
      { created_at: "2026-12-10T23:00:00Z", pain_level: 8 },
      { created_at: "2026-12-11T09:00:00Z", pain_level: 0 }, // excluded!
    ];
    assert.equal(renderTimingPatternsChart(tooFew), "");

    // 9 pain readings: 5 weekdays (Mon-Fri), 4 weekends (Sat-Sun)
    // Dec 7 2026 is Monday, Dec 12 2026 is Saturday, Dec 13 2026 is Sunday
    const trend = [
      { created_at: "2026-12-07T08:00:00Z", pain_level: 6 }, // Mon, Morning
      { created_at: "2026-12-07T09:30:00Z", pain_level: 8 }, // Mon, Morning
      { created_at: "2026-12-08T10:00:00Z", pain_level: 7 }, // Tue, Morning (n=3 morning)
      { created_at: "2026-12-09T14:00:00Z", pain_level: 5 }, // Wed, Afternoon (n=1 dimmed)
      { created_at: "2026-12-10T19:00:00Z", pain_level: 6 }, // Thu, Evening
      { created_at: "2026-12-12T03:00:00Z", pain_level: 3 }, // Sat, Night
      { created_at: "2026-12-12T18:00:00Z", pain_level: 4 }, // Sat, Evening
      { created_at: "2026-12-13T15:00:00Z", pain_level: 2 }, // Sun, Afternoon
      { created_at: "2026-12-13T23:00:00Z", pain_level: 3 }, // Sun, Night
      { created_at: "2026-12-13T10:00:00Z", pain_level: 0 }, // Check-in ignored
    ];

    const tod = computeTimeOfDayStats(trend);
    assert.equal(tod.totalPain, 9);
    assert.equal(tod.buckets[0].count, 3); // Morning
    assert.equal(tod.buckets[0].lowSample, false);
    assert.equal(tod.buckets[1].count, 2); // Afternoon
    assert.equal(tod.buckets[1].lowSample, true);
    assert.equal(tod.buckets[2].count, 2); // Evening
    assert.equal(tod.buckets[3].count, 2); // Night

    const dow = computeDayOfWeekStats(trend);
    assert.equal(dow.weekdayCount, 5);
    assert.equal(dow.weekendCount, 4);
    assert.equal(dow.hasWeekdayComparison, true);
    assert.equal(dow.buckets[0].label, "Mon");
    assert.equal(dow.buckets[0].count, 2);
    assert.equal(dow.buckets[5].label, "Sat");
    assert.equal(dow.buckets[6].label, "Sun");

    const html = renderTimingPatternsChart(trend, { idPrefix: "tm", painCount: 9 });
    assertCSPSafeAndAccessible(html, "Graph 3");
    assert.ok(html.includes("Morning"));
    assert.ok(html.includes("5a–12p"));
    assert.ok(html.includes("n=3"));
    assert.ok(html.includes("timing-bar--dim"));
    assert.ok(html.includes("timing-whisker"));
    assert.ok(html.includes("Weekdays avg"));
    assert.ok(html.includes("Weekends avg"));
    assert.ok(html.includes('id="tm-tod-table"'));
    assert.ok(html.includes('id="tm-dow-table"'));
  } finally {
    if (prevTZ === undefined) delete process.env.TZ;
    else process.env.TZ = prevTZ;
  }
});

/* ——— Graph 4: Daily severity calendar grid & flare-streak summary ——— */

test("Graph 4: calendar grid computes day counts, flare streaks, pain-0 check-ins, and 16-week cap", () => {
  assert.equal(renderDailyCalendarGrid([]), "");

  const daily = [
    { date: "2026-06-01", count: 1, pain_count: 1, avg_pain: 8.0, min_pain: 8, max_pain: 8 }, // >16 weeks before Dec 15 (still counted!)
    { date: "2026-12-08", count: 1, pain_count: 1, avg_pain: 2.0, min_pain: 2, max_pain: 2 }, // Good
    { date: "2026-12-09", count: 2, pain_count: 0, avg_pain: null, min_pain: null, max_pain: null }, // Check-in
    { date: "2026-12-10", count: 2, pain_count: 2, avg_pain: 7.0, min_pain: 6, max_pain: 8 }, // Flare day 1
    { date: "2026-12-11", count: 1, pain_count: 1, avg_pain: 9.0, min_pain: 9, max_pain: 9 }, // Flare day 2 (consecutive!)
    { date: "2026-12-12", count: 1, pain_count: 1, avg_pain: 7.0, min_pain: 7, max_pain: 7 }, // Flare day 3 (consecutive!)
    { date: "2026-12-14", count: 1, pain_count: 1, avg_pain: 5.0, min_pain: 5, max_pain: 5 }, // Moderate
  ];

  const stats = computeDailyCalendarStats(daily, {
    since: "2026-06-01T00:00:00Z",
    until: "2026-12-15T12:00:00Z",
  });
  assert.equal(stats.goodDays, 1);
  assert.equal(stats.moderateDays, 1);
  assert.equal(stats.flareDays, 4); // includes Jun 1!
  assert.equal(stats.checkinDays, 1);
  assert.equal(stats.longestFlareStreak, 3);
  assert.equal(stats.truncatedTo16Weeks, true);
  assert.equal(stats.numWeeks, 16);

  const html = renderDailyCalendarGrid(daily, {
    idPrefix: "cal",
    since: "2026-06-01T00:00:00Z",
    until: "2026-12-15T12:00:00Z",
    locale: "en-US",
  });
  assertCSPSafeAndAccessible(html, "Graph 4");
  assert.ok(html.includes("Grid shows last 16 weeks; counts &amp; table cover full period"));
  assert.ok(html.includes("cal-cell--high"));
  assert.ok(html.includes("cal-cell-hatch"));
  assert.ok(html.includes("cal-cell-ring"));
  assert.ok(html.includes("cal-cell--empty"));
  assert.ok(html.includes("Not logged"));
  assert.equal(/No pain/i.test(html), false, "unlogged cells must be labeled Not logged, never No pain");
  assert.ok(html.includes("Dec 10: Peak 8, avg 7.0, 2 entries"));
  assert.ok(html.includes("Jun 1")); // full period present in table!

  // Pain-0 check-in only user still renders cleanly
  const painZeroOnly = renderDailyCalendarGrid(
    [{ date: "2026-12-10", count: 2, pain_count: 0, avg_pain: null, min_pain: null, max_pain: null }],
    { idPrefix: "pz", since: "2026-12-08T00:00:00Z", until: "2026-12-12T00:00:00Z", locale: "en-US" }
  );
  assertCSPSafeAndAccessible(painZeroOnly, "Graph 4 (pain-0)");
  assert.ok(painZeroOnly.includes("cal-cell-ring"));
});

/* ——— Graph 5: This period vs prior period comparison ——— */

test("Graph 5: period comparison hides when prior pain_count < 3 and renders tracks + three delta chips", () => {
  assert.equal(renderPeriodComparisonChart({ pain_count: 5, previous_period: null }), "");
  assert.equal(
    renderPeriodComparisonChart({
      pain_count: 5,
      avg_pain: 5.1,
      previous_period: { pain_count: 2, avg_pain: 6.3, min_pain: 4, max_pain: 8, severe_count: 1 },
    }),
    ""
  );
  assert.equal(formatDoctorAvgDelta({ pain_count: 5, previous_period: { pain_count: 2, avg_pain: 6 } }), "");

  const summary = {
    since: "2026-11-15T00:00:00Z",
    until: "2026-12-15T00:00:00Z",
    count: 20,
    pain_count: 18,
    avg_pain: 5.1,
    min_pain: 2,
    max_pain: 8,
    entries_per_week: 4.7,
    pain_histogram: [0, 0, 2, 3, 3, 4, 3, 2, 1, 0, 0], // severe (7-10) = 3 -> 17%
    previous_period: {
      since: "2026-10-16T00:00:00Z",
      until: "2026-11-15T00:00:00Z",
      count: 15,
      pain_count: 14,
      avg_pain: 6.3,
      min_pain: 3,
      max_pain: 9,
      severe_count: 5, // 36%
      entries_per_week: 3.5,
    },
  };

  const cmp = computePeriodComparison(summary);
  assert.ok(cmp);
  assert.equal(cmp.current.severeCount, 3);
  assert.equal(cmp.current.severePct, 17);
  assert.equal(cmp.previous.severePct, 36);

  assert.equal(formatDoctorAvgDelta(summary), "↓ 1.2 vs prior");

  const html = renderPeriodComparisonChart(summary, { idPrefix: "cmp", locale: "en-US" });
  assertCSPSafeAndAccessible(html, "Graph 5");
  assert.ok(html.includes("Prior (n=14)"));
  assert.ok(html.includes("Current (n=18)"));
  assert.ok(html.includes("5.1 vs 6.3 · ↓ 1.2"));
  assert.ok(html.includes("17% vs 36% · ↓ 19 pts"));
  assert.ok(html.includes("18 vs 14 · ↑ 4"));
  assert.ok(html.includes('id="cmp-compare-table"'));
});

/* ——— Graph 6: Weekly / daily symptom & tag frequency mini-bars ——— */

test("Graph 6: weekly tag frequency hides when <2 weeks or <3 tagged entries, includes pain=0, supports 7d daily mode", () => {
  // Single week -> hidden
  const oneWeek = [
    { created_at: "2026-12-08T10:00:00Z", pain_level: 0, tags: "bp-high" },
    { created_at: "2026-12-09T10:00:00Z", pain_level: 0, tags: "bp-high" },
    { created_at: "2026-12-10T10:00:00Z", pain_level: 0, tags: "bp-high" },
  ];
  assert.equal(
    renderWeeklyTagFrequencyChart(oneWeek, { "bp-high": 3 }, { since: "2026-11-15T00:00:00Z", until: "2026-12-15T00:00:00Z" }),
    ""
  );

  // Two entries -> hidden (<3)
  const twoEntries = [
    { created_at: "2026-12-01T10:00:00Z", pain_level: 5, tags: "leg" },
    { created_at: "2026-12-10T10:00:00Z", pain_level: 6, tags: "leg" },
  ];
  assert.equal(renderWeeklyTagFrequencyChart(twoEntries, { leg: 2 }), "");

  // Multi-week including pain_level=0 check-ins + pack filter via tagCounts
  const multiWeek = [
    { created_at: "2026-11-24T10:00:00Z", pain_level: 0, tags: "bp-high, ignored-tag" },
    { created_at: "2026-12-02T10:00:00Z", pain_level: 0, tags: "bp-high, bp-ok" },
    { created_at: "2026-12-09T10:00:00Z", pain_level: 4, tags: "bp-high, bp-high" }, // deduped per entry
    { created_at: "2026-12-10T10:00:00Z", pain_level: 0, tags: "bp-ok" },
  ];

  const series = computeWeeklyTagSeries(
    multiWeek,
    { "bp-high": 3, "bp-ok": 2 },
    { since: "2026-11-23T00:00:00Z", until: "2026-12-14T00:00:00Z", locale: "en-US" }
  );
  assert.ok(series);
  assert.equal(series.mode, "week");
  assert.equal(series.series.length, 2);
  assert.equal(series.series[0].key, "bp-high");
  assert.equal(series.series[0].shownTotal, 3); // deduplicated!

  // Prominent expanded mode (for pain_count == 0)
  const htmlProminent = renderWeeklyTagFrequencyChart(
    multiWeek,
    { "bp-high": 3, "bp-ok": 2 },
    {
      idPrefix: "tf",
      since: "2026-11-23T00:00:00Z",
      until: "2026-12-14T00:00:00Z",
      expandedByDefault: true,
      labelForTag: (k) => (k === "bp-high" ? "High BP" : "Normal BP"),
      locale: "en-US",
    }
  );
  assertCSPSafeAndAccessible(htmlProminent, "Graph 6 (prominent)");
  assert.ok(htmlProminent.includes("tag-freq-wrap--prominent"));
  assert.ok(htmlProminent.includes("Weekly tag frequency"));
  assert.ok(htmlProminent.includes("High BP"));
  assert.equal(htmlProminent.includes("ignored-tag"), false);

  // Collapsible disclosure mode + 7-day daily bars
  const htmlDaily = renderWeeklyTagFrequencyChart(
    oneWeek,
    { "bp-high": 3 },
    {
      idPrefix: "tfd",
      since: "2026-12-06T00:00:00Z",
      until: "2026-12-12T00:00:00Z",
      isSevenDayPreset: true,
      expandedByDefault: false,
      locale: "en-US",
    }
  );
  assertCSPSafeAndAccessible(htmlDaily, "Graph 6 (7d daily)");
  assert.ok(htmlDaily.includes("Daily tag frequency"));
  assert.ok(htmlDaily.includes("data-freq-toggle"));
  assert.ok(htmlDaily.includes('id="tfd-tag-freq-panel"'));
});
