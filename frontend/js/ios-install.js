/**
 * Detection and dismissal persistence for the iPhone/iPad Safari
 * "Add to Home Screen" help card.
 * Pure helpers are unit-tested in frontend/tests/ios-install.test.js.
 */

export const IOS_A2HS_DISMISSED_KEY = "l5s1-ios-a2hs-dismissed";

const NON_SAFARI_IOS_RE =
  /CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo|GSA\/|YaBrowser|Focus\/|Brave|FBAN|FBAV|Instagram|Line\/|Twitter|LinkedInApp|Snapchat|MicroMessenger/i;

/**
 * True only in mobile iOS / iPadOS Safari when the PWA is NOT installed
 * (not running in standalone mode). Excludes desktop browsers, Android,
 * installed PWAs, and non-Safari iOS browsers / in-app webviews.
 */
export function isIOSSafariNotInstalled(env = {}) {
  const ua = String(env.userAgent ?? globalThis?.navigator?.userAgent ?? "");
  const platform = String(env.platform ?? globalThis?.navigator?.platform ?? "");
  const maxTouchPoints = Number(
    env.maxTouchPoints ?? globalThis?.navigator?.maxTouchPoints ?? 0
  );
  const standalone =
    env.standalone !== undefined
      ? Boolean(env.standalone)
      : Boolean(globalThis?.navigator?.standalone);
  const matchMediaFn =
    typeof env.matchMedia === "function"
      ? env.matchMedia
      : typeof globalThis?.window?.matchMedia === "function"
        ? (q) => globalThis.window.matchMedia(q)
        : null;

  if (standalone) return false;
  try {
    if (matchMediaFn && matchMediaFn("(display-mode: standalone)")?.matches) {
      return false;
    }
  } catch {
    /* ignore */
  }

  const isClassicIOS = /iPhone|iPad|iPod/i.test(ua) && !/IEMobile|Windows Phone/i.test(ua);
  const isIPadOSDesktopUA =
    (/Macintosh/i.test(ua) || platform === "MacIntel") && maxTouchPoints > 1;
  if (!isClassicIOS && !isIPadOSDesktopUA) return false;

  // Must look like genuine Safari (AppleWebKit + Version/ + Safari/), not a third-party browser.
  if (!/AppleWebKit/i.test(ua) || !/Safari/i.test(ua) || !/Version\/[\d.]+/i.test(ua)) {
    return false;
  }
  if (NON_SAFARI_IOS_RE.test(ua)) return false;

  return true;
}

/** Read whether the user already dismissed the iOS install card on this device. */
export function isIOSHelpDismissed(storage = globalThis?.localStorage) {
  try {
    return storage?.getItem?.(IOS_A2HS_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

/** Remember dismissal locally on this device. */
export function dismissIOSHelp(storage = globalThis?.localStorage) {
  try {
    storage?.setItem?.(IOS_A2HS_DISMISSED_KEY, "1");
  } catch {
    /* private mode or storage unavailable */
  }
}

/** Whether the iPhone "Add to Home Screen" help card should be shown right now. */
export function shouldShowIOSInstallHelp(env = {}, storage = globalThis?.localStorage) {
  if (isIOSHelpDismissed(storage)) return false;
  return isIOSSafariNotInstalled(env);
}

/** Wire the DOM card + dismiss button once. */
export function initIOSInstallHelpCard(
  cardEl = document.getElementById("ios-install-card"),
  dismissBtnEl = document.getElementById("btn-dismiss-ios-install")
) {
  if (!cardEl) return;
  const show = shouldShowIOSInstallHelp();
  cardEl.hidden = !show;
  if (dismissBtnEl && !dismissBtnEl.dataset.wired) {
    dismissBtnEl.dataset.wired = "1";
    dismissBtnEl.addEventListener("click", () => {
      dismissIOSHelp();
      cardEl.hidden = true;
    });
  }
}
