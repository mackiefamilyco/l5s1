/**
 * Pure, DOM-free helpers and CSP-safe inline SVG renderers for the six
 * Visit summary & Doctor sheet graphs:
 *   1. Doctor sheet compact pain sparkline + severity-mix strip
 *   2. Pain by tag: with-tag vs without-tag lollipop chart
 *   3. Time-of-day & day-of-week pain patterns
 *   4. Daily severity calendar grid & flare-streak summary
 *   5. This period vs prior period comparison
 *   6. Weekly (or daily for 7d) symptom / tag frequency mini-bars
 *
 * Strictly CSP-safe: zero inline style="..." attributes, zero <style>/<script>.
 */

import { painBand } from "./helpers.js";
import {
  computePainTrendLayout,
  dayEpoch,
  escapeAttr,
  escapeHtml,
  formatUTCShortDate,
  normalizeDailyPainPoints,
  renderSeverityBandRects,
  round1,
  ymdFromDayEpoch,
} from "./summary-chart.js";

function truncateLabel(text, maxLen) {
  const s = String(text ?? "");
  if (s.length <= maxLen) return s;
  return `${s.slice(0, Math.max(1, maxLen - 1))}…`;
}

function safeId(prefix) {
  return String(prefix || "sum").replace(/[^A-Za-z0-9_-]/g, "");
}

function formatSigned(diff, digits = 1) {
  const fixed = Math.abs(diff).toFixed(digits);
  if (Math.abs(diff) < Math.pow(10, -digits) / 2) return (0).toFixed(digits);
  return diff > 0 ? `+${fixed}` : `−${fixed}`;
}

function utcDayOfWeekMon0(epoch) {
  const d = new Date(epoch * 86400000);
  return (d.getUTCDay() + 6) % 7; // 0=Mon .. 6=Sun
}

function utcMonthShort(epoch, locale = "en-US") {
  const d = new Date(epoch * 86400000);
  return d.toLocaleDateString(locale, { month: "short", timeZone: "UTC" });
}

/* =========================================================================
 * 1. Doctor sheet compact pain sparkline + severity-mix strip
 * ========================================================================= */

/**
 * Split summary.pain_histogram (indices 1..10) into Mild (1-3), Moderate (4-6),
 * and Severe (7-10) counts and rounded percentages.
 */
export function computeSeverityMix(painHistogram) {
  const hist = Array.isArray(painHistogram) ? painHistogram : [];
  let mild = 0;
  let moderate = 0;
  let severe = 0;
  for (let i = 1; i <= 10; i++) {
    const n = Math.max(0, Number(hist[i] || 0));
    if (i <= 3) mild += n;
    else if (i <= 6) moderate += n;
    else severe += n;
  }
  const total = mild + moderate + severe;
  if (total === 0) {
    return { mild: 0, moderate: 0, severe: 0, total: 0, mildPct: 0, moderatePct: 0, severePct: 0 };
  }
  let mildPct = mild > 0 ? Math.round((mild / total) * 100) : 0;
  let moderatePct = moderate > 0 ? Math.round((moderate / total) * 100) : 0;
  let severePct = severe > 0 ? Math.round((severe / total) * 100) : 0;
  const diff = 100 - (mildPct + moderatePct + severePct);
  if (diff !== 0) {
    // Adjust the largest non-zero bucket so percentages always sum to 100 and zero buckets stay 0%.
    const buckets = [
      { key: "mild", count: mild },
      { key: "moderate", count: moderate },
      { key: "severe", count: severe },
    ].sort((a, b) => b.count - a.count);
    const top = buckets[0].key;
    if (top === "mild") mildPct = Math.max(0, mildPct + diff);
    else if (top === "moderate") moderatePct = Math.max(0, moderatePct + diff);
    else severePct = Math.max(0, severePct + diff);
  }
  return { mild, moderate, severe, total, mildPct, moderatePct, severePct };
}

/**
 * Render the Doctor sheet compact pain sparkline + severity-mix strip plus
 * an on-screen `.no-print` toggleable summary table.
 * Returns "" when there are no pain readings (pain_count == 0).
 */
