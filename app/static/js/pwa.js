/** M4 PWA 模組：Service Worker 註冊、頂欄離線狀態 badge、重連自動同步 outbox。 */
import { state } from "./state.js";
import { t } from "./ui/i18n.js";

let pwaInitialized = false;
let onReconnectHandler = null;

function shouldRegisterSw() {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
    return false;
  }
  const params = new URLSearchParams(window.location.search);
  if (params.get("pwa") === "1") return true;
  const host = window.location.hostname;
  return host !== "localhost" && host !== "127.0.0.1";
}

function registerServiceWorker() {
  if (!shouldRegisterSw()) return;
  const register = () => {
    navigator.serviceWorker
      .register("/sw.js", { scope: "/" })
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
