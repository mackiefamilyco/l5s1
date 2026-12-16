import { bindTablistKeyboard } from "./a11y.js";
import {
  detectDeviceLabel,
  loginPasskey,
  loginPasskeyDiscoverable,
  logout,
  me,
  normalizeCode,
  readRememberedUsername,
  registerPasskey,
  saveRememberedUsername,
} from "./auth.js";
import {
  initPatient,
  loadTags,
  refreshLogs,
  resetPatientForm,
  setPatientCurrentUser,
  syncOfflineQueue,
} from "./patient.js";
import { initPartner, refreshPartner, setPartnerCurrentUser } from "./partner.js";
import { parseModeFromUrl, parseModeParam, stripModeQuery } from "./helpers.js";
import { initClinician, loadClinicianSummary, resetClinicianState } from "./clinician.js";
import { initIOSInstallHelpCard } from "./ios-install.js";
import { initProfile, refreshProfile } from "./profile.js";
import { initAdmin, refreshAdmin } from "./admin.js";
import {
  initNotifications,
  startNotificationPolling,
  stopNotificationPolling,
} from "./notifications.js";
import { initThemeSync } from "./theme.js";
import { APP_COMMIT, APP_VERSION } from "./version.js";
import { runVersionGuard } from "./version-guard.js";

initThemeSync();
initIOSInstallHelpCard();

const views = {
  auth: document.getElementById("view-auth"),
  patient: document.getElementById("view-patient"),
  partner: document.getElementById("view-partner"),
  clinician: document.getElementById("view-clinician"),
  profile: document.getElementById("view-profile"),
  admin: document.getElementById("view-admin"),
};

const MODE_META = {
  patient: { title: "Home", context: "Daily check-in" },
  partner: { title: "Partner", context: "Care partner" },
  clinician: { title: "Summary", context: "Visit summary" },
  profile: { title: "Profile", context: "Account" },
  admin: { title: "Admin", context: "Admin workspace" },
};

let currentUser = null;
let mode = "patient";
let modulesReady = false;
// Deep link target from ?mode= (push notification tap); consumed after boot.
let pendingMode = parseModeParam(window.location.search);
if (pendingMode) stripModeFromAddressBar();

function stripModeFromAddressBar() {
  try {
    const { search, pathname, hash } = window.location;
    history.replaceState(history.state, "", stripModeQuery(search, pathname, hash));
  } catch {
    /* ignore */
  }
}

/** Open a requested tab once signed in; ignored when signed out (applied after sign-in). */
function applyRequestedMode(next) {
  if (!next) return;
  if (!isAuthed()) {
    pendingMode = next;
    return;
  }
  pendingMode = null;
  setMode(next);
}

const appEl = document.getElementById("app");
const tabbar = document.getElementById("tabbar");
const topbarActions = document.getElementById("topbar-actions");
const userChip = document.getElementById("user-chip");
const headerContext = document.getElementById("header-context");
const tabAdmin = document.getElementById("tab-admin");

function isAuthed() {
  return Boolean(currentUser && appEl?.classList.contains("is-authed"));
}

function userIsAdmin(user = currentUser) {
  return String(user?.role || "").toLowerCase() === "admin";
}

/** Show/hide Admin tab. Uses attribute + inline display so cached CSS cannot leave it stuck. */
function setAdminTabVisible(show) {
  if (!tabAdmin) return;
  if (show) {
    tabAdmin.hidden = false;
    tabAdmin.removeAttribute("hidden");
    tabAdmin.style.display = "flex";
    tabAdmin.setAttribute("aria-hidden", "false");
  } else {
    tabAdmin.hidden = true;
    tabAdmin.setAttribute("hidden", "");
    tabAdmin.style.display = "none";
    tabAdmin.setAttribute("aria-hidden", "true");
  }
}

function hideAllAppViews() {
  Object.entries(views).forEach(([key, v]) => {
    if (!v) return;
    if (key === "auth") return;
    v.hidden = true;
  });
}

function lockToAuth(msg = "", isError = false) {
  currentUser = null;
  setPatientCurrentUser(null);
  setPartnerCurrentUser(null);
  mode = "patient";
  resetPatientForm(); // never leave one user's draft entry for the next sign-in
  resetClinicianState();
  hideAllAppViews();
  if (views.auth) views.auth.hidden = false;
  appEl?.classList.remove("is-authed");
  document.body.classList.remove("is-authed");
  stopNotificationPolling();
  if (tabbar) {
    tabbar.hidden = true;
    tabbar.setAttribute("aria-hidden", "true");
  }
  if (topbarActions) topbarActions.hidden = true;
  if (userChip) userChip.hidden = true;
  setAdminTabVisible(false);
  if (headerContext) headerContext.textContent = "Health Registry";
  const st = document.getElementById("auth-status");
  if (st && msg) {
    st.textContent = msg;
    st.classList.toggle("error", isError);
  }
  prefillRememberedUsername();
}