export function renderDoctorSparklineAndMix(summary, opts = {}) {
  const data = summary || {};
  const painCount = Number(data.pain_count ?? 0);
  const points = normalizeDailyPainPoints(data.daily || []);
  const mix = computeSeverityMix(data.pain_histogram || []);

  if (painCount <= 0 || (!points.length && mix.total === 0)) {
    return "";
  }

  const locale = opts.locale || "en-US";
  const prefix = safeId(opts.idPrefix || "clin");
  const tableId = `${prefix}-ds-chart-table`;

  // Map care partner observations by UTC date (YYYY-MM-DD)
  const obsByDate = new Map();
  for (const o of Array.isArray(data.observations) ? data.observations : []) {
    if (!o || !o.created_at) continue;
    const ep = dayEpoch(String(o.created_at));
    if (ep == null) continue;
    const ymd = ymdFromDayEpoch(ep);
    obsByDate.set(ymd, (obsByDate.get(ymd) || 0) + 1);
  }

  let sparkSVG = "";
  let dailyTableRows = "";

  if (points.length > 0) {
    const width = 540;
    const height = 74;
    const padLeft = 24;
    const padRight = 14;
    const padTop = 8;
    const padBottom = 18;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;

    const { yFor, xForDay, coords, validDays, minDay, maxDay, span } = computePainTrendLayout(
      points,
      { padLeft, padTop, plotW, plotH, locale }
    );

    const bandsSVG = renderSeverityBandRects({
      x: padLeft,
      width: plotW,
      yFor,
      lowCut: 4,
      highCut: 7,
    });

    const yAxisLabels = [10, 7, 4, 1]
      .map(
        (v) =>
          `<text class="ds-spark-axis-text" x="${padLeft - 5}" y="${round1(yFor(v) + 3)}" text-anchor="end">${v}</text>`
      )
      .join("");

    const threshSVG = [4, 7]
      .map((v) => {
        const y = yFor(v);
        return `<line class="ds-spark-thresh" x1="${padLeft}" y1="${y}" x2="${padLeft + plotW}" y2="${y}" />`;
      })
      .join("");

    const axisSVG = `
      <line class="ds-spark-axis" x1="${padLeft}" y1="${padTop}" x2="${padLeft}" y2="${padTop + plotH}" />
      <line class="ds-spark-axis" x1="${padLeft}" y1="${padTop + plotH}" x2="${padLeft + plotW}" y2="${padTop + plotH}" />
    `;

    const whiskersSVG = coords
      .map((c) => {
        if (c.min === c.max) return "";
        return `<line class="ds-spark-whisker" x1="${c.x}" y1="${c.yMax}" x2="${c.x}" y2="${c.yMin}" />`;
      })
      .join("");

    const lineSVG =
      coords.length >= 2
        ? `<polyline class="ds-spark-line" fill="none" points="${coords.map((c) => `${c.x},${c.yAvg}`).join(" ")}" />`
        : "";

    // Find worst day (max desc, avg desc, date desc)
    let worst = coords[0];
    for (const c of coords) {
      if (
        c.max > worst.max ||
        (c.max === worst.max && c.avg > worst.avg) ||
        (c.max === worst.max && c.avg === worst.avg && c.date > worst.date)
      ) {
        worst = c;
      }
    }

    const dotsSVG = coords
      .map((c) => {
        const band = painBand(Math.round(c.avg));
        const tip = `${c.shortDate}: avg ${c.avg.toFixed(1)}, range ${c.min}–${c.max} (${c.painCount} ${c.painCount === 1 ? "reading" : "readings"})`;
        return `<circle class="ds-spark-dot chart-avg-dot--${band}" cx="${c.x}" cy="${c.yAvg}" r="2.4"><title>${escapeHtml(tip)}</title></circle>`;
      })
      .join("");

    const peakLabelText = `Peak ${worst.max} (${worst.shortDate})`;
    const placeLeft = worst.x > padLeft + plotW * 0.65;
    const peakLabelX = placeLeft ? round1(worst.x - 8) : round1(worst.x + 8);
    const peakLabelAnchor = placeLeft ? "end" : "start";
    const peakLabelY = round1(Math.max(padTop + 9, Math.min(padTop + plotH - 4, worst.yMax + 3)));
    const worstTip = `Worst day ${worst.shortDate}: peak ${worst.max}, avg ${worst.avg.toFixed(1)}`;
    const worstSVG = `
      <circle class="ds-spark-worst-ring" cx="${worst.x}" cy="${worst.yMax}" r="5.5" />
      <circle class="ds-spark-worst-dot" cx="${worst.x}" cy="${worst.yMax}" r="3.2"><title>${escapeHtml(worstTip)}</title></circle>
      <text class="ds-spark-peak-label" x="${peakLabelX}" y="${peakLabelY}" text-anchor="${peakLabelAnchor}">${escapeHtml(peakLabelText)}</text>
    `;

    // Partner observation diamond markers along bottom axis
    const obsDiamonds = [];
    if (validDays) {
      const obsDates = Array.from(obsByDate.entries()).sort((a, b) => a[0].localeCompare(b[0]));
      for (const [ymd, cnt] of obsDates) {
        const ep = dayEpoch(ymd);
        if (ep == null) continue;
        if (span > 0 && (ep < minDay || ep > maxDay)) continue;
        if (span === 0 && ep !== minDay) continue;
        const ox = xForDay(ep, 0);
        const oy = round1(padTop + plotH);
        const tip = `${formatUTCShortDate(ymd, locale)}: ${cnt} care partner ${cnt === 1 ? "note" : "notes"}`;
        obsDiamonds.push(
          `<polygon class="ds-obs-diamond" points="${ox},${round1(oy - 3.5)} ${round1(ox + 3.5)},${oy} ${ox},${round1(oy + 3.5)} ${round1(ox - 3.5)},${oy}"><title>${escapeHtml(tip)}</title></polygon>`
        );
      }
    }

    const firstDate = coords[0].shortDate;
    const lastDate = coords[coords.length - 1].shortDate;
    const xDatesSVG =
      coords.length === 1
        ? `<text class="ds-spark-axis-text" x="${coords[0].x}" y="${height - 4}" text-anchor="middle">${escapeHtml(firstDate)}</text>`
        : `<text class="ds-spark-axis-text" x="${padLeft}" y="${height - 4}" text-anchor="start">${escapeHtml(firstDate)}</text>
           <text class="ds-spark-axis-text" x="${padLeft + plotW}" y="${height - 4}" text-anchor="end">${escapeHtml(lastDate)}</text>`;

    const sparkAria = `Pain sparkline across ${coords.length} ${coords.length === 1 ? "day" : "days"} (${firstDate} to ${lastDate}): peak ${worst.max} on ${worst.shortDate}${obsDiamonds.length ? `, ${obsDiamonds.length} days with care partner notes` : ""}.`;

    sparkSVG = `<svg class="ds-sparkline-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeAttr(sparkAria)}">
      ${bandsSVG}
      ${threshSVG}
      ${axisSVG}
      ${yAxisLabels}
      ${whiskersSVG}
      ${lineSVG}
      ${dotsSVG}
      ${worstSVG}
      ${obsDiamonds.join("")}
      ${xDatesSVG}
    </svg>`;

    dailyTableRows = coords
      .slice()
      .reverse()
      .map(
        (c) => `<tr>
          <td>${escapeHtml(c.shortDate)}</td>
          <td>${c.avg.toFixed(1)}</td>
          <td>${c.min}–${c.max}</td>
          <td>${c.painCount}</td>
          <td>${obsByDate.get(c.date) ? `Yes (${obsByDate.get(c.date)})` : "—"}</td>
        </tr>`
      )
      .join("");
  }

  // Severity mix 100% stacked bar SVG (viewBox="0 0 540 22")
  let mixHTML = "";
  if (mix.total > 0) {
    const barW = 540;
    const barH = 14;
    const barY = 4;
    const modPatId = `${prefix}-ds-pat-mod`;
    const sevPatId = `${prefix}-ds-pat-sev`;

    const mildW = round1((mix.mild / mix.total) * barW);
    const modW = round1((mix.moderate / mix.total) * barW);
    const sevW = round1(Math.max(0, barW - mildW - modW));

    const segs = [];
    if (mix.mild > 0) {
      segs.push(
        `<rect class="ds-mix-seg ds-mix-seg--mild" x="0" y="${barY}" width="${mildW}" height="${barH}"><title>${escapeHtml(`Mild (1–3): ${mix.mildPct}% (${mix.mild})`)}</title></rect>`
      );
    }
    if (mix.moderate > 0) {
      segs.push(
        `<rect class="ds-mix-seg ds-mix-seg--mod" x="${mildW}" y="${barY}" width="${modW}" height="${barH}" />`,
        `<rect class="ds-mix-hatch" x="${mildW}" y="${barY}" width="${modW}" height="${barH}" fill="url(#${escapeAttr(modPatId)})"><title>${escapeHtml(`Moderate (4–6): ${mix.moderatePct}% (${mix.moderate})`)}</title></rect>`
      );
    }
    if (mix.severe > 0) {
      const sx = round1(mildW + modW);
      segs.push(
        `<rect class="ds-mix-seg ds-mix-seg--sev" x="${sx}" y="${barY}" width="${sevW}" height="${barH}" />`,
        `<rect class="ds-mix-hatch" x="${sx}" y="${barY}" width="${sevW}" height="${barH}" fill="url(#${escapeAttr(sevPatId)})"><title>${escapeHtml(`Severe (7–10): ${mix.severePct}% (${mix.severe})`)}</title></rect>`
      );
    }

    const mixSummaryText = `Mild ${mix.mildPct}% (${mix.mild}) · Moderate ${mix.moderatePct}% (${mix.moderate}) · Severe ${mix.severePct}% (${mix.severe})`;
    const mixAria = `Severity mix across ${mix.total} pain readings: ${mixSummaryText}.`;

    mixHTML = `
      <svg class="ds-mix-svg" viewBox="0 0 540 22" role="img" aria-label="${escapeAttr(mixAria)}">
        <defs>
          <pattern id="${escapeAttr(modPatId)}" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line class="ds-pat-line" x1="0" y1="0" x2="0" y2="6" />
          </pattern>
          <pattern id="${escapeAttr(sevPatId)}" width="6" height="6" patternUnits="userSpaceOnUse">
            <path class="ds-pat-line ds-pat-line--strong" d="M0 0 L6 6 M6 0 L0 6" />
          </pattern>
        </defs>
        ${segs.join("")}
        <rect class="ds-mix-frame" x="0.5" y="${barY}" width="${barW - 1}" height="${barH}" rx="2" fill="none" />
      </svg>
      <p class="ds-mix-text">${escapeHtml(mixSummaryText)}</p>
    `;
  }

  return `<section class="ds-charts" aria-label="Pain trend and severity mix">
    ${sparkSVG}
    ${mixHTML}
    <button type="button" class="ghost chart-table-toggle no-print" aria-expanded="false" aria-controls="${escapeAttr(tableId)}" data-table-show="Show sparkline &amp; severity table" data-table-hide="Hide sparkline &amp; severity table">Show sparkline &amp; severity table</button>
    <div id="${escapeAttr(tableId)}" class="chart-table-wrap no-print" hidden>
      ${
        mix.total > 0
          ? `<table class="chart-data-table ds-mix-table">
              <caption class="sr-only">Pain severity mix</caption>
              <thead><tr><th scope="col">Severity</th><th scope="col">Share</th><th scope="col">Readings</th></tr></thead>
              <tbody>
                <tr><td>Mild (1–3)</td><td>${mix.mildPct}%</td><td>${mix.mild}</td></tr>
                <tr><td>Moderate (4–6)</td><td>${mix.moderatePct}%</td><td>${mix.moderate}</td></tr>
                <tr><td>Severe (7–10)</td><td>${mix.severePct}%</td><td>${mix.severe}</td></tr>
              </tbody>
            </table>`
          : ""
      }
      ${
        dailyTableRows
          ? `<table class="chart-data-table">
              <caption class="sr-only">Daily pain sparkline data</caption>
              <thead><tr><th scope="col">Date</th><th scope="col">Avg</th><th scope="col">Range</th><th scope="col">Readings</th><th scope="col">Partner note</th></tr></thead>
              <tbody>${dailyTableRows}</tbody>
            </table>`
          : ""
      }
    </div>
  </section>`;
}

/* =========================================================================
 * 2. Pain by tag: with-tag vs without-tag lollipop chart
 * ========================================================================= */

/**
 * Partition tag_pain_stats into qualifying plotted rows (pain_count >= 3 AND
 * without_pain_count >= 3, capped at maxTags) and low-sample rows.
 */
export function prepareTagPainStats(tagPainStats, opts = {}) {
  const labelForTag = opts.labelForTag || ((k) => k);
  const maxTags = Number(opts.maxTags ?? 10);
  const minSample = Number(opts.minSample ?? 3);

  const all = (Array.isArray(tagPainStats) ? tagPainStats : [])
    .filter((s) => s && s.key)
    .map((s) => {
      const painCount = Number(s.pain_count ?? 0);
      const withoutPainCount = Number(s.without_pain_count ?? 0);
      const avgPain = s.avg_pain != null && Number.isFinite(Number(s.avg_pain)) ? Number(s.avg_pain) : null;
      const avgWithout =
        s.avg_pain_without != null && Number.isFinite(Number(s.avg_pain_without))
          ? Number(s.avg_pain_without)
          : null;
      const delta =
        s.delta != null && Number.isFinite(Number(s.delta))
          ? Number(s.delta)
          : avgPain != null && avgWithout != null
            ? avgPain - avgWithout
            : null;
      const qualifies =
        painCount >= minSample && withoutPainCount >= minSample && avgPain != null && avgWithout != null;
      return {
        key: String(s.key),
        label: String(labelForTag(String(s.key)) || s.key),
        count: Number(s.count ?? 0),
        painCount,
        withoutPainCount,
        avgPain,
        avgWithout,
        delta,
        qualifies,
      };
    });

  const qualifying = all
    .filter((s) => s.qualifies)
    .sort(
      (a, b) =>
        b.avgPain - a.avgPain ||
        Math.abs(b.delta || 0) - Math.abs(a.delta || 0) ||
        b.painCount - a.painCount ||
        a.key.localeCompare(b.key)
    );

  const plotted = qualifying.slice(0, maxTags);
  const omittedLowSample = all.filter((s) => !s.qualifies);
  const extraQualifying = Math.max(0, qualifying.length - plotted.length);

  return { plotted, omittedLowSample, extraQualifying, all };
}

/**
 * Render horizontal diverging dumbbell/lollipop chart comparing average pain
 * on entries WITH vs WITHOUT each tag. Hidden when no tag qualifies or pain_count < 3.
 */
