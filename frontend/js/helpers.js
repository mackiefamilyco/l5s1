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

export const LAST_USERNAME_KEY = "l5s1-last-username";

/**
 * Sanitize a username before storing or reading from localStorage.
 * Stores username only — rejects whitespace, control chars, or token-like strings.
 */
export function sanitizeStoredUsername(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s || s.length > 64) return "";
  if (/[\s\u0000-\u001f\u007f:]/.test(s)) return "";
  return s;
}

/**
 * Turn WebAuthn DOMExceptions (especially NotAllowedError / cancel) into a
 * calm, user-friendly message.
 * @param {unknown} err
 * @param {"discoverable"|"username"|"register"} mode
 */
export function classifyPasskeyError(err, mode = "discoverable") {
  const name = String(err?.name || "");
  const msg = String(err?.message || "");
  const cancelled =
    name === "NotAllowedError" ||
    name === "AbortError" ||
    /notallowed|abort|cancel|timed out|operation either timed out/i.test(msg);
  if (cancelled) {
    if (mode === "discoverable") {
      return "Passkey sign-in was cancelled or no matching passkey was found on this device. Try again or use your username instead.";
    }
    if (mode === "register") {
      return "Passkey setup was cancelled. Try again when you’re ready.";
    }
    return "Passkey sign-in was cancelled or did not match. Try again.";
  }
  return msg || "Passkey action failed";
}

/**
 * Format the per-device push status line for Profile.
 * @param {{ enabled?: boolean, subscribed?: boolean, total?: number, subscription_count?: number } | null} status
 */
export function formatPushStatusLine(status) {
  if (!status || !status.enabled) {
    return "Push is not available on the server right now.";
  }
  const total = Math.max(0, Number(status.total ?? status.subscription_count ?? 0) || 0);
  const state = status.subscribed ? "on" : "off";
  const countText = total === 1 ? "1 device total" : `${total} devices total`;
  return `This device: ${state}, ${countText}`;
}

/**
 * Build a lookup Map<tagKey, { key, label }> from GET /api/packs response.
 * Used in Admin to show each system tag's built-in pack read-only.
 */
export function buildSystemTagPackMap(packs) {
  const map = new Map();
  if (!Array.isArray(packs)) return map;
  for (const p of packs) {
    if (!p?.key) continue;
    const entry = { key: p.key, label: p.label || p.key };
    for (const tk of p.tag_keys || []) {
      if (tk && !map.has(tk)) {
        map.set(tk, entry);
      }
    }
  }
  return map;
}

/**
 * Human-readable pack label for a tag row in Admin.
 * System tags resolve from the pack catalog; custom tags resolve from tag.pack_key.
 */
export function packLabelForTag(tag, packs = [], systemPackMap = buildSystemTagPackMap(packs)) {
  if (!tag) return "None (More)";
  if (tag.is_system) {
    const hit = systemPackMap.get(tag.key);
    return hit ? hit.label : "Unassigned (More)";
  }
  const key = String(tag.pack_key || "").trim();
  if (!key) return "None (More)";
  const pack = (packs || []).find((p) => p.key === key);
  return pack ? pack.label || pack.key : key;
}

/**
 * Build confirmation dialog copy for an admin user role change.
 */
export function describeRoleChange(who, fromRole, toRole) {
  const target = who || "this user";
  if (toRole === "admin") {
    return {
      title: "Make admin?",
      message: `${target} will get full admin access: manage users, invites, tags, instance settings, and backups.`,
      confirmLabel: "Make admin",
      variant: "danger",
    };
  }
  if (fromRole === "admin") {
    return {
      title: "Remove admin access?",
      message: `${target} will change from admin to ${toRole} and lose admin access.`,
      confirmLabel: `Set ${toRole}`,
      variant: "danger",
    };
  }
  return {
    title: `Set as ${toRole}?`,
    message: `${target} will be set to the ${toRole} role.`,
    confirmLabel: `Set ${toRole}`,
    variant: "primary",
  };
}
