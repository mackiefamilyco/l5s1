/** Pure, DOM-free helpers (unit-tested in tests/helpers.test.js). */

export const APP_MODES = ["patient", "partner", "clinician"];

/**
 * Parse ?mode=partner|patient|clinician from a search string.
 * Unknown / missing values return null.
 */
export function parseModeParam(search) {
  try {
    const v = new URLSearchParams(search || "").get("mode");
    const m = String(v || "").toLowerCase();
    return APP_MODES.includes(m) ? m : null;
  } catch {
    return null;
  }
}

/** Same as parseModeParam but for a full or relative URL string. */
export function parseModeFromUrl(url, base = "https://l5s1.invalid") {
  try {
    return parseModeParam(new URL(url, base).search);
  } catch {
    return null;
  }
}

/** URL path+search+hash with the `mode` query removed (other params kept). */
export function stripModeQuery(search, pathname = "/", hash = "") {
  const p = new URLSearchParams(search || "");
  p.delete("mode");
  const qs = p.toString();
  return `${pathname}${qs ? `?${qs}` : ""}${hash || ""}`;
}

const pad = (n) => String(n).padStart(2, "0");

/** YYYY-MM-DD for a stored calendar date (UTC fields, never shifted by TZ). */
export function calendarDateInput(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** Locale-formatted calendar date for a stored UTC-midnight timestamp. */
export function formatCalendarDate(iso, locale) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(locale, { timeZone: "UTC" });
}

/** Local calendar day as YYYY-MM-DD (for the "Today" button). */
export function localDateInput(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Stable signature of a /api/tags payload (changes only when the catalog does). */
export function catalogSignature(data) {
  if (!data) return "";
  const groups = Array.isArray(data.groups)
    ? data.groups.map((g) => [g.key, (g.tags || []).map((t) => `${t.key}:${t.label || ""}`)])
    : null;
  const flat = (data.tags || []).map((t) => `${t.key}:${t.label || ""}`);
  return JSON.stringify([groups, flat, Boolean(data.only_general)]);
}

/** Run `fn` unless `state.busy`; toggles busy around it. Returns undefined if skipped. */
export async function runExclusive(state, fn) {
  if (state.busy) return undefined;
  state.busy = true;
  try {
    return await fn();
  } finally {
    state.busy = false;
  }
}

/** Partner tab: auto-open when exactly one person is linked. */
export function autoOpenPatientId(patients) {
  return Array.isArray(patients) && patients.length === 1 ? patients[0].patient_id : null;
}

/** Whether the observation composer should show for a link. */
export function canWriteObservation(link) {
  return Boolean(link && link.can_write);
}

/**
 * Format plain-text visit summary for Share / Copy, including ALL observations
 * in the selected period (no truncation).
 */
export function buildShareSummaryText(data, labelForTag = (k) => k, locale) {
  if (!data) return "";
  const formatDate = (iso) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString(locale);
  };
  const since = data.since
    ? data.since_source === "last_visit"
      ? formatCalendarDate(data.since, locale)
      : formatDate(data.since)
    : "—";
  const until = data.until ? formatDate(data.until) : "—";
  const name = data.patient_name || "Patient";
  const focus = data.pack_filter_label
    ? `Focus: ${data.pack_filter_label}`
    : "Focus: All conditions";
  const lines = [
    `L5S1 visit summary — ${name}`,
    `Period: ${since} – ${until}`,
    focus,
    `Entries: ${data.count ?? 0} · Avg pain: ${Number(data.avg_pain || 0).toFixed(1)} · Range: ${data.count ? data.min_pain : "—"}–${data.count ? data.max_pain : "—"}`,
    `Partner notes: ${data.observation_count ?? 0}`,
  ];
  const groups = data.tag_groups || [];
  if (groups.length) {
    lines.push("Tags:");
    for (const g of groups) {
      const bits = (g.tags || [])
        .map((t) => `${labelForTag(t.key)} (${t.count})`)
        .join(", ");
      if (bits) lines.push(`  ${g.label}: ${bits}`);
    }
  }
  const obs = data.observations || [];
  if (obs.length) {
    lines.push("Partner notes:");
    for (const o of obs) {
      const when = o.created_at ? formatDate(o.created_at) : "";
      lines.push(`  · ${when} ${o.author_name || ""}: ${(o.short_notes || "").trim()}`);
    }
  }
  return lines.join("\n");
}