export function renderTagPainLollipopChart(tagPainStats, opts = {}) {
  const painCount = Number(opts.painCount ?? 0);
  if (painCount < 3) return "";

  const { plotted, omittedLowSample, extraQualifying, all } = prepareTagPainStats(tagPainStats, opts);
  if (!plotted.length) return "";

  const overallAvg = Number(opts.overallAvgPain ?? 0);
  const hasOverallAvg = Number.isFinite(overallAvg) && overallAvg > 0;
  const tableId = opts.tableId || "tag-pain-table";

  const width = 360;
  const padLeft = 14;
  const padRight = 14;
  const plotW = width - padLeft - padRight;
  const padTop = 24;
  const rowH = 34;
  const padBottom = 24;
  const height = padTop + plotted.length * rowH + padBottom;

  // Map 1..10 onto [padLeft, padLeft + plotW]
  const xFor = (v) => round1(padLeft + ((Math.max(1, Math.min(10, v)) - 1) / 9) * plotW);

  const axisBottomY = padTop + plotted.length * rowH;

  // Vertical scale gridlines at 1, 4, 7, 10
  const gridSVG = [1, 4, 7, 10]
    .map((v) => {
      const x = xFor(v);
      return `<line class="chart-grid" x1="${x}" y1="${padTop}" x2="${x}" y2="${axisBottomY}" />
        <text class="chart-axis-text" x="${x}" y="${height - 6}" text-anchor="middle">${v}</text>`;
    })
    .join("");

  // Dashed vertical overall-average line
  let overallSVG = "";
  if (hasOverallAvg) {
    const xAvg = xFor(overallAvg);
    const labelX = round1(Math.max(padLeft + 36, Math.min(width - padRight - 36, xAvg)));
    overallSVG = `
      <line class="lollipop-overall-line" x1="${xAvg}" y1="${padTop - 4}" x2="${xAvg}" y2="${axisBottomY}" />
      <text class="lollipop-overall-label" x="${labelX}" y="13" text-anchor="middle">Overall avg ${overallAvg.toFixed(1)}</text>
    `;
  }

  const rowsSVG = plotted
    .map((item, idx) => {
      const top = padTop + idx * rowH;
      const yLabel = round1(top + 11);
      const yTrack = round1(top + 23);
      const xWith = xFor(item.avgPain);
      const xWithout = xFor(item.avgWithout);
      const band = painBand(Math.round(item.avgPain));
      const d = item.delta ?? 0;
      const deltaClass = d > 0.05 ? "up" : d < -0.05 ? "down" : "flat";
      const deltaStr = formatSigned(d, 1);
      const statText = `${item.avgPain.toFixed(1)} vs ${item.avgWithout.toFixed(1)} (${deltaStr}, n=${item.painCount})`;
      const tip = `${item.label}: avg ${item.avgPain.toFixed(1)} with tag (n=${item.painCount}) vs ${item.avgWithout.toFixed(1)} without (n=${item.withoutPainCount}), difference ${deltaStr}`;

      return `<g class="lollipop-row">
        <title>${escapeHtml(tip)}</title>
        <text class="lollipop-tag-label" x="${padLeft}" y="${yLabel}" text-anchor="start">${escapeHtml(truncateLabel(item.label, 22))}</text>
        <text class="lollipop-stat-label" x="${width - padRight}" y="${yLabel}" text-anchor="end">${escapeHtml(statText)}</text>
        <line class="lollipop-track" x1="${padLeft}" y1="${yTrack}" x2="${width - padRight}" y2="${yTrack}" />
        <line class="lollipop-delta lollipop-delta--${deltaClass}" x1="${xWithout}" y1="${yTrack}" x2="${xWith}" y2="${yTrack}" />
        <circle class="lollipop-without" cx="${xWithout}" cy="${yTrack}" r="3.6" />
        <circle class="lollipop-with chart-avg-dot--${band}" cx="${xWith}" cy="${yTrack}" r="4.6" />
      </g>`;
    })
    .join("");

  const topItem = plotted[0];
  const ariaLabel = `Pain by tag comparison for ${plotted.length} ${plotted.length === 1 ? "tag" : "tags"} on a 1 to 10 scale. Highest average pain with tag: ${topItem.label} at ${topItem.avgPain.toFixed(1)} vs ${topItem.avgWithout.toFixed(1)} without (${formatSigned(topItem.delta || 0, 1)}, n=${topItem.painCount}).`;

  const omittedNoteBits = [];
  if (omittedLowSample.length > 0) {
    omittedNoteBits.push(
      `${omittedLowSample.length} low-sample ${omittedLowSample.length === 1 ? "tag" : "tags"} (< 3 readings with or without) omitted from chart`
    );
  }
  if (extraQualifying > 0) {
    omittedNoteBits.push(`${extraQualifying} more qualifying ${extraQualifying === 1 ? "tag" : "tags"} shown in table`);
  }
  const omittedHTML = omittedNoteBits.length
    ? `<p class="chart-note">${escapeHtml(omittedNoteBits.join("; "))} — see table for all tags.</p>`
    : "";

  const tableRows = all
    .map((item) => {
      const withStr = item.avgPain != null ? item.avgPain.toFixed(1) : "—";
      const withoutStr = item.avgWithout != null ? item.avgWithout.toFixed(1) : "—";
      const deltaStr = item.delta != null ? formatSigned(item.delta, 1) : "—";
      const note = item.qualifies ? "" : " (low n)";
      return `<tr>
        <td>${escapeHtml(item.label)}${escapeHtml(note)}</td>
        <td>${withStr}</td>
        <td>${withoutStr}</td>
        <td>${deltaStr}</td>
        <td>${item.painCount}</td>
        <td>${item.withoutPainCount}</td>
      </tr>`;
    })
    .join("");

  return `<div class="tag-pain-wrap">
    <h4 class="chart-subheading">Pain by tag</h4>
    <svg class="tag-pain-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeAttr(ariaLabel)}">
      ${gridSVG}
      <line class="chart-axis" x1="${padLeft}" y1="${axisBottomY}" x2="${width - padRight}" y2="${axisBottomY}" />
      ${overallSVG}
      ${rowsSVG}
    </svg>
    <div class="chart-legend" aria-hidden="true">
      <span class="chart-legend-item"><span class="chart-legend-dot"></span>With tag</span>
      <span class="chart-legend-item"><span class="chart-legend-open-dot"></span>Without tag</span>
      <span class="chart-legend-item"><span class="chart-legend-dash"></span>Overall avg</span>
    </div>
    <p class="chart-caption">Average pain on entries with vs. without each tag (association only, not cause and effect).</p>
    ${omittedHTML}
    <button type="button" class="ghost chart-table-toggle no-print" aria-expanded="false" aria-controls="${escapeAttr(tableId)}" data-table-show="Show all tags pain table" data-table-hide="Hide all tags pain table">Show all tags pain table</button>
    <div id="${escapeAttr(tableId)}" class="chart-table-wrap no-print" hidden>
      <table class="chart-data-table">
        <caption class="sr-only">Average pain with versus without each tag</caption>
        <thead>
          <tr><th scope="col">Tag</th><th scope="col">With</th><th scope="col">Without</th><th scope="col">Diff</th><th scope="col">With n</th><th scope="col">No-tag n</th></tr>
        </thead>
        <tbody>${tableRows}</tbody>
      </table>
    </div>
  </div>`;
}

/* =========================================================================
 * 3. Time-of-day & day-of-week pain patterns
 * ========================================================================= */

const TIME_BLOCKS = [
  { key: "morning", label: "Morning", range: "5a–12p" },
  { key: "afternoon", label: "Afternoon", range: "12p–5p" },
  { key: "evening", label: "Evening", range: "5p–10p" },
  { key: "night", label: "Night", range: "10p–5a" },
];

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function timeBlockIndex(hour) {
  if (hour >= 5 && hour < 12) return 0;
  if (hour >= 12 && hour < 17) return 1;
  if (hour >= 17 && hour < 22) return 2;
  return 3;
}

function finalizeBucket(meta, acc) {
  const count = acc.count;
  const avg = count > 0 ? acc.sum / count : null;
  return {
    ...meta,
    count,
    avg,
    min: count > 0 ? acc.min : null,
    max: count > 0 ? acc.max : null,
    lowSample: count > 0 && count < 3,
  };
}

/**
 * Bucket pain readings (1..10) into 4 local-time blocks (Morning/Afternoon/Evening/Night).
 */
export function computeTimeOfDayStats(trend) {
  const accs = TIME_BLOCKS.map(() => ({ count: 0, sum: 0, min: 10, max: 0 }));
  let totalPain = 0;

  for (const row of Array.isArray(trend) ? trend : []) {
    if (!row || !row.created_at) continue;
    const pain = Number(row.pain_level ?? 0);
    if (!Number.isFinite(pain) || pain < 1 || pain > 10) continue;
    const d = new Date(row.created_at);
    if (Number.isNaN(d.getTime())) continue;
    const idx = timeBlockIndex(d.getHours());
    const a = accs[idx];
    a.count++;
    a.sum += pain;
    if (pain < a.min) a.min = pain;
    if (pain > a.max) a.max = pain;
    totalPain++;
  }

  return {
    totalPain,
    buckets: TIME_BLOCKS.map((meta, i) => finalizeBucket(meta, accs[i])),
  };
}

/**
 * Bucket pain readings (1..10) into Mon–Sun using browser-local getDay(),
 * plus weekday vs weekend averages.
 */
