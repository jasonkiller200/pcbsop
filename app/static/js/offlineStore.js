/** IndexedDB 離線待傳佇列（outbox）+ 冪等 UUID。
 * 支援 M1 現場捕捉（multipart，含 lang / 標註 / 原圖）與 M3 工單步驟核對（JSON）。
 * 4xx 不可重試錯誤會隔離標記為 failed 而不阻塞後續佇列（避免 Head-of-Line Blocking）。
 */
const DB_NAME = "pcbsop_outbox";
const STORE = "items";
let syncInFlight = false;

/** 判斷錯誤是否屬於「網路中斷或伺服器未啟動（含反向代理 502/503/504）」 */
export function isServerUnreachableError(err) {
  if (typeof navigator !== "undefined" && !navigator.onLine) return true;
  if (!err) return false;
  if (err instanceof TypeError || err.name === "AbortError") return true;
  if (err.status === 502 || err.status === 503 || err.status === 504) return true;
  return false;
}

export function uuid() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (window.crypto && crypto.getRandomValues
      ? crypto.getRandomValues(new Uint8Array(1))[0]
      : Math.floor(Math.random() * 16)) & 15;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) {
        req.result.createObjectStore(STORE, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(req && req.result !== undefined ? req.result : undefined);
    t.onerror = () => reject(t.error);
  });
}

export async function outboxAdd(item) {
  await withStore("readwrite", (s) => s.put(item));
}

export async function outboxGetAll() {
  return (await withStore("readonly", (s) => s.getAll())) || [];
}

export async function outboxRemove(id) {
  await withStore("readwrite", (s) => s.delete(id));
}

function isNonRetryableStatus(status) {
  return status >= 400 && status < 500 && status !== 401 && status !== 408 && status !== 429;
}

/** 逐項同步 outbox 到伺服器（同一組 REST 端點 + client_uuid 冪等）。 */
export async function syncOutbox({ userId = null, retryFailed = false } = {}) {
  if (!navigator.onLine || syncInFlight) {
    return { synced: 0, failedStatus: null, quarantined: 0, lastError: null };
  }
  syncInFlight = true;
  let synced = 0;
  let failedStatus = null;
  let quarantined = 0;
  let lastError = null;
  try {
    const items = (await outboxGetAll()).sort((a, b) =>
      String(a.createdAt).localeCompare(String(b.createdAt)));
    for (const item of items) {
      if (item.userId != null && userId != null && item.userId !== userId) {
        continue;
      }
      if (item.status === "failed" && !retryFailed) {
        continue;
      }
      let res;
      try {
        if (item.kind === "workorder_check") {
          res = await fetch(
            `/api/work-orders/${item.workOrderId}/steps/${item.stepId}/check`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Requested-With": "fetch",
              },
              body: JSON.stringify(item.payload),
            }
          );
        } else {
          const fd = new FormData();
          fd.append("title", item.title);
          fd.append("content", item.content || "");
          if (item.lang) fd.append("lang", item.lang);
          if (Array.isArray(item.photoEntries) && item.photoEntries.length) {
            item.photoEntries.forEach((pe, idx) => {
              if (!pe || !pe.file) return;
              fd.append("photo", pe.file, pe.name || `step_${idx + 1}.jpg`);
              if (pe.annotation && Array.isArray(pe.annotation.shapes) && pe.annotation.shapes.length) {
                fd.append(`photo_ann_${idx}`, JSON.stringify(pe.annotation));
                if (pe.baseFile && pe.baseFile !== pe.file) {
                  fd.append(`photo_base_${idx}`, pe.baseFile, `base_${idx + 1}.jpg`);
                }
              }
            });
          } else if (Array.isArray(item.photos) && item.photos.length) {
            item.photos.forEach((blob, idx) => {
              if (blob) fd.append("photo", blob, `step_${idx + 1}.jpg`);
            });
          } else if (item.photo) {
            fd.append("photo", item.photo, item.photoName || "step.jpg");
          }
          fd.append("client_uuid", item.id);
          res = await fetch(`/api/sops/${item.sopId}/steps`, {
            method: "POST",
            headers: { "X-Requested-With": "fetch" },
            body: fd,
          });
        }
      } catch {
        break;
      }
      if (!res.ok) {
        let errMsg = `HTTP ${res.status}`;
        try {
          const d = await res.json();
          if (d && d.error) errMsg = d.error;
        } catch { /* 非 JSON */ }
        failedStatus = res.status;
        lastError = errMsg;
        if (res.status === 401) {
          break;
        }
        if (isNonRetryableStatus(res.status)) {
          await outboxAdd({
            ...item,
            status: "failed",
            lastError: errMsg,
            failedAt: new Date().toISOString(),
          });
          quarantined++;
          continue;
        }
        break;
      }
      await outboxRemove(item.id);
      synced++;
    }
  } finally {
    syncInFlight = false;
  }
  return { synced, failedStatus, quarantined, lastError };
}
