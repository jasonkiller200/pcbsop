/**
 * 深淺雙主題切換管理（Precision Industrial Console）：
 * - 儲存於 localStorage("pcbsop_theme")，未設定時跟隨系統 prefers-color-scheme
 * - 同步更新 <html data-theme="light|dark">、<meta name="theme-color"> 與所有 .js-theme-toggle 按鈕
 */
import { icon } from "../icons.js";
import { t } from "./i18n.js";

const STORAGE_THEME_KEY = "pcbsop_theme";
const THEME_COLOR_LIGHT = "#0f172a";
const THEME_COLOR_DARK = "#070b14";

export function getTheme() {
  if (typeof document !== "undefined") {
    const attr = document.documentElement.dataset.theme;
    if (attr === "dark" || attr === "light") return attr;
  }
  if (typeof localStorage !== "undefined") {
    const saved = localStorage.getItem(STORAGE_THEME_KEY);
    if (saved === "dark" || saved === "light") return saved;
  }
  if (typeof window !== "undefined" && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
    return "dark";
  }
  return "light";
}

export function applyTheme(theme, { persist = false } = {}) {
  const resolved = theme === "dark" ? "dark" : "light";
  if (persist && typeof localStorage !== "undefined") {
    localStorage.setItem(STORAGE_THEME_KEY, resolved);
  }
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = resolved;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute("content", resolved === "dark" ? THEME_COLOR_DARK : THEME_COLOR_LIGHT);
    }
  }
  syncThemeButtons();
  return resolved;
}

export function toggleTheme() {
  const next = getTheme() === "dark" ? "light" : "dark";
  return applyTheme(next, { persist: true });
}

export function syncThemeButtons() {
  if (typeof document === "undefined") return;
  const isDark = getTheme() === "dark";
  const label = t(isDark ? "themeToLight" : "themeToDark");
  const glyph = icon(isDark ? "sun" : "moon", 16);
  document.querySelectorAll(".js-theme-toggle").forEach((btn) => {
    btn.setAttribute("aria-pressed", isDark ? "true" : "false");
    btn.setAttribute("aria-label", label);
    btn.title = label;
    btn.innerHTML = glyph;
  });
}

export function initTheme() {
  applyTheme(getTheme(), { persist: false });
  if (typeof document !== "undefined") {
    document.querySelectorAll(".js-theme-toggle").forEach((btn) => {
      if (btn.dataset.themeWired === "1") return;
      btn.dataset.themeWired = "1";
      btn.addEventListener("click", () => toggleTheme());
    });
  }
  if (typeof window !== "undefined") {
    window.addEventListener("langchange", () => syncThemeButtons());
    if (window.matchMedia) {
      const mq = window.matchMedia("(prefers-color-scheme: dark)");
      const onChange = (e) => {
        if (typeof localStorage !== "undefined" && localStorage.getItem(STORAGE_THEME_KEY)) return;
        applyTheme(e.matches ? "dark" : "light", { persist: false });
      };
      if (typeof mq.addEventListener === "function") mq.addEventListener("change", onChange);
    }
  }
}