export function computeDayOfWeekStats(trend) {
  const accs = DAY_NAMES.map(() => ({ count: 0, sum: 0, min: 10, max: 0 }));
  let totalPain = 0;
  let weekdayCount = 0;
  let weekdaySum = 0;
  let weekendCount = 0;
  let weekendSum = 0;

  for (const row of Array.isArray(trend) ? trend : []) {
    if (!row || !row.created_at) continue;
    const pain = Number(row.pain_level ?? 0);
    if (!Number.isFinite(pain) || pain < 1 || pain > 10) continue;
    const d = new Date(row.created_at);
    if (Number.isNaN(d.getTime())) continue;
    const monIdx = (d.getDay() + 6) % 7; // 0=Mon .. 6=Sun
    const a = accs[monIdx];
    a.count++;
    a.sum += pain;
    if (pain < a.min) a.min = pain;
    if (pain > a.max) a.max = pain;
    totalPain++;
    if (monIdx < 5) {
      weekdayCount++;
      weekdaySum += pain;
    } else {
      weekendCount++;
      weekendSum += pain;
    }
  }

  const weekdayAvg = weekdayCount > 0 ? weekdaySum / weekdayCount : null;
  const weekendAvg = weekendCount > 0 ? weekendSum / weekendCount : null;
  return {
    totalPain,
    buckets: DAY_NAMES.map((label, i) => finalizeBucket({ key: label.toLowerCase(), label }, accs[i])),
    weekdayCount,
    weekdayAvg,
    weekendCount,
    weekendAvg,
    hasWeekdayComparison: weekdayCount >= 3 && weekendCount >= 3,
  };
}

function renderBucketBarSVG(buckets, { ariaLabel, showSubRange = false }) {
  const width = 360;
  const height = showSubRange ? 162 : 148;
  const padLeft = 26;
  const padRight = 10;
  const padTop = 18;
  const padBottom = showSubRange ? 44 : 32;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const baseY = padTop + plotH;

  const yFor = (v) => round1(padTop + plotH * (1 - Math.max(0, Math.min(10, v)) / 10));

  const gridSVG = [1, 4, 7, 10]
    .map((v) => {
      const y = yFor(v);
      return `<line class="chart-grid" x1="${padLeft}" y1="${y}" x2="${padLeft + plotW}" y2="${y}" />
        <text class="chart-axis-text" x="${padLeft - 5}" y="${round1(y + 3)}" text-anchor="end">${v}</text>`;
    })
    .join("");

  const slotW = plotW / buckets.length;
  const barW = round1(Math.min(44, slotW * 0.56));

  const colsSVG = buckets
    .map((b, i) => {
      const cx = round1(padLeft + slotW * (i + 0.5));
      const bx = round1(cx - barW / 2);
      const dimClass = b.lowSample ? " timing-bar--dim" : "";
      let barSVG = "";
      let valText = "—";
      let valY = round1(baseY - 6);
      let whiskerSVG = "";
      let tip = `${b.label}${b.range ? ` (${b.range})` : ""}: no pain readings (n=0)`;

      if (b.count > 0 && b.avg != null) {
        const topY = yFor(b.avg);
        const h = round1(Math.max(3, baseY - topY));
        const band = painBand(Math.round(b.avg));
        barSVG = `<rect class="timing-bar timing-bar--${band}${dimClass}" x="${bx}" y="${topY}" width="${barW}" height="${h}" rx="3" />`;
        valText = b.avg.toFixed(1);
        const whiskerTop = b.count >= 2 && b.max != null ? yFor(b.max) : topY;
        valY = round1(Math.max(12, Math.min(topY, whiskerTop) - 4));
        if (b.count >= 2 && b.min != null && b.max != null && b.min !== b.max) {
          const yMin = yFor(b.min);
          const yMax = yFor(b.max);
          whiskerSVG = `
            <line class="timing-whisker${dimClass}" x1="${cx}" y1="${yMax}" x2="${cx}" y2="${yMin}" />
            <line class="timing-whisker-cap${dimClass}" x1="${round1(cx - 4)}" y1="${yMax}" x2="${round1(cx + 4)}" y2="${yMax}" />
            <line class="timing-whisker-cap${dimClass}" x1="${round1(cx - 4)}" y1="${yMin}" x2="${round1(cx + 4)}" y2="${yMin}" />
          `;
        }
        tip = `${b.label}${b.range ? ` (${b.range})` : ""}: avg ${b.avg.toFixed(1)}, range ${b.min}–${b.max}, n=${b.count}${b.lowSample ? " (fewer than 3 readings)" : ""}`;
      }

      const labelY = round1(baseY + 13);
      const subY = showSubRange ? round1(baseY + 25) : null;
      const nY = showSubRange ? round1(baseY + 37) : round1(baseY + 25);

      return `<g class="timing-col">
        <title>${escapeHtml(tip)}</title>
        ${barSVG}
        ${whiskerSVG}
        <text class="timing-val-text${b.count === 0 ? " timing-val-text--empty" : ""}" x="${cx}" y="${valY}" text-anchor="middle">${escapeHtml(valText)}</text>
        <text class="timing-cat-text" x="${cx}" y="${labelY}" text-anchor="middle">${escapeHtml(b.label)}</text>
        ${showSubRange && b.range ? `<text class="timing-sub-text" x="${cx}" y="${subY}" text-anchor="middle">${escapeHtml(b.range)}</text>` : ""}
        <text class="timing-n-text" x="${cx}" y="${nY}" text-anchor="middle">n=${b.count}</text>
      </g>`;
    })
    .join("");

  return `<svg class="timing-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeAttr(ariaLabel)}">
    ${gridSVG}
    <line class="chart-axis" x1="${padLeft}" y1="${padTop}" x2="${padLeft}" y2="${baseY}" />
    <line class="chart-axis" x1="${padLeft}" y1="${baseY}" x2="${padLeft + plotW}" y2="${baseY}" />
    ${colsSVG}
  </svg>`;
}

/**
 * Render Time-of-day (4 blocks) and Day-of-week (Mon-Sun) pain pattern charts
 * with toggleable 4-row and 7-row data tables. Hidden when pain_count < 5.
 */
export function renderTimingPatternsChart(trend, opts = {}) {
  const tod = computeTimeOfDayStats(trend);
  const effectivePainCount = opts.painCount != null ? Number(opts.painCount) : tod.totalPain;
  if (effectivePainCount < 5 || tod.totalPain < 5) return "";

  const dow = computeDayOfWeekStats(trend);
  const prefix = safeId(opts.idPrefix || "clin");
  const todTableId = `${prefix}-tod-table`;
  const dowTableId = `${prefix}-dow-table`;

  const todSummary = tod.buckets
    .filter((b) => b.count > 0)
    .map((b) => `${b.label} ${b.avg.toFixed(1)} (n=${b.count})`)
    .join(", ");
  const todAria = `Average pain by time of day across ${tod.totalPain} readings: ${todSummary}.`;

  const dowSummary = dow.buckets
    .filter((b) => b.count > 0)
    .map((b) => `${b.label} ${b.avg.toFixed(1)} (n=${b.count})`)
    .join(", ");
  const dowAria = `Average pain by day of week across ${dow.totalPain} readings: ${dowSummary}.`;

  let weekdayHTML = "";
  if (dow.hasWeekdayComparison) {
    const diff = dow.weekendAvg - dow.weekdayAvg;
    const arrow = diff > 0.05 ? "↑" : diff < -0.05 ? "↓" : "→";
    const diffLabel =
      Math.abs(diff) < 0.05 ? "Same on weekends" : `${arrow} ${Math.abs(diff).toFixed(1)} on weekends`;
    weekdayHTML = `<p class="timing-compare">Weekdays avg <strong>${dow.weekdayAvg.toFixed(1)}</strong> (n=${dow.weekdayCount}) vs. Weekends avg <strong>${dow.weekendAvg.toFixed(1)}</strong> (n=${dow.weekendCount}) · ${escapeHtml(diffLabel)}</p>`;
  }

  const todRows = tod.buckets
    .map(
      (b) => `<tr>
        <td>${escapeHtml(b.label)} (${escapeHtml(b.range)})</td>
        <td>${b.avg != null ? b.avg.toFixed(1) : "—"}</td>
        <td>${b.min != null ? `${b.min}–${b.max}` : "—"}</td>
        <td>${b.count}${b.lowSample ? " (low n)" : ""}</td>
      </tr>`
    )
    .join("");

  const dowRows = dow.buckets
    .map(
      (b) => `<tr>
        <td>${escapeHtml(b.label)}</td>
        <td>${b.avg != null ? b.avg.toFixed(1) : "—"}</td>
        <td>${b.min != null ? `${b.min}–${b.max}` : "—"}</td>
        <td>${b.count}${b.lowSample ? " (low n)" : ""}</td>
      </tr>`
    )
    .join("");

  return `<div class="timing-patterns-wrap">
    <div class="timing-block">
      <h4 class="chart-subheading">Time of day</h4>
      ${renderBucketBarSVG(tod.buckets, { ariaLabel: todAria, showSubRange: true })}
      <button type="button" class="ghost chart-table-toggle no-print" aria-expanded="false" aria-controls="${escapeAttr(todTableId)}" data-table-show="Show time-of-day table" data-table-hide="Hide time-of-day table">Show time-of-day table</button>
      <div id="${escapeAttr(todTableId)}" class="chart-table-wrap no-print" hidden>
        <table class="chart-data-table">
          <caption class="sr-only">Average pain by time of day</caption>
          <thead><tr><th scope="col">Time block</th><th scope="col">Avg</th><th scope="col">Range</th><th scope="col">Readings</th></tr></thead>
          <tbody>${todRows}</tbody>
        </table>
      </div>
    </div>

    <div class="timing-block">
      <h4 class="chart-subheading">Day of week</h4>
      ${renderBucketBarSVG(dow.buckets, { ariaLabel: dowAria, showSubRange: false })}
      ${weekdayHTML}
      <button type="button" class="ghost chart-table-toggle no-print" aria-expanded="false" aria-controls="${escapeAttr(dowTableId)}" data-table-show="Show day-of-week table" data-table-hide="Hide day-of-week table">Show day-of-week table</button>
      <div id="${escapeAttr(dowTableId)}" class="chart-table-wrap no-print" hidden>
        <table class="chart-data-table">
          <caption class="sr-only">Average pain by day of week</caption>
          <thead><tr><th scope="col">Day</th><th scope="col">Avg</th><th scope="col">Range</th><th scope="col">Readings</th></tr></thead>
          <tbody>${dowRows}</tbody>
        </table>
      </div>
    </div>

    <p class="chart-note">Uses your device's local time. Faded bars have fewer than 3 readings.</p>
  </div>`;
}

