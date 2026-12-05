/** 最小 REST API 封裝（M1 起擴充 outbox 同步，並附加 HTTP status 與 JSON data 供衝突／防呆彈窗使用）。 */

export async function api(path, { method = "GET", body, headers = {} } = {}) {
  const opts = { method, headers: { ...headers } };
  if (body !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(path, opts);
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    let data = null;
    try {
      data = await res.json();
      if (data && data.error) msg = data.error;
    } catch { /* 非 JSON 回應 */ }
    const err = new Error(msg);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  if (res.status === 204) return null;
  return res.json();
}
