/**
 * Pure, DOM-free helpers for Visit Summary:
 * - Inline SVG pain-over-time trend chart (CSP-safe: zero inline style attributes)
 * - Accessible toggleable data table
 * - Timeline pagination ("Showing 40 of N — Show all")
 * - Per-condition last-visit state resolution (UTC calendar dates)
 */

import { calendarDateInput, formatCalendarDate, painBand } from "./helpers.js";

export const TIMELINE_DEFAULT_LIMIT = 40;

/**
 * Reverse chronological timeline rows with optional 40-item page cutoff.
 * @param {any[]} rows chronological rows from summary.trend
 * @param {boolean} showAll
 * @param {number} [limit]
 */
export function sliceTimeline(rows, showAll = false, limit = TIMELINE_DEFAULT_LIMIT) {
  const ordered = Array.isArray(rows) ? rows.slice().reverse() : [];
  const total = ordered.length;
  const hasMore = total > limit;
  const truncated = hasMore && !showAll;
  const visible = truncated ? ordered.slice(0, limit) : ordered;
  let label = "";
  let buttonLabel = "";
  if (truncated) {
    label = `Showing ${visible.length} of ${total}`;
    buttonLabel = "Show all";
  } else if (hasMore && showAll) {
    label = `Showing all ${total} entries`;
    buttonLabel = "Show fewer";
  }
  return { visible, total, truncated, hasMore, label, buttonLabel };
}

/**
 * Format a YYYY-MM-DD calendar date in UTC (e.g. "Dec 15") so it never shifts by timezone.
 */
export function formatUTCShortDate(ymd, locale = "en-US") {
  if (!ymd) return "";
  const iso = ymd.includes("T") ? ymd : `${ymd}T00:00:00Z`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(ymd);
  return d.toLocaleDateString(locale, { month: "short", day: "numeric", timeZone: "UTC" });
}

/**
 * Resolve editor and indicator state for global vs per-condition last-visit date.
 */
export function resolveLastVisitState({
  packFilter = "",
  packLabel = "",
  lastVisitAt = null,
  lastVisitByPack = {},
  effectiveLastVisitAt = null,
  lastVisitSource = "",
  locale,
} = {}) {
  const key = packFilter && packFilter !== "all" ? String(packFilter) : "";
  const isPackMode = Boolean(key);
  const byPack = lastVisitByPack && typeof lastVisitByPack === "object" ? lastVisitByPack : {};
  const packDate = isPackMode && byPack[key] ? calendarDateInput(`${byPack[key]}T00:00:00Z`) || String(byPack[key]) : "";
  const defaultDate = lastVisitAt ? calendarDateInput(lastVisitAt) : "";

  let effectiveDate = effectiveLastVisitAt ? calendarDateInput(effectiveLastVisitAt) : "";
  let source = lastVisitSource || "";
  if (!effectiveDate) {
    if (isPackMode && packDate) {
      effectiveDate = packDate;
      source = "pack";
    } else if (defaultDate) {
      effectiveDate = defaultDate;
      source = "default";
    } else {
      source = "none";
    }
  } else if (!source) {
    source = isPackMode && packDate ? "pack" : "default";
  }

  const label = packLabel || key;
  const formattedEff = effectiveDate ? formatCalendarDate(`${effectiveDate}T00:00:00Z`, locale) : "";
  let sourceNote = "No last visit date saved.";
  if (effectiveDate) {
    if (source === "pack" && isPackMode) {
      sourceNote = `Using ${label} visit date: ${formattedEff}`;
    } else if (source === "default" && isPackMode) {
      sourceNote = `Using default fallback: ${formattedEff} (no ${label} date set)`;
    } else {
      sourceNote = `Default last visit: ${formattedEff}`;
    }
  } else if (isPackMode) {
    sourceNote = `No last visit date set for ${label} or default.`;
  }

  return {
    isPackMode,
    packKey: key,
    packLabel: label,
    packDate,
    defaultDate,
    effectiveDate,
    source,
    inputValue: isPackMode ? packDate : defaultDate,
    canClear: isPackMode ? Boolean(packDate) : Boolean(defaultDate),
    editorLabel: isPackMode ? `Last visit date · ${label}` : "Last visit date (default)",
    presetTitle: effectiveDate
      ? source === "pack" && isPackMode
        ? `Since ${effectiveDate} (${label})`
        : `Since ${effectiveDate} (default)`
      : "Save a last visit date under Dates first",
    sourceNote,
  };
}

export function round1(n) {
  return Math.round(n * 10) / 10;
}

export function dayEpoch(ymd) {
  if (!ymd) return null;
  const raw = String(ymd);
  const iso = raw.includes("T") ? raw.slice(0, 10) + "T00:00:00Z" : `${raw}T00:00:00Z`;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : Math.round(ms / 86400000);
}