function prefillRememberedUsername() {
  const remembered = readRememberedUsername();
  const input = document.getElementById("login-identifier");
  if (remembered && input && !input.value.trim()) {
    input.value = remembered;
  }
}

function setUsernameFallbackOpen(open) {
  const box = document.getElementById("username-login-box");
  const toggle = document.getElementById("btn-toggle-username-login");
  if (box) box.hidden = !open;
  if (toggle) {
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    toggle.textContent = open ? "Hide username sign-in" : "Use my username instead";
  }
  if (open) {
    prefillRememberedUsername();
    document.getElementById("login-identifier")?.focus();
  }
}

function showAuth(msg = "", isError = false) {
  lockToAuth(msg, isError);
}

function applyUserChip(user) {
  if (!userChip || !user) return;
  userChip.hidden = false;
  const name = user.display_name || user.username || user.email || "Profile";
  userChip.textContent = name;
  userChip.title = "Open profile";
}

function showApp() {
  if (!currentUser) {
    lockToAuth();
    return;
  }
  appEl?.classList.add("is-authed");
  document.body.classList.add("is-authed");
  if (tabbar) {
    tabbar.hidden = false;
    tabbar.setAttribute("aria-hidden", "false");
  }
  if (topbarActions) topbarActions.hidden = false;
  if (views.auth) views.auth.hidden = true;

  const isAdmin = userIsAdmin(currentUser);
  setAdminTabVisible(isAdmin);

  applyUserChip(currentUser);
  setPatientCurrentUser(currentUser.id, {
    onAuthRequired: (msg) => {
      lockToAuth(msg, true);
      setAuthTab("signin");
    },
  });
  setPartnerCurrentUser(currentUser.id);

  if (mode === "admin" && !isAdmin) mode = "patient";
  setMode(pendingMode || (mode === "auth" ? "patient" : mode));
  pendingMode = null;

  if (!modulesReady) {
    initPatient();
    initPartner();
    initClinician();
    initProfile({
      onChange: (user) => {
        if (!user) return;
        currentUser = user;
        applyUserChip(user);
        setAdminTabVisible(userIsAdmin(user));
      },
      onPacksChanged: async () => {
        // Refresh patient tag picker when packs change
        try {
          await loadTags();
        } catch {
          /* ignore */
        }
      },
    });
    initAdmin();
    initNotifications();
    modulesReady = true;
  }
  startNotificationPolling();
  void syncOfflineQueue();
}

