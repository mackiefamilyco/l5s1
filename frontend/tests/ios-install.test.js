import test from "node:test";
import assert from "node:assert/strict";
import {
  IOS_A2HS_DISMISSED_KEY,
  dismissIOSHelp,
  isIOSHelpDismissed,
  isIOSSafariNotInstalled,
  shouldShowIOSInstallHelp,
} from "../js/ios-install.js";

const IPHONE_SAFARI_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
const IPAD_DESKTOP_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15";
const IPHONE_CHROME_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1";
const IPHONE_FIREFOX_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/133.0 Mobile/15E148 Safari/605.1.15";
const IPHONE_EDGE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/131.0.2903.51 Mobile/15E148 Safari/605.1.15";
const ANDROID_CHROME_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

const noStandaloneMM = () => ({ matches: false });
const standaloneMM = (q) => ({ matches: q === "(display-mode: standalone)" });

test("isIOSSafariNotInstalled returns true for iPhone and iPadOS Safari when not installed", () => {
  assert.equal(
    isIOSSafariNotInstalled({
      userAgent: IPHONE_SAFARI_UA,
      platform: "iPhone",
      maxTouchPoints: 5,
      standalone: false,
      matchMedia: noStandaloneMM,
    }),
    true
  );

  assert.equal(
    isIOSSafariNotInstalled({
      userAgent: IPAD_DESKTOP_UA,
      platform: "MacIntel",
      maxTouchPoints: 5,
      standalone: false,
      matchMedia: noStandaloneMM,
    }),
    true
  );
});

test("isIOSSafariNotInstalled returns false when installed, on desktop, Android, or non-Safari iOS", () => {
  // Installed via navigator.standalone
  assert.equal(
    isIOSSafariNotInstalled({
      userAgent: IPHONE_SAFARI_UA,
      standalone: true,
      matchMedia: noStandaloneMM,
    }),
    false
  );

  // Installed via display-mode: standalone
  assert.equal(
    isIOSSafariNotInstalled({
      userAgent: IPHONE_SAFARI_UA,
      standalone: false,
      matchMedia: standaloneMM,
    }),
    false
  );

  // Desktop macOS Safari (maxTouchPoints === 0)
  assert.equal(
    isIOSSafariNotInstalled({
      userAgent: IPAD_DESKTOP_UA,
      platform: "MacIntel",
      maxTouchPoints: 0,
      standalone: false,
      matchMedia: noStandaloneMM,
    }),
    false
  );

  // Non-Safari iOS browsers & Android
  for (const ua of [IPHONE_CHROME_UA, IPHONE_FIREFOX_UA, IPHONE_EDGE_UA, ANDROID_CHROME_UA]) {
    assert.equal(
      isIOSSafariNotInstalled({
        userAgent: ua,
        maxTouchPoints: 5,
        standalone: false,
        matchMedia: noStandaloneMM,
      }),
      false
    );
  }
});

test("dismissIOSHelp persists locally and hides the help card", () => {
  const bag = new Map();
  const storage = {
    getItem: (k) => (bag.has(k) ? bag.get(k) : null),
    setItem: (k, v) => bag.set(k, String(v)),
  };
  const env = {
    userAgent: IPHONE_SAFARI_UA,
    standalone: false,
    matchMedia: noStandaloneMM,
  };

  assert.equal(isIOSHelpDismissed(storage), false);
  assert.equal(shouldShowIOSInstallHelp(env, storage), true);

  dismissIOSHelp(storage);
  assert.equal(bag.get(IOS_A2HS_DISMISSED_KEY), "1");
  assert.equal(isIOSHelpDismissed(storage), true);
  assert.equal(shouldShowIOSInstallHelp(env, storage), false);

  // Broken storage fails safely without throwing
  const broken = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("quota");
    },
  };
  assert.equal(isIOSHelpDismissed(broken), false);
  dismissIOSHelp(broken);
});
