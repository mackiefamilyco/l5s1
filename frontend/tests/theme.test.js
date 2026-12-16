import test from "node:test";
import assert from "node:assert/strict";
import {
  TEXT_SIZE_STORAGE_KEY,
  THEME_COLORS,
  THEME_STORAGE_KEY,
  normalizeTextSizePref,
  normalizeThemePref,
  readTextSizePreference,
  readThemePreference,
  resolveTheme,
  themeColorFor,
  writeTextSizePreference,
  writeThemePreference,
} from "../js/theme.js";

test("normalizeThemePref accepts auto/light/dark and defaults unknown values to auto", () => {
  assert.equal(normalizeThemePref("auto"), "auto");
  assert.equal(normalizeThemePref("LIGHT"), "light");
  assert.equal(normalizeThemePref(" dark "), "dark");
  assert.equal(normalizeThemePref(""), "auto");
  assert.equal(normalizeThemePref(null), "auto");
  assert.equal(normalizeThemePref("sepia"), "auto");
});

test("resolveTheme follows system preference only when set to auto", () => {
  assert.equal(resolveTheme("auto", true), "dark");
  assert.equal(resolveTheme("auto", false), "light");
  assert.equal(resolveTheme("light", true), "light");
  assert.equal(resolveTheme("dark", false), "dark");
  assert.equal(resolveTheme("invalid", true), "dark");
});

test("themeColorFor returns matching meta theme-color hex", () => {
  assert.equal(themeColorFor("dark"), THEME_COLORS.dark);
  assert.equal(themeColorFor("light"), THEME_COLORS.light);
  assert.notEqual(THEME_COLORS.dark, THEME_COLORS.light);
});

test("readThemePreference and writeThemePreference round-trip and tolerate storage errors", () => {
  const bag = new Map();
  const fakeStorage = {
    getItem: (k) => (bag.has(k) ? bag.get(k) : null),
    setItem: (k, v) => bag.set(k, String(v)),
  };
  assert.equal(readThemePreference(fakeStorage), "auto");
  assert.equal(writeThemePreference("dark", fakeStorage), "dark");
  assert.equal(bag.get(THEME_STORAGE_KEY), "dark");
  assert.equal(readThemePreference(fakeStorage), "dark");
  assert.equal(writeThemePreference("bogus", fakeStorage), "auto");
  assert.equal(readThemePreference(fakeStorage), "auto");

  const brokenStorage = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("quota");
    },
  };
  assert.equal(readThemePreference(brokenStorage), "auto");
  assert.equal(writeThemePreference("dark", brokenStorage), "dark");
});

test("text size preference normalizes, persists, and tolerates storage errors", () => {
  assert.equal(normalizeTextSizePref("large"), "large");
  assert.equal(normalizeTextSizePref(" LARGE "), "large");
  assert.equal(normalizeTextSizePref("normal"), "normal");
  assert.equal(normalizeTextSizePref("huge"), "normal");
  assert.equal(normalizeTextSizePref(null), "normal");

  const bag = new Map();
  const fakeStorage = {
    getItem: (k) => (bag.has(k) ? bag.get(k) : null),
    setItem: (k, v) => bag.set(k, String(v)),
  };
  assert.equal(readTextSizePreference(fakeStorage), "normal");
  assert.equal(writeTextSizePreference("large", fakeStorage), "large");
  assert.equal(bag.get(TEXT_SIZE_STORAGE_KEY), "large");
  assert.equal(readTextSizePreference(fakeStorage), "large");

  const brokenStorage = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("quota");
    },
  };
  assert.equal(readTextSizePreference(brokenStorage), "normal");
  assert.equal(writeTextSizePreference("large", brokenStorage), "large");
});