function setMode(next) {
  // Never leave the auth screen without a session
  if (!currentUser || !appEl?.classList.contains("is-authed")) {
    lockToAuth();
    return;
  }

  if (next === "admin" && !userIsAdmin()) {
    next = "patient";
  }
  mode = next in MODE_META ? next : "patient";
  const meta = MODE_META[mode];

  // Keep Admin visibility in sync on every mode change
  setAdminTabVisible(userIsAdmin());

  document.querySelectorAll("#tabbar .tab").forEach((b) => {
    // Skip truly hidden tabs (e.g. Admin for non-admins)
    if (b.hidden || b.hasAttribute("hidden")) return;
    const on = b.dataset.mode === mode;
    b.classList.toggle("active", on);
    if (on) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  if (mode === "profile") {
    document.querySelectorAll("#tabbar .tab").forEach((b) => {
      b.classList.remove("active");
      b.removeAttribute("aria-current");
    });
  }

  if (headerContext) headerContext.textContent = meta.context;

  views.patient.hidden = mode !== "patient";
  views.partner.hidden = mode !== "partner";
  views.clinician.hidden = mode !== "clinician";
  if (views.profile) views.profile.hidden = mode !== "profile";
  if (views.admin) views.admin.hidden = mode !== "admin";
  if (views.auth) views.auth.hidden = true;

  if (mode === "profile") {
    refreshProfile().then((user) => {
      if (!isAuthed()) return;
      if (user) {
        currentUser = user;
        applyUserChip(user);
        setAdminTabVisible(userIsAdmin(user));
      }
    });
  }
  if (mode === "admin") {
    if (!userIsAdmin()) {
      setMode("patient");
      return;
    }
    refreshAdmin();
  }
  if (mode === "patient") {
    // Keeps the in-progress selection; only redraws chips if the catalog changed.
    loadTags().then(() => refreshLogs());
  }
  if (mode === "partner") {
    refreshPartner();
  }
  if (mode === "clinician") {
    loadClinicianSummary();
  }

  // Scroll the app pane (body no longer scrolls when signed in)
  try {
    if (appEl) appEl.scrollTop = 0;
    window.scrollTo(0, 0);
  } catch {
    /* ignore */
  }
}

tabbar?.addEventListener("click", (e) => {
  if (!isAuthed()) {
    e.preventDefault();
    lockToAuth();
    return;
  }
  const btn = e.target.closest("button[data-mode]");
  if (!btn || btn.hidden || btn.hasAttribute("hidden")) return;
  e.preventDefault();
  setMode(btn.dataset.mode);
});

userChip?.addEventListener("click", () => {
  if (!isAuthed()) {
    lockToAuth();
    return;
  }
  setMode("profile");
});

/* ——— Auth tabs ——— */
function setAuthTab(which) {
  const panelSignin = document.getElementById("panel-signin");
  const panelSignup = document.getElementById("panel-signup");
  const panelLink = document.getElementById("panel-link");
  if (panelSignin) panelSignin.hidden = which !== "signin";
  if (panelSignup) panelSignup.hidden = which !== "signup";
  if (panelLink) panelLink.hidden = which !== "link";
  document.querySelectorAll(".auth-tab").forEach((t) => {
    const on = t.dataset.authTab === which;
    t.classList.toggle("active", on);
    t.setAttribute("aria-selected", on ? "true" : "false");
    t.setAttribute("tabindex", on ? "0" : "-1");
  });
  const st = document.getElementById("auth-status");
  if (st) {
    st.textContent = "";
    st.classList.remove("error");
  }
}

document.querySelectorAll(".auth-tab").forEach((t) => {
  t.addEventListener("click", () => setAuthTab(t.dataset.authTab));
});
bindTablistKeyboard(document.querySelector(".auth-tabs"), (tab) => setAuthTab(tab.dataset.authTab));

function authStatusEl() {
  return document.getElementById("auth-status");
}

function setAuthBusy(busy) {
  const discoverable = document.getElementById("btn-login-discoverable");
  const login = document.getElementById("btn-login");
  const reg = document.getElementById("btn-register");
  const link = document.getElementById("btn-link-device");
  if (discoverable) discoverable.disabled = busy;
  if (login) login.disabled = busy;
  if (reg) reg.disabled = busy;
  if (link) link.disabled = busy;
}

function friendlyAuthError(err) {
  const msg = err?.message || String(err);
  const detail = err?.data?.detail;
  // Help seeded users who need a first passkey
  if (/no passkeys/i.test(msg)) {
    return "No passkey yet — open Create account with this username (invite not required for existing demo accounts).";
  }
  if (/device code|add another passkey/i.test(msg)) {
    return msg;
  }
  if (detail) return `${msg}: ${detail}`;
  return msg;
}

/** Live-format xxxx-xxxx in code inputs */
function wireCodeInput(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.addEventListener("input", () => {
    const digits = normalizeCode(el.value);
    const caretAtEnd = el.selectionStart === el.value.length;
    el.value = digits.length > 4 ? `${digits.slice(0, 4)}-${digits.slice(4)}` : digits;
    if (caretAtEnd) el.setSelectionRange(el.value.length, el.value.length);
  });
}
wireCodeInput("signup-invite");
wireCodeInput("link-code");

document.getElementById("btn-register")?.addEventListener("click", async () => {
  const invite = normalizeCode(document.getElementById("signup-invite")?.value || "");
  const username = document.getElementById("signup-username").value.trim();
  const email = document.getElementById("signup-email").value.trim();
  const displayName = document.getElementById("signup-display-name").value.trim();
  const st = authStatusEl();
  st.classList.remove("error");

  if (!username || username.length < 3) {
    st.textContent = "Choose a username (at least 3 characters)";
    st.classList.add("error");
    return;
  }
  if (!email || !email.includes("@")) {
    st.textContent = "Enter a valid email address";
    st.classList.add("error");
    return;
  }
  if (!displayName) {
    st.textContent = "Enter a display name";
    st.classList.add("error");
    return;
  }
  // Invite is optional in the form: required only for brand-new usernames (server enforces).
  if (invite && invite.length !== 8) {
    st.textContent = "Invite code must be 8 digits (xxxx-xxxx), or leave blank for a pre-created account";
    st.classList.add("error");
    return;
  }

  setAuthBusy(true);
  st.textContent = "Creating passkey…";
  try {
    await registerPasskey({
      username,
      email,
      display_name: displayName,
      invite_code: invite,
      device_type: detectDeviceLabel(),
    });
    currentUser = await me();
    saveRememberedUsername(currentUser?.username || username);
    st.textContent = "Account ready";
    showApp();
  } catch (err) {
    st.textContent = friendlyAuthError(err);
    st.classList.add("error");
  } finally {
    setAuthBusy(false);
  }
});

document.getElementById("btn-link-device")?.addEventListener("click", async () => {
  const username = document.getElementById("link-username")?.value.trim() || "";
  const code = normalizeCode(document.getElementById("link-code")?.value || "");
  const st = authStatusEl();
  st.classList.remove("error");
  if (!username || username.length < 3) {
    st.textContent = "Enter your username";
    st.classList.add("error");
    return;
  }
  if (code.length !== 8) {
    st.textContent = "Enter the 8-digit device code (xxxx-xxxx)";
    st.classList.add("error");
    return;
  }
  setAuthBusy(true);
  st.textContent = "Creating passkey on this device…";
  try {
    await registerPasskey({
      username,
      device_link_code: code,
      device_type: detectDeviceLabel(),
    });
    currentUser = await me();
    saveRememberedUsername(currentUser?.username || username);
    st.textContent = "Device linked — you’re signed in";
    showApp();
  } catch (err) {
    st.textContent = friendlyAuthError(err);
    st.classList.add("error");
  } finally {
    setAuthBusy(false);
  }
});

document.getElementById("btn-toggle-username-login")?.addEventListener("click", () => {
  const box = document.getElementById("username-login-box");
  setUsernameFallbackOpen(Boolean(box?.hidden));
});

document.getElementById("btn-login-discoverable")?.addEventListener("click", async () => {
  const st = authStatusEl();
  st.classList.remove("error");
  setAuthBusy(true);
  st.textContent = "Waiting for passkey…";
  try {
    await loginPasskeyDiscoverable();
    currentUser = await me();
    saveRememberedUsername(currentUser?.username);
    st.textContent = "Signed in";
    showApp();
  } catch (err) {
    st.textContent = friendlyAuthError(err);
    st.classList.add("error");
  } finally {
    setAuthBusy(false);
  }
});

async function submitUsernameLogin() {
  const identifier = document.getElementById("login-identifier").value.trim();
  const st = authStatusEl();
  st.classList.remove("error");
  if (!identifier) {
    st.textContent = "Enter your username or email";
    st.classList.add("error");
    return;
  }
  setAuthBusy(true);
  st.textContent = "Waiting for passkey…";
  try {
    await loginPasskey(identifier);
    currentUser = await me();
    saveRememberedUsername(currentUser?.username);
    st.textContent = "Signed in";
    showApp();
  } catch (err) {
    st.textContent = friendlyAuthError(err);
    st.classList.add("error");
  } finally {
    setAuthBusy(false);
  }
}

document.getElementById("btn-login")?.addEventListener("click", submitUsernameLogin);
document.getElementById("login-identifier")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    submitUsernameLogin();
  }
});

