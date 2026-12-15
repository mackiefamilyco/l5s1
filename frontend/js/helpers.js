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

/** Severity band for a pain level: 0 -> none, 1-3 -> low, 4-6 -> mid, 7-10 -> high. */
export function painBand(level) {
  const n = Number(level);
  if (!Number.isFinite(n) || n <= 0) return "none";
  if (n <= 3) return "low";
  if (n <= 6) return "mid";
  return "high";
}

/** Human-readable badge label for a pain level (0 displays as "Check-in"). */
export function painLabel(level) {
  const n = Number(level);
  if (!Number.isFinite(n) || n <= 0) return "Check-in";
  return `Pain ${n}`;
}

/** Readout text shown beside the pain tap grid. */
export function painReadoutText(level) {
  if (level === null || level === undefined || level === "") return "—";
  const n = Number(level);
  if (!Number.isFinite(n) || n < 0 || n > 10) return "—";
  if (n === 0) return "No pain";
  return String(n);
}

/** True when a valid integer pain selection (0..10) has been chosen. */
export function isValidPainSelection(level) {
  return typeof level === "number" && Number.isInteger(level) && level >= 0 && level <= 10;
}

/** Normalize legacy "Pain 0" notification bodies to "Check-in". */
export function formatNotificationBody(body) {
  const s = String(body ?? "");
  return s.replace(/^Pain 0(?=\s|$|\s*·)/, "Check-in");
}
