/** 最小 REST API 封裝（M1 起擴充 outbox 同步）。 */

export async function api(path, { method = "GET", body, headers = {} } = {}) {
  const opts = { method, headers: { ...headers } };
  if (body !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(path, opts);
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      if (data && data.error) msg = data.error;
    } catch { /* 非 JSON 回應 */ }
    throw new Error(msg);
  }
  if (res.status === 204) return null;
  return res.json();
}