/**
 * PCB 裝配 SOP — Service Worker（沿用 moto 模式）
 *
 * 由 Flask `/sw.js` 路由提供並於伺服器端注入：
 *   __CACHE_VERSION__  static/ 與 index.html 內容雜湊
 *   __PRECACHE_URLS__  App Shell 清單（/、manifest、icon、所有 css/js）
 *
 * 快取策略：
 *   - App Shell（/ 與 /static/*）：Cache-First
 *   - GET API（/api/*，排除 health/backup/translate/status/export.csv）：Network-First（4s 逾時）→ 快取回退
 *   - /media/*：Stale-While-Revalidate（LRU 上限 300）
 *   - 寫入（POST/PUT/DELETE）與列印頁面：不攔截，直接走網路
 */

const CACHE_VERSION = "__CACHE_VERSION__";
const PRECACHE_URLS = __PRECACHE_URLS__;

const SHELL_CACHE = `pcbsop-shell-${CACHE_VERSION}`;
const DATA_CACHE = "pcbsop-data-v1";
const MEDIA_CACHE = "pcbsop-media-v1";
const MEDIA_MAX_ENTRIES = 300;
const NETWORK_TIMEOUT_MS = 4000;

// 不快取的即時／敏感 GET API 路徑
const NO_CACHE_API_PATTERNS = [
  /^\/api\/health$/,
  /^\/api\/me$/,
  /^\/api\/users/,
  /^\/api\/admin\//,
  /^\/api\/backup$/,
  /^\/api\/translate\/status$/,
  /\/export\.csv$/,
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      await cache.addAll(PRECACHE_URLS.map((u) => new Request(u, { cache: "reload" })));
      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([SHELL_CACHE, DATA_CACHE, MEDIA_CACHE]);
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => k.startsWith("pcbsop-") && !keep.has(k))
          .map((k) => caches.delete(k))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  // 寫入請求（POST / PUT / DELETE 等）一律不攔截
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const path = url.pathname;

  // 頁面導覽（/ 或 /login）走 App Shell
  if (req.mode === "navigate" && (path === "/" || path === "/login")) {
    event.respondWith(shellFirst(new Request("/")));
    return;
  }

  // App Shell 靜態資源：Cache-First
  if (path.startsWith("/static/") || path === "/manifest.webmanifest") {
    event.respondWith(shellFirst(req));
    return;
  }

  // 媒體照片：Stale-While-Revalidate + LRU 300
  if (path.startsWith("/media/")) {
    event.respondWith(staleWhileRevalidateMedia(event, req));
    return;
  }

  // GET API：Network-First（4s 逾時）→ 快取回退
  if (path.startsWith("/api/") && !NO_CACHE_API_PATTERNS.some((re) => re.test(path))) {
    event.respondWith(networkFirstData(req));
    return;
  }
});

async function shellFirst(req) {
  const cache = await caches.open(SHELL_CACHE);
  const hit = await cache.match(req, { ignoreSearch: true });
  if (hit) return hit;
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch {
    return new Response("離線中，且此資源尚未快取", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
}

function fetchWithTimeout(req, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  return fetch(req, { signal: ctrl.signal }).finally(() => clearTimeout(timer));
}

async function networkFirstData(req) {
  const cache = await caches.open(DATA_CACHE);
  try {
    const res = await fetchWithTimeout(req, NETWORK_TIMEOUT_MS);
    if (res.ok) {
      await cache.put(req, res.clone());
      return res;
    }
    // 反向代理（如 Tailscale Serve）在後端未啟動時會回 502/503/504，回退快取
    if (res.status >= 502 && res.status <= 504) {
      const hit = await cache.match(req);
      if (hit) return hit;
    }
    return res;
  } catch {
    const hit = await cache.match(req);
    if (hit) return hit;
    return new Response(
      JSON.stringify({ error: "離線中，且此資料尚未快取", offline: true }),
      {
        status: 503,
        headers: { "Content-Type": "application/json; charset=utf-8", "X-SW-Offline": "1" },
      }
    );
  }
}

async function staleWhileRevalidateMedia(event, req) {
  const cache = await caches.open(MEDIA_CACHE);
  const hit = await cache.match(req);
  const update = fetch(req)
    .then(async (res) => {
      if (res.ok) {
        await cache.put(req, res.clone());
        await trimCache(cache, MEDIA_MAX_ENTRIES);
      }
      return res;
    })
    .catch(() => null);

  if (hit) {
    event.waitUntil(update);
    return hit;
  }
  const res = await update;
  return res || new Response("", { status: 504 });
}

async function trimCache(cache, maxEntries) {
  const keys = await cache.keys();
  const excess = keys.length - maxEntries;
  for (let i = 0; i < excess; i++) {
    await cache.delete(keys[i]);
  }
}