/* =========================================================================
 * 4. Daily severity calendar grid & flare-streak summary
 * ========================================================================= */

const MAX_CALENDAR_WEEKS = 16;

/**
 * Compute full-period day counts (Good / Moderate / Flare / Check-in), longest
 * consecutive flare streak (UTC calendar days with max pain >= 7), and the
 * 7-row (Mon-Sun) x N-week grid capped at the latest 16 weeks.
 */
export function computeDailyCalendarStats(daily, opts = {}) {
  const rows = (Array.isArray(daily) ? daily : [])
    .filter((d) => d && d.date && Number(d.count ?? 0) > 0)
    .map((d) => {
      const ep = dayEpoch(String(d.date));
      const count = Number(d.count ?? 0);
      const painCount = Number(d.pain_count ?? 0);
      const maxPain = painCount > 0 && d.max_pain != null ? Number(d.max_pain) : null;
      const avgPain = painCount > 0 && d.avg_pain != null ? Number(d.avg_pain) : null;
      const minPain = painCount > 0 && d.min_pain != null ? Number(d.min_pain) : null;
      let category = "checkin";
      if (maxPain != null) {
        if (maxPain >= 7) category = "flare";
        else if (maxPain >= 4) category = "moderate";
        else category = "good";
      }
      return {
        date: ep != null ? ymdFromDayEpoch(ep) : String(d.date),
        day: ep,
        count,
        painCount,
        maxPain,
        avgPain,
        minPain,
        category,
      };
    })
    .filter((d) => d.day != null)
    .sort((a, b) => a.day - b.day);

  if (!rows.length) {
    return null;
  }

  let goodDays = 0;
  let moderateDays = 0;
  let flareDays = 0;
  let checkinDays = 0;
  const flareEpochs = [];
  const byDay = new Map();

  for (const r of rows) {
    byDay.set(r.day, r);
    if (r.category === "good") goodDays++;
    else if (r.category === "moderate") moderateDays++;
    else if (r.category === "flare") {
      flareDays++;
      flareEpochs.push(r.day);
    } else {
      checkinDays++;
    }
  }

  let longestFlareStreak = 0;
  let currentStreak = 0;
  for (let i = 0; i < flareEpochs.length; i++) {
    if (i === 0 || flareEpochs[i] === flareEpochs[i - 1] + 1) {
      currentStreak++;
    } else {
      currentStreak = 1;
    }
    if (currentStreak > longestFlareStreak) longestFlareStreak = currentStreak;
  }

  const sinceDay = opts.since ? dayEpoch(String(opts.since)) : null;
  const untilDay = opts.until ? dayEpoch(String(opts.until)) : null;
  const firstLoggedDay = rows[0].day;
  const lastLoggedDay = rows[rows.length - 1].day;

  const periodStart = sinceDay != null ? Math.min(sinceDay, firstLoggedDay) : firstLoggedDay;
  const periodEnd = untilDay != null ? Math.max(untilDay, lastLoggedDay) : lastLoggedDay;
  const totalPeriodDays = Math.max(1, periodEnd - periodStart + 1);
  const unloggedDays = Math.max(0, totalPeriodDays - rows.length);

  const endSunday = periodEnd + (6 - utcDayOfWeekMon0(periodEnd));
  const fullStartMonday = periodStart - utcDayOfWeekMon0(periodStart);
  const fullWeeks = Math.round((endSunday - fullStartMonday + 1) / 7);

  const truncatedTo16Weeks = fullWeeks > MAX_CALENDAR_WEEKS;
  const numWeeks = truncatedTo16Weeks ? MAX_CALENDAR_WEEKS : Math.max(1, fullWeeks);
  const gridStartMonday = endSunday - numWeeks * 7 + 1;

  return {
    rows,
    byDay,
    goodDays,
    moderateDays,
    flareDays,
    checkinDays,
    longestFlareStreak,
    unloggedDays,
    totalPeriodDays,
    periodStart,
    periodEnd,
    gridStartMonday,
    endSunday,
    numWeeks,
    truncatedTo16Weeks,
  };
}

/**
 * Render the Daily severity calendar grid (7 rows Mon-Sun x up to 16 weeks)
 * and full-period flare-streak day-count strip. Works for pain-0 check-in users too.
 */