export function ymdFromDayEpoch(epoch) {
  const d = new Date(epoch * 86400000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function normalizeDailyPainPoints(daily) {
  return (Array.isArray(daily) ? daily : [])
    .filter((d) => d && Number(d.pain_count) > 0 && d.avg_pain != null)
    .map((d) => ({
      date: String(d.date),
      day: dayEpoch(String(d.date)),
      count: Number(d.count ?? d.pain_count),
      painCount: Number(d.pain_count),
      avg: Number(d.avg_pain),
      min: d.min_pain != null ? Number(d.min_pain) : Number(d.avg_pain),
      max: d.max_pain != null ? Number(d.max_pain) : Number(d.avg_pain),
    }))
    .filter((p) => Number.isFinite(p.avg));
}

export function computePainTrendLayout(points, { padLeft, padTop, plotW, plotH, locale = "en-US" }) {
  const yFor = (v) => round1(padTop + plotH * (1 - Math.max(0, Math.min(10, v)) / 10));
  const validDays = points.length > 0 && points.every((p) => p.day != null);
  const minDay = validDays ? Math.min(...points.map((p) => p.day)) : 0;
  const maxDay = validDays ? Math.max(...points.map((p) => p.day)) : Math.max(0, points.length - 1);
  const span = maxDay - minDay;

  const xForDay = (dayVal, idx = 0) => {
    if (points.length === 1) return round1(padLeft + plotW / 2);
    if (validDays && span > 0 && dayVal != null) {
      return round1(padLeft + ((dayVal - minDay) / span) * plotW);
    }
    return round1(padLeft + (idx / Math.max(1, points.length - 1)) * plotW);
  };

  const coords = points.map((p, idx) => ({
    ...p,
    x: xForDay(p.day, idx),
    yAvg: yFor(p.avg),
    yMin: yFor(p.min),
    yMax: yFor(p.max),
    shortDate: formatUTCShortDate(p.date, locale),
  }));

  return { yFor, xForDay, coords, validDays, minDay, maxDay, span };
}

export function renderSeverityBandRects({ x, width, yFor, lowCut = 3.5, highCut = 6.5 }) {
  return `
    <rect class="chart-band chart-band--high" x="${x}" y="${yFor(10)}" width="${width}" height="${round1(yFor(highCut) - yFor(10))}" />
    <rect class="chart-band chart-band--mid" x="${x}" y="${yFor(highCut)}" width="${width}" height="${round1(yFor(lowCut) - yFor(highCut))}" />
    <rect class="chart-band chart-band--low" x="${x}" y="${yFor(lowCut)}" width="${width}" height="${round1(yFor(0) - yFor(lowCut))}" />
  `;
}

/**
 * Render an inline, CSP-safe SVG daily pain trend chart plus toggleable data table.
 * Returns empty string when there are no pain readings (pain_count == 0).
 * @param {Array<{ date: string, count?: number, pain_count: number, avg_pain: number|null, min_pain: number|null, max_pain: number|null }>} daily
 * @param {{ tableId?: string, locale?: string }} [opts]
 */
export function renderPainTrendChart(daily, opts = {}) {
  const points = normalizeDailyPainPoints(daily);
  if (!points.length) return "";

  const locale = opts.locale || "en-US";
  const tableId = opts.tableId || "pain-trend-table";

  const width = 360;
  const height = 180;
  const padLeft = 28;
  const padRight = 14;
  const padTop = 14;
  const padBottom = 30;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const { yFor, coords } = computePainTrendLayout(points, { padLeft, padTop, plotW, plotH, locale });

  // Subtle severity band fills (1-3 low, 4-6 mid, 7-10 high)
  const bandsSVG = renderSeverityBandRects({ x: padLeft, width: plotW, yFor });

  // Horizontal grid lines and Y-axis ticks (1, 4, 7, 10)
  const yTicks = [1, 4, 7, 10];
  const gridSVG = yTicks
    .map((v) => {
      const y = yFor(v);
      return `<line class="chart-grid" x1="${padLeft}" y1="${y}" x2="${padLeft + plotW}" y2="${y}" />
        <text class="chart-axis-text" x="${padLeft - 6}" y="${round1(y + 3)}" text-anchor="end">${v}</text>`;
    })
    .join("");

  const axisSVG = `
    <line class="chart-axis" x1="${padLeft}" y1="${padTop}" x2="${padLeft}" y2="${padTop + plotH}" />
    <line class="chart-axis" x1="${padLeft}" y1="${padTop + plotH}" x2="${padLeft + plotW}" y2="${padTop + plotH}" />
  `;

  // Choose up to 4 readable X-axis tick indices
  const tickIndices = pickTickIndices(coords.length, 4);
  const xTicksSVG = tickIndices
    .map((idx, pos) => {
      const c = coords[idx];
      let anchor = "middle";
      if (coords.length > 1 && pos === 0) anchor = "start";
      else if (coords.length > 1 && pos === tickIndices.length - 1) anchor = "end";
      return `<text class="chart-axis-text" x="${c.x}" y="${height - 8}" text-anchor="${anchor}">${escapeHtml(c.shortDate)}</text>`;
    })
    .join("");

  // Min/max whiskers & end dots for days with range
  const whiskersSVG = coords
    .map((c) => {
      if (c.min === c.max) return "";
      return `<line class="chart-whisker" x1="${c.x}" y1="${c.yMax}" x2="${c.x}" y2="${c.yMin}" />
        <circle class="chart-range-dot" cx="${c.x}" cy="${c.yMin}" r="2.5" />
        <circle class="chart-range-dot" cx="${c.x}" cy="${c.yMax}" r="2.5" />`;
    })
    .join("");

  // Daily average line
  const lineSVG =
    coords.length >= 2
      ? `<polyline class="chart-avg-line" fill="none" points="${coords.map((c) => `${c.x},${c.yAvg}`).join(" ")}" />`
      : "";

  // Daily average dots
  const dotsSVG = coords
    .map((c) => {
      const band = painBand(Math.round(c.avg));
      const tip = `${c.shortDate}: avg ${c.avg.toFixed(1)}, range ${c.min}–${c.max} (${c.painCount} ${c.painCount === 1 ? "reading" : "readings"})`;
      return `<circle class="chart-avg-dot chart-avg-dot--${band}" cx="${c.x}" cy="${c.yAvg}" r="4"><title>${escapeHtml(tip)}</title></circle>`;
    })
    .join("");

  // Accessible summary label
  const avgs = coords.map((c) => c.avg);
  const overallMin = Math.min(...coords.map((c) => c.min));
  const overallMax = Math.max(...coords.map((c) => c.max));
  const firstDate = coords[0].shortDate;
  const lastDate = coords[coords.length - 1].shortDate;
  const spanLabel = coords.length === 1 ? `on ${firstDate}` : `across ${coords.length} days from ${firstDate} to ${lastDate}`;
  const ariaLabel = `Daily pain trend ${spanLabel}: daily average ${Math.min(...avgs).toFixed(1)} to ${Math.max(...avgs).toFixed(1)}, lowest reading ${overallMin}, highest reading ${overallMax} on a 1 to 10 scale.`;

  // Toggleable data table
  const tableRows = coords
    .slice()
    .reverse()
    .map(
      (c) => `<tr>
        <td>${escapeHtml(c.shortDate)}</td>
        <td>${c.avg.toFixed(1)}</td>
        <td>${c.min}–${c.max}</td>
        <td>${c.painCount}</td>
      </tr>`
    )
    .join("");

  return `<div class="pain-trend-wrap">
    <svg class="pain-trend-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeAttr(ariaLabel)}">
      ${bandsSVG}
      ${gridSVG}
      ${axisSVG}
      ${xTicksSVG}
      ${whiskersSVG}
      ${lineSVG}
      ${dotsSVG}
    </svg>
    <div class="chart-legend" aria-hidden="true">
      <span class="chart-legend-item"><span class="chart-legend-dot"></span>Daily avg</span>
      <span class="chart-legend-item"><span class="chart-legend-whisker"></span>Min–max range</span>
    </div>
    <button type="button" class="ghost chart-table-toggle no-print" aria-expanded="false" aria-controls="${escapeAttr(tableId)}">Show daily data table</button>
    <div id="${escapeAttr(tableId)}" class="chart-table-wrap" hidden>
      <table class="chart-data-table">
        <caption class="sr-only">Daily pain summary table</caption>
        <thead>
          <tr><th scope="col">Date</th><th scope="col">Avg</th><th scope="col">Range</th><th scope="col">Readings</th></tr>
        </thead>
        <tbody>${tableRows}</tbody>
      </table>
    </div>
  </div>`;
}

function pickTickIndices(len, maxTicks) {
  if (len <= 0) return [];
  if (len <= maxTicks) return Array.from({ length: len }, (_, i) => i);
  const out = [0];
  const step = (len - 1) / (maxTicks - 1);
  for (let i = 1; i < maxTicks - 1; i++) {
    out.push(Math.round(i * step));
  }
  out.push(len - 1);
  return [...new Set(out)];
}

export function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}

export function escapeAttr(s) {
  return escapeHtml(s).replace(/`/g, "");
}
