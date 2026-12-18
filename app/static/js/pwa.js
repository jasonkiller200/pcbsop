/** M4 PWA 模組（比照 moto）：Service Worker 註冊與新版本自動切換、安裝 App 按鈕、離線狀態 badge、重連／前景自動同步 outbox。 */
import { state } from "./state.js";
import { outboxGetAll } from "./offlineStore.js";
import { t } from "./ui/i18n.js";

let pwaInitialized = false;
let onReconnectHandler = null;
let deferredInstallPrompt = null;
let probeInFlight = false;
const HEALTH_PROBE_INTERVAL_MS = 30000;
const HEALTH_PROBE_TIMEOUT_MS = 3000;

function shouldRegisterSw() {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
    return false;
  }
  if (!window.isSecureContext) {
    return false;
  }
  const params = new URLSearchParams(window.location.search);
  if (params.get("pwa") === "1") return true;
  const host = window.location.hostname;
  return host !== "localhost" && host !== "127.0.0.1";
}

function registerServiceWorker() {
  if (!shouldRegisterSw()) return;
  const hadController = Boolean(navigator.serviceWorker.controller);
  let refreshing = false;

  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController || refreshing) return;
    // 若使用者正在標註、開啟彈窗或有未儲存草稿，避免自動重整造成資料遺失
    if (document.querySelector(".ann-backdrop, .modal-backdrop")) return;
    if (typeof window.__pcbsopHasUnsavedWork === "function" && window.__pcbsopHasUnsavedWork()) return;
    refreshing = true;
    window.location.reload();
  });

  const register = () => {
    navigator.serviceWorker
      .register("/sw.js", { scope: "/" })
      .then((reg) => {
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") {
            reg.update().catch(() => {});
          }
        });
      })
      .catch((err) => {
        console.warn("[PWA] Service Worker 註冊失敗：", err);
      });
  };
  if (document.readyState === "complete") {
    register();
  } else {
    window.addEventListener("load", register, { once: true });
  }
}

function initInstallButton() {
  const btn = document.getElementById("install-app-btn");
  if (!btn) return;

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    btn.classList.remove("hidden");
  });

  btn.addEventListener("click", async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    btn.classList.add("hidden");
  });

  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    btn.classList.add("hidden");
  });
}

export async function clearApiCache() {
  if (typeof window === "undefined" || !("caches" in window)) return;
  try {
    const keys = await window.caches.keys();
    await Promise.all(
      keys
        .filter((k) => k.startsWith("pcbsop-data-") || k.startsWith("pcbsop-media-"))
        .map((k) => window.caches.delete(k))
    );
  } catch {
    // 忽略快取清除錯誤
  }
}

export function updateOfflineBadge() {
  const badge = document.getElementById("offline-badge");
  const online = typeof navigator !== "undefined" ? navigator.onLine : true;
  state.online = online;
  if (!badge) return;
  badge.textContent = t("offlineBadge");
  badge.classList.toggle("hidden", online);
}

export async function probeServerAndSync() {
  if (probeInFlight || !onReconnectHandler) return;
  if (typeof navigator !== "undefined" && !navigator.onLine) return;
  if (!state.me) return;
  let pending = [];
  try {
    pending = await outboxGetAll();
  } catch {
    return;
  }
  if (!pending.length) return;

  probeInFlight = true;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), HEALTH_PROBE_TIMEOUT_MS);
  try {
    const res = await fetch("/api/health", {
      cache: "no-store",
      signal: ctrl.signal,
    });
    if (res.ok) {
      await onReconnectHandler();
    }
  } catch {
    // 伺服器尚未上線，待下次切回前景或輪詢重試
  } finally {
    clearTimeout(timer);
    probeInFlight = false;
  }
}

export function initPwa({ onReconnect } = {}) {
  onReconnectHandler = onReconnect || onReconnectHandler;
  if (pwaInitialized) {
    updateOfflineBadge();
    return;
  }
  pwaInitialized = true;

  registerServiceWorker();
  initInstallButton();
  updateOfflineBadge();

  window.addEventListener("online", async () => {
    updateOfflineBadge();
    await probeServerAndSync();
  });

  window.addEventListener("offline", () => {
    updateOfflineBadge();
  });

  // 手機切回前景（含 iOS/Android 主畫面 PWA 重啟）時，自動偵測伺服器上線並同步 outbox
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      probeServerAndSync();
    }
  });
  window.addEventListener("focus", () => {
    probeServerAndSync();
  });

  // 頁面停留於前景且 outbox 有待傳資料時，定時探測 /api/health（outbox 空時零網路請求）
  window.setInterval(() => {
    if (document.visibilityState === "visible") {
      probeServerAndSync();
    }
  }, HEALTH_PROBE_INTERVAL_MS);

  window.addEventListener("langchange", () => {
    updateOfflineBadge();
  });
}