export function renderDailyCalendarGrid(daily, opts = {}) {
  const stats = computeDailyCalendarStats(daily, opts);
  if (!stats) return "";

  const locale = opts.locale || "en-US";
  const prefix = safeId(opts.idPrefix || "clin");
  const tableId = opts.tableId || `${prefix}-calendar-table`;
  const flarePatId = `${prefix}-cal-flare-hatch`;

  const width = 360;
  const padLeft = 22;
  const padRight = 8;
  const padTop = 18;
  const padBottom = 6;
  const availW = width - padLeft - padRight;

  // Keep cell dimensions crisp for 1..16 weeks
  const gap = 3;
  const rawCell = Math.floor((availW - gap * (stats.numWeeks - 1)) / stats.numWeeks);
  const cellSize = Math.max(10, Math.min(20, rawCell));
  const step = cellSize + gap;
  const gridH = 7 * cellSize + 6 * gap;
  const height = padTop + gridH + padBottom;

  // Row labels (Mon..Sun)
  const dayLetters = ["M", "T", "W", "T", "F", "S", "S"];
  const rowLabelsSVG = dayLetters
    .map((ch, rowIdx) => {
      const cy = round1(padTop + rowIdx * step + cellSize * 0.72);
      return `<text class="cal-axis-text" x="${padLeft - 6}" y="${cy}" text-anchor="end">${ch}</text>`;
    })
    .join("");

  // Month labels along top & cells
  const monthLabels = [];
  let lastMonthKey = "";
  let lastMonthX = -999;
  const cells = [];

  for (let col = 0; col < stats.numWeeks; col++) {
    const colStartDay = stats.gridStartMonday + col * 7;
    const x = round1(padLeft + col * step);

    // Determine month label from first in-period day of this column (or Monday)
    let monthRefDay = colStartDay;
    for (let r = 0; r < 7; r++) {
      const dEp = colStartDay + r;
      if (dEp >= stats.periodStart && dEp <= stats.periodEnd) {
        monthRefDay = dEp;
        break;
      }
    }
    const ymdRef = ymdFromDayEpoch(monthRefDay);
    const mKey = ymdRef.slice(0, 7);
    if (mKey !== lastMonthKey && x - lastMonthX >= 26) {
      monthLabels.push(
        `<text class="cal-month-text" x="${x}" y="12" text-anchor="start">${escapeHtml(utcMonthShort(monthRefDay, locale))}</text>`
      );
      lastMonthKey = mKey;
      lastMonthX = x;
    }

    for (let row = 0; row < 7; row++) {
      const dayEp = colStartDay + row;
      if (dayEp < stats.periodStart || dayEp > stats.periodEnd) continue;

      const y = round1(padTop + row * step);
      const ymd = ymdFromDayEpoch(dayEp);
      const shortDate = formatUTCShortDate(ymd, locale);
      const entry = stats.byDay.get(dayEp);

      if (!entry) {
        const tip = `${shortDate}: Not logged`;
        cells.push(
          `<rect class="cal-cell cal-cell--empty" x="${x}" y="${y}" width="${cellSize}" height="${cellSize}" rx="2.5"><title>${escapeHtml(tip)}</title></rect>`
        );
        continue;
      }

      const entryWord = entry.count === 1 ? "entry" : "entries";
      if (entry.category === "checkin") {
        const tip = `${shortDate}: Check-in (non-pain), ${entry.count} ${entryWord}`;
        const cx = round1(x + cellSize / 2);
        const cy = round1(y + cellSize / 2);
        const r = round1(Math.max(2.5, cellSize * 0.27));
        cells.push(`<g>
          <title>${escapeHtml(tip)}</title>
          <rect class="cal-cell cal-cell--checkin" x="${x}" y="${y}" width="${cellSize}" height="${cellSize}" rx="2.5" />
          <circle class="cal-cell-ring" cx="${cx}" cy="${cy}" r="${r}" fill="none" />
        </g>`);
      } else if (entry.category === "flare") {
        const tip = `${shortDate}: Peak ${entry.maxPain}, avg ${entry.avgPain.toFixed(1)}, ${entry.count} ${entryWord}`;
        cells.push(`<g>
          <title>${escapeHtml(tip)}</title>
          <rect class="cal-cell cal-cell--high" x="${x}" y="${y}" width="${cellSize}" height="${cellSize}" rx="2.5" />
          <rect class="cal-cell-hatch" x="${x}" y="${y}" width="${cellSize}" height="${cellSize}" rx="2.5" fill="url(#${escapeAttr(flarePatId)})" />
        </g>`);
      } else if (entry.category === "moderate") {
        const tip = `${shortDate}: Peak ${entry.maxPain}, avg ${entry.avgPain.toFixed(1)}, ${entry.count} ${entryWord}`;
        const cx = round1(x + cellSize / 2);
        const cy = round1(y + cellSize / 2);
        cells.push(`<g>
          <title>${escapeHtml(tip)}</title>
          <rect class="cal-cell cal-cell--mid" x="${x}" y="${y}" width="${cellSize}" height="${cellSize}" rx="2.5" />
          <circle class="cal-cell-mid-dot" cx="${cx}" cy="${cy}" r="1.8" />
        </g>`);
      } else {
        const tip = `${shortDate}: Peak ${entry.maxPain}, avg ${entry.avgPain.toFixed(1)}, ${entry.count} ${entryWord}`;
        cells.push(
          `<rect class="cal-cell cal-cell--low" x="${x}" y="${y}" width="${cellSize}" height="${cellSize}" rx="2.5"><title>${escapeHtml(tip)}</title></rect>`
        );
      }
    }
  }

  const ariaLabel = `Daily peak pain calendar across ${stats.totalPeriodDays} days: ${stats.goodDays} good days, ${stats.moderateDays} moderate days, ${stats.flareDays} flare days, longest flare streak ${stats.longestFlareStreak} ${stats.longestFlareStreak === 1 ? "day" : "days"}, ${stats.checkinDays} non-pain check-in days, ${stats.unloggedDays} not logged.`;

  const catLabels = {
    good: "Good (1–3)",
    moderate: "Moderate (4–6)",
    flare: "Flare (7–10)",
    checkin: "Check-in",
  };

  const tableRows = stats.rows
    .slice()
    .reverse()
    .map(
      (r) => `<tr>
        <td>${escapeHtml(formatUTCShortDate(r.date, locale))}</td>
        <td>${escapeHtml(catLabels[r.category])}</td>
        <td>${r.maxPain != null ? r.maxPain : "—"}</td>
        <td>${r.avgPain != null ? r.avgPain.toFixed(1) : "—"}</td>
        <td>${r.count}</td>
      </tr>`
    )
    .join("");

  const truncationCaption = stats.truncatedTo16Weeks
    ? `<p class="chart-note">Grid shows last 16 weeks; counts &amp; table cover full period</p>`
    : "";

  return `<div class="cal-grid-wrap">
    <div class="cal-stats-strip" role="region" aria-label="Day counts and flare streak">
      <div class="cal-stat cal-stat--low"><span>Good (1–3)</span><strong>${stats.goodDays}</strong></div>
      <div class="cal-stat cal-stat--mid"><span>Moderate (4–6)</span><strong>${stats.moderateDays}</strong></div>
      <div class="cal-stat cal-stat--high"><span>Flare (7–10)</span><strong>${stats.flareDays}</strong></div>
      <div class="cal-stat"><span>Flare streak</span><strong>${stats.longestFlareStreak}d</strong></div>
      <div class="cal-stat cal-stat--checkin"><span>Check-in</span><strong>${stats.checkinDays}</strong></div>
    </div>
    <svg class="cal-grid-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeAttr(ariaLabel)}">
      <defs>
        <pattern id="${escapeAttr(flarePatId)}" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line class="cal-pat-line" x1="0" y1="0" x2="0" y2="5" />
        </pattern>
      </defs>
      ${monthLabels.join("")}
      ${rowLabelsSVG}
      ${cells.join("")}
    </svg>
    ${truncationCaption}
    <div class="chart-legend cal-legend" aria-hidden="true">
      <span class="chart-legend-item"><span class="cal-swatch cal-swatch--low"></span>Mild (1–3)</span>
      <span class="chart-legend-item"><span class="cal-swatch cal-swatch--mid"></span>Moderate (4–6)</span>
      <span class="chart-legend-item"><span class="cal-swatch cal-swatch--high"></span>Flare (7–10)</span>
      <span class="chart-legend-item"><span class="cal-swatch cal-swatch--checkin"></span>Check-in</span>
      <span class="chart-legend-item"><span class="cal-swatch cal-swatch--empty"></span>Not logged</span>
    </div>
    <button type="button" class="ghost chart-table-toggle no-print" aria-expanded="false" aria-controls="${escapeAttr(tableId)}" data-table-show="Show calendar day table" data-table-hide="Hide calendar day table">Show calendar day table</button>
    <div id="${escapeAttr(tableId)}" class="chart-table-wrap no-print" hidden>
      <p class="chart-note">Logged days: ${stats.rows.length} · Not logged: ${stats.unloggedDays} ${stats.unloggedDays === 1 ? "day" : "days"}</p>
      <table class="chart-data-table">
        <caption class="sr-only">Daily peak pain and check-in summary</caption>
        <thead>
          <tr><th scope="col">Date</th><th scope="col">Status</th><th scope="col">Peak</th><th scope="col">Avg</th><th scope="col">Entries</th></tr>
        </thead>
        <tbody>${tableRows}</tbody>
      </table>
    </div>
  </div>`;
}

/* =========================================================================
 * 5. This period vs prior period comparison
 * ========================================================================= */

/**
 * Compute current vs prior period deltas. Returns null when prior period has
 * fewer than 3 pain readings or current period has no pain readings.
 */
export function computePeriodComparison(summary) {
  const data = summary || {};
  const prev = data.previous_period;
  const curPainCount = Number(data.pain_count ?? 0);
  if (!prev || Number(prev.pain_count ?? 0) < 3 || curPainCount < 1) {
    return null;
  }

  const prevPainCount = Number(prev.pain_count);
  const curAvg = Number(data.avg_pain ?? 0);
  const prevAvg = Number(prev.avg_pain ?? 0);
  const curMin = Number(data.min_pain ?? curAvg);
  const curMax = Number(data.max_pain ?? curAvg);
  const prevMin = Number(prev.min_pain ?? prevAvg);
  const prevMax = Number(prev.max_pain ?? prevAvg);

  let curSevere = 0;
  if (Array.isArray(data.pain_histogram) && data.pain_histogram.length >= 11) {
    for (let i = 7; i <= 10; i++) curSevere += Number(data.pain_histogram[i] || 0);
  } else if (Array.isArray(data.trend)) {
    for (const r of data.trend) {
      if (Number(r?.pain_level ?? 0) >= 7) curSevere++;
    }
  }
  const prevSevere = Number(prev.severe_count ?? 0);

  const curSeverePct = Math.round((curSevere / curPainCount) * 100);
  const prevSeverePct = Math.round((prevSevere / prevPainCount) * 100);

  return {
    current: {
      since: data.since || "",
      until: data.until || "",
      count: Number(data.count ?? curPainCount),
      painCount: curPainCount,
      avg: curAvg,
      min: curMin,
      max: curMax,
      severeCount: curSevere,
      severePct: curSeverePct,
      entriesPerWeek: Number(data.entries_per_week ?? 0),
    },
    previous: {
      since: prev.since || "",
      until: prev.until || "",
      count: Number(prev.count ?? prevPainCount),
      painCount: prevPainCount,
      avg: prevAvg,
      min: prevMin,
      max: prevMax,
      severeCount: prevSevere,
      severePct: prevSeverePct,
      entriesPerWeek: Number(prev.entries_per_week ?? 0),
    },
    avgDiff: curAvg - prevAvg,
    severePctDiff: curSeverePct - prevSeverePct,
    painCountDiff: curPainCount - prevPainCount,
  };
}

/**
 * Compact one-line delta annotation for the Doctor sheet Average pain metric,
 * e.g. "↓ 1.2 vs prior". Returns "" when there is insufficient prior data.
 */
export function formatDoctorAvgDelta(summary) {
  const cmp = computePeriodComparison(summary);
  if (!cmp) return "";
  if (Math.abs(cmp.avgDiff) < 0.05) return "→ Same vs prior";
  const arrow = cmp.avgDiff < 0 ? "↓" : "↑";
  return `${arrow} ${Math.abs(cmp.avgDiff).toFixed(1)} vs prior`;
}

/**
 * Render the This period vs prior period range/bullet strip, three delta chips,
 * and toggleable comparison table. Hidden when prior period pain_count < 3.
 */
