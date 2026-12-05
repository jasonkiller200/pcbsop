/** M4 PWA 模組（比照 moto）：Service Worker 註冊與新版本自動切換、安裝 App 按鈕、離線狀態 badge、重連自動同步 outbox。 */
import { state } from "./state.js";
import { t } from "./ui/i18n.js";

let pwaInitialized = false;
let onReconnectHandler = null;
let deferredInstallPrompt = null;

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
    // 若使用者沒有開啟標註器或確認彈窗，於新 SW 接管時自動重新載入最新介面
    if (document.querySelector(".ann-backdrop, .modal-backdrop")) return;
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
        .filter((k) => k.startsWith("pcbsop-data-"))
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
    if (onReconnectHandler) {
      try {
        await onReconnectHandler();
      } catch {
        // 同步錯誤由呼叫端處理
      }
    }
  });

  window.addEventListener("offline", () => {
    updateOfflineBadge();
  });

  window.addEventListener("langchange", () => {
    updateOfflineBadge();
  });
}