document.getElementById("btn-logout")?.addEventListener("click", async () => {
  try {
    await logout();
  } catch {
    /* ignore */
  }
  lockToAuth("Logged out");
  setAuthTab("signin");
});

function paintVersion() {
  // Short pill for layout (long "+commit" was wrapping the header subtitle).
  // Full identity stays on title hover / long-press tooltip.
  const short = `v${APP_VERSION}`;
  const full =
    APP_COMMIT && APP_COMMIT !== "dev" ? `v${APP_VERSION}+${APP_COMMIT}` : short;
  // Version only in footer (not top bar)
  document.querySelectorAll("#app-version").forEach((el) => {
    el.textContent = short;
    el.title = `L5S1 ${full}`;
  });
  // Prefer server-reported version when available (matches container image)
  // and self-heal once per session if client assets lag behind the server.
  void runVersionGuard({
    clientVersion: APP_VERSION,
    clientCommit: APP_COMMIT,
  })
    .then((result) => {
      const data = result?.server;
      if (!data?.display && !data?.version) return;
      const product = data.version ? `v${data.version}` : short;
      const detail = data.display || product;
      const tip =
        `L5S1 ${detail}` + (data.build_time ? ` · built ${data.build_time}` : "");
      document.querySelectorAll("#app-version").forEach((el) => {
        el.textContent = product;
        el.title = tip;
      });
    })
    .catch(() => {});
}

paintVersion();

// Service worker -> page: a notification was tapped while the app was open.
navigator.serviceWorker?.addEventListener("message", (e) => {
  const d = e.data;
  if (!d || d.type !== "l5s1-open") return;
  applyRequestedMode(parseModeFromUrl(String(d.url || "")));
});

// Session restore
(async () => {
  try {
    currentUser = await me();
    saveRememberedUsername(currentUser?.username);
    showApp();
  } catch {
    lockToAuth();
    setAuthTab("signin");
  }
})();