export function renderPeriodComparisonChart(summary, opts = {}) {
  const cmp = computePeriodComparison(summary);
  if (!cmp) return "";

  const locale = opts.locale || "en-US";
  const prefix = safeId(opts.idPrefix || "clin");
  const tableId = opts.tableId || `${prefix}-compare-table`;

  const { current: cur, previous: prev } = cmp;

  const width = 360;
  const height = 96;
  const padLeft = 92;
  const padRight = 18;
  const plotW = width - padLeft - padRight;
  const xFor = (v) => round1(padLeft + ((Math.max(1, Math.min(10, v)) - 1) / 9) * plotW);

  const yPrev = 26;
  const yCur = 58;
  const axisY = 78;

  const gridSVG = [1, 4, 7, 10]
    .map((v) => {
      const x = xFor(v);
      return `<line class="chart-grid" x1="${x}" y1="10" x2="${x}" y2="${axisY}" />
        <text class="chart-axis-text" x="${x}" y="${height - 4}" text-anchor="middle">${v}</text>`;
    })
    .join("");

  const prevBandX1 = xFor(prev.min);
  const prevBandX2 = xFor(prev.max);
  const prevAvgX = xFor(prev.avg);

  const curBandX1 = xFor(cur.min);
  const curBandX2 = xFor(cur.max);
  const curAvgX = xFor(cur.avg);
  const curBand = painBand(Math.round(cur.avg));

  const prevTip = `Prior period: avg ${prev.avg.toFixed(1)}, range ${prev.min}–${prev.max}, n=${prev.painCount} pain readings`;
  const curTip = `Current period: avg ${cur.avg.toFixed(1)}, range ${cur.min}–${cur.max}, n=${cur.painCount} pain readings`;

  const svg = `<svg class="compare-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeAttr(`Period comparison on a 1 to 10 scale. Current period average ${cur.avg.toFixed(1)} (range ${cur.min} to ${cur.max}, n=${cur.painCount}) versus prior period average ${prev.avg.toFixed(1)} (range ${prev.min} to ${prev.max}, n=${prev.painCount}).`)}">
    ${gridSVG}
    <line class="chart-axis" x1="${padLeft}" y1="${axisY}" x2="${width - padRight}" y2="${axisY}" />

    <g class="compare-row compare-row--prior">
      <title>${escapeHtml(prevTip)}</title>
      <text class="compare-row-label" x="${padLeft - 8}" y="${yPrev + 3}" text-anchor="end">Prior (n=${prev.painCount})</text>
      <line class="compare-track" x1="${padLeft}" y1="${yPrev}" x2="${width - padRight}" y2="${yPrev}" />
      <line class="compare-span compare-span--prior" x1="${prevBandX1}" y1="${yPrev}" x2="${prevBandX2}" y2="${yPrev}" />
      <line class="compare-tick compare-tick--prior" x1="${prevBandX1}" y1="${yPrev - 4}" x2="${prevBandX1}" y2="${yPrev + 4}" />
      <line class="compare-tick compare-tick--prior" x1="${prevBandX2}" y1="${yPrev - 4}" x2="${prevBandX2}" y2="${yPrev + 4}" />
      <circle class="compare-dot compare-dot--prior" cx="${prevAvgX}" cy="${yPrev}" r="4.5" />
      <text class="compare-val compare-val--prior" x="${prevAvgX}" y="${yPrev - 9}" text-anchor="middle">${prev.avg.toFixed(1)}</text>
    </g>

    <g class="compare-row compare-row--current">
      <title>${escapeHtml(curTip)}</title>
      <text class="compare-row-label compare-row-label--current" x="${padLeft - 8}" y="${yCur + 3}" text-anchor="end">Current (n=${cur.painCount})</text>
      <line class="compare-track" x1="${padLeft}" y1="${yCur}" x2="${width - padRight}" y2="${yCur}" />
      <line class="compare-span compare-span--current" x1="${curBandX1}" y1="${yCur}" x2="${curBandX2}" y2="${yCur}" />
      <line class="compare-tick compare-tick--current" x1="${curBandX1}" y1="${yCur - 4}" x2="${curBandX1}" y2="${yCur + 4}" />
      <line class="compare-tick compare-tick--current" x1="${curBandX2}" y1="${yCur - 4}" x2="${curBandX2}" y2="${yCur + 4}" />
      <circle class="compare-dot chart-avg-dot--${curBand}" cx="${curAvgX}" cy="${yCur}" r="5" />
      <text class="compare-val compare-val--current" x="${curAvgX}" y="${yCur - 9}" text-anchor="middle">${cur.avg.toFixed(1)}</text>
    </g>
  </svg>`;

  const avgArrow = Math.abs(cmp.avgDiff) < 0.05 ? "→ Same" : `${cmp.avgDiff < 0 ? "↓" : "↑"} ${Math.abs(cmp.avgDiff).toFixed(1)}`;
  const avgTone = Math.abs(cmp.avgDiff) < 0.05 ? "flat" : cmp.avgDiff < 0 ? "better" : "worse";

  const sevArrow =
    cmp.severePctDiff === 0
      ? "→ Same"
      : `${cmp.severePctDiff < 0 ? "↓" : "↑"} ${Math.abs(cmp.severePctDiff)} pts`;
  const sevTone = cmp.severePctDiff === 0 ? "flat" : cmp.severePctDiff < 0 ? "better" : "worse";

  const cntArrow =
    cmp.painCountDiff === 0
      ? "→ Same"
      : `${cmp.painCountDiff > 0 ? "↑" : "↓"} ${Math.abs(cmp.painCountDiff)}`;

  const formatRangeSpan = (s, u) => {
    const fs = s ? formatUTCShortDate(String(s).slice(0, 10), locale) : "—";
    const fu = u ? formatUTCShortDate(String(u).slice(0, 10), locale) : "—";
    return `${fs} – ${fu}`;
  };

  return `<div class="period-compare-wrap">
    <h4 class="chart-subheading">Compared with prior period</h4>
    ${svg}
    <div class="compare-chips">
      <div class="compare-chip compare-chip--${avgTone}">
        <span class="compare-chip-label">Avg pain</span>
        <strong class="compare-chip-val">${cur.avg.toFixed(1)} vs ${prev.avg.toFixed(1)} · ${escapeHtml(avgArrow)}</strong>
      </div>
      <div class="compare-chip compare-chip--${sevTone}">
        <span class="compare-chip-label">Severe (7–10)</span>
        <strong class="compare-chip-val">${cur.severePct}% vs ${prev.severePct}% · ${escapeHtml(sevArrow)}</strong>
      </div>
      <div class="compare-chip compare-chip--flat">
        <span class="compare-chip-label">Pain readings</span>
        <strong class="compare-chip-val">${cur.painCount} vs ${prev.painCount} · ${escapeHtml(cntArrow)}</strong>
      </div>
    </div>
    <button type="button" class="ghost chart-table-toggle no-print" aria-expanded="false" aria-controls="${escapeAttr(tableId)}" data-table-show="Show period comparison table" data-table-hide="Hide period comparison table">Show period comparison table</button>
    <div id="${escapeAttr(tableId)}" class="chart-table-wrap no-print" hidden>
      <table class="chart-data-table">
        <caption class="sr-only">Current period versus prior period metrics</caption>
        <thead><tr><th scope="col">Metric</th><th scope="col">Prior</th><th scope="col">Current</th><th scope="col">Change</th></tr></thead>
        <tbody>
          <tr><td>Window (UTC)</td><td>${escapeHtml(formatRangeSpan(prev.since, prev.until))}</td><td>${escapeHtml(formatRangeSpan(cur.since, cur.until))}</td><td>—</td></tr>
          <tr><td>Avg pain</td><td>${prev.avg.toFixed(1)}</td><td>${cur.avg.toFixed(1)}</td><td>${escapeHtml(avgArrow)}</td></tr>
          <tr><td>Pain range</td><td>${prev.min}–${prev.max}</td><td>${cur.min}–${cur.max}</td><td>—</td></tr>
          <tr><td>Severe (7–10)</td><td>${prev.severeCount} (${prev.severePct}%)</td><td>${cur.severeCount} (${cur.severePct}%)</td><td>${escapeHtml(sevArrow)}</td></tr>
          <tr><td>Pain readings</td><td>${prev.painCount}</td><td>${cur.painCount}</td><td>${escapeHtml(cntArrow)}</td></tr>
          <tr><td>All check-ins</td><td>${prev.count} (${prev.entriesPerWeek.toFixed(1)}/wk)</td><td>${cur.count} (${cur.entriesPerWeek.toFixed(1)}/wk)</td><td>${escapeHtml(formatSigned(cur.count - prev.count, 0))}</td></tr>
        </tbody>
      </table>
    </div>
  </div>`;
}

/* =========================================================================
 * 6. Weekly (or daily for 7d) symptom / tag frequency mini-bars
 * ========================================================================= */

const MAX_FREQ_TAGS = 6;
const MAX_FREQ_WEEKS = 16;

/**
 * Compute aligned weekly (or daily for 7-day window) frequency series for the
 * top 5-6 tags across ALL patient entries (including pain_level 0 check-ins).
 * Returns null if fewer than 2 distinct active buckets or fewer than 3 tagged entries.
 */
export function computeWeeklyTagSeries(trend, tagCounts, opts = {}) {
  if (!tagCounts || typeof tagCounts !== "object") return null;
  const labelForTag = opts.labelForTag || ((k) => k);
  const maxTags = Number(opts.maxTags ?? MAX_FREQ_TAGS);

  const allowedCounts = new Map();
  for (const [k, v] of Object.entries(tagCounts)) {
    const n = Number(v || 0);
    if (k && n > 0) allowedCounts.set(k, n);
  }
  if (!allowedCounts.size) return null;

  const topTags = Array.from(allowedCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, maxTags)
    .map(([key, total]) => ({ key, label: String(labelForTag(key) || key), total }));

  const sinceDay = opts.since ? dayEpoch(String(opts.since)) : null;
  const untilDay = opts.until ? dayEpoch(String(opts.until)) : null;
  const spanDays = sinceDay != null && untilDay != null ? Math.max(1, untilDay - sinceDay + 1) : null;
  const isDaily = Boolean(opts.isSevenDayPreset) || (spanDays != null && spanDays <= 8);

  const bucketForDay = (ep) => (isDaily ? ep : ep - utcDayOfWeekMon0(ep));
  const stepDays = isDaily ? 1 : 7;

  const activeBuckets = new Set();
  let taggedEntryCount = 0;
  let minBucket = null;
  let maxBucket = null;

  // Map tagKey -> Map(bucketEpoch -> count)
  const tagBucketCounts = new Map(topTags.map((t) => [t.key, new Map()]));

  for (const row of Array.isArray(trend) ? trend : []) {
    if (!row || !row.created_at || !row.tags) continue;
    const ep = dayEpoch(String(row.created_at));
    if (ep == null) continue;
    const bEp = bucketForDay(ep);

    const seen = new Set();
    for (const raw of String(row.tags).split(",")) {
      const k = raw.trim();
      if (!k || seen.has(k) || !allowedCounts.has(k)) continue;
      seen.add(k);
    }
    if (!seen.size) continue;

    taggedEntryCount++;
    activeBuckets.add(bEp);
    if (minBucket == null || bEp < minBucket) minBucket = bEp;
    if (maxBucket == null || bEp > maxBucket) maxBucket = bEp;

    for (const k of seen) {
      const m = tagBucketCounts.get(k);
      if (m) m.set(bEp, (m.get(bEp) || 0) + 1);
    }
  }

  if (taggedEntryCount < 3 || activeBuckets.size < 2 || minBucket == null || maxBucket == null) {
    return null;
  }

  let startB = sinceDay != null ? Math.min(bucketForDay(sinceDay), minBucket) : minBucket;
  const endB = untilDay != null ? Math.max(bucketForDay(untilDay), maxBucket) : maxBucket;

  const maxBuckets = isDaily ? 8 : MAX_FREQ_WEEKS;
  const totalBuckets = Math.floor((endB - startB) / stepDays) + 1;
  let truncated = false;
  if (totalBuckets > maxBuckets) {
    startB = endB - (maxBuckets - 1) * stepDays;
    truncated = true;
  }

  const locale = opts.locale || "en-US";
  const buckets = [];
  for (let b = startB; b <= endB; b += stepDays) {
    const ymd = ymdFromDayEpoch(b);
    buckets.push({
      epoch: b,
      date: ymd,
      shortDate: formatUTCShortDate(ymd, locale),
    });
  }

  let maxVal = 1;
  const series = topTags.map((t) => {
    const m = tagBucketCounts.get(t.key);
    const counts = buckets.map((b) => {
      const c = m.get(b.epoch) || 0;
      if (c > maxVal) maxVal = c;
      return c;
    });
    const shownTotal = counts.reduce((a, b) => a + b, 0);
    return {
      key: t.key,
      label: t.label,
      total: t.total,
      shownTotal,
      counts,
    };
  });

  return {
    mode: isDaily ? "day" : "week",
    buckets,
    series,
    maxVal,
    taggedEntryCount,
    truncated,
  };
}

/**
 * Render the Weekly (or Daily for 7d) symptom / tag frequency small-multiple
 * SVG mini-bars and toggleable tag x period table.
 */
export function renderWeeklyTagFrequencyChart(trend, tagCounts, opts = {}) {
  const data = computeWeeklyTagSeries(trend, tagCounts, opts);
  if (!data) return "";

  const prefix = safeId(opts.idPrefix || "clin");
  const tableId = opts.tableId || `${prefix}-tag-freq-table`;
  const panelId = `${prefix}-tag-freq-panel`;
  const expandedByDefault = Boolean(opts.expandedByDefault);
  const periodWord = data.mode === "day" ? "Daily" : "Weekly";
  const bucketPrefix = data.mode === "day" ? "" : "Week of ";

  const width = 360;
  const totalX = 124;
  const barsLeft = 132;
  const barsRight = 352;
  const barsW = barsRight - barsLeft;
  const padTop = 8;
  const rowH = 26;
  const padBottom = 22;
  const height = padTop + data.series.length * rowH + padBottom;

  const nBuckets = data.buckets.length;
  const slotW = barsW / nBuckets;
  const barW = round1(Math.max(4, Math.min(18, slotW * 0.72)));
  const maxBarH = 16;

  const rowsSVG = data.series
    .map((s, rowIdx) => {
      const rowTop = padTop + rowIdx * rowH;
      const baseY = round1(rowTop + 20);
      const textY = round1(rowTop + 16);

      const barsSVG = s.counts
        .map((c, bIdx) => {
          const cx = round1(barsLeft + slotW * (bIdx + 0.5));
          const bx = round1(cx - barW / 2);
          const bLabel = `${bucketPrefix}${data.buckets[bIdx].shortDate}`;
          const tip = `${s.label} · ${bLabel}: ${c} ${c === 1 ? "entry" : "entries"}`;
          if (c === 0) {
            return `<rect class="tag-freq-bar-zero" x="${bx}" y="${round1(baseY - 1.5)}" width="${barW}" height="1.5"><title>${escapeHtml(tip)}</title></rect>`;
          }
          const bh = round1(Math.max(3, (c / data.maxVal) * maxBarH));
          const by = round1(baseY - bh);
          return `<rect class="tag-freq-bar" x="${bx}" y="${by}" width="${barW}" height="${bh}" rx="1.5"><title>${escapeHtml(tip)}</title></rect>`;
        })
        .join("");

      return `<g class="tag-freq-row">
        <text class="tag-freq-label" x="4" y="${textY}" text-anchor="start"><title>${escapeHtml(s.label)}</title>${escapeHtml(truncateLabel(s.label, 15))}</text>
        <text class="tag-freq-total" x="${totalX}" y="${textY}" text-anchor="end">${s.total}</text>
        <line class="tag-freq-baseline" x1="${barsLeft}" y1="${baseY}" x2="${barsRight}" y2="${baseY}" />
        ${barsSVG}
      </g>`;
    })
    .join("");

  // Shared bottom axis labels (start, mid, end)
  const axisY = height - 6;
  const firstB = data.buckets[0];
  const lastB = data.buckets[nBuckets - 1];
  const midIdx = nBuckets >= 5 ? Math.floor(nBuckets / 2) : -1;
  const xTicksSVG = [
    `<text class="chart-axis-text" x="${barsLeft}" y="${axisY}" text-anchor="start">${escapeHtml(firstB.shortDate)}</text>`,
    midIdx >= 0
      ? `<text class="chart-axis-text" x="${round1(barsLeft + slotW * (midIdx + 0.5))}" y="${axisY}" text-anchor="middle">${escapeHtml(data.buckets[midIdx].shortDate)}</text>`
      : "",
    `<text class="chart-axis-text" x="${barsRight}" y="${axisY}" text-anchor="end">${escapeHtml(lastB.shortDate)}</text>`,
  ].join("");

  const ariaLabel = `${periodWord} tag frequency for top ${data.series.length} tags across ${nBuckets} ${data.mode === "day" ? "days" : "weeks"} (${firstB.shortDate} to ${lastB.shortDate}), including all check-ins. Most frequent: ${data.series[0].label} (${data.series[0].total}).`;

  const thCells = data.buckets.map((b) => `<th scope="col">${escapeHtml(b.shortDate)}</th>`).join("");
  const tableRows = data.series
    .map(
      (s) =>
        `<tr><td>${escapeHtml(s.label)}</td><td>${s.total}</td>${s.counts.map((c) => `<td>${c}</td>`).join("")}</tr>`
    )
    .join("");

  const innerHTML = `
    <svg class="tag-freq-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeAttr(ariaLabel)}">
      ${rowsSVG}
      ${xTicksSVG}
    </svg>
    <p class="chart-note">${periodWord} counts across all entries (including non-pain check-ins).${data.truncated ? ` Bars show latest ${nBuckets} weeks.` : ""}</p>
    <button type="button" class="ghost chart-table-toggle no-print" aria-expanded="false" aria-controls="${escapeAttr(tableId)}" data-table-show="Show ${periodWord.toLowerCase()} tag table" data-table-hide="Hide ${periodWord.toLowerCase()} tag table">Show ${periodWord.toLowerCase()} tag table</button>
    <div id="${escapeAttr(tableId)}" class="chart-table-wrap no-print" hidden>
      <table class="chart-data-table">
        <caption class="sr-only">${periodWord} tag frequency table</caption>
        <thead><tr><th scope="col">Tag</th><th scope="col">Total</th>${thCells}</tr></thead>
        <tbody>${tableRows}</tbody>
      </table>
    </div>
  `;

  if (expandedByDefault) {
    return `<div class="tag-freq-wrap tag-freq-wrap--prominent">
      <h4 class="chart-subheading">${periodWord} tag frequency</h4>
      ${innerHTML}
    </div>`;
  }

  return `<div class="tag-freq-wrap">
    <button type="button" class="when-toggle tag-freq-disclosure no-print" aria-expanded="false" aria-controls="${escapeAttr(panelId)}" data-freq-toggle>
      <span>${periodWord} tag frequency</span>
      <svg class="tag-group-chevron" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" focusable="false"><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
    </button>
    <div id="${escapeAttr(panelId)}" class="tag-freq-panel" hidden>
      ${innerHTML}
    </div>
  </div>`;
}
