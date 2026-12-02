/** SOP 清單（M1）。 */
import { api } from "../api.js";

export function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

export function renderSopList(sops, onOpen) {
  const el = document.getElementById("sop-list");
  el.innerHTML = "";
  if (!sops.length) {
    el.innerHTML = '<p class="empty-tip">還沒有 SOP。按「＋ 新建 SOP」開始。</p>';
    return;
  }
  for (const s of sops) {
    const card = document.createElement("div");
    card.className = "sop-card";
    const sub = [
      s.machine_model ? escapeHtml(s.machine_model) : null,
      `${s.step_count || 0} 個步驟`,
      (s.updated_at || "").slice(0, 16).replace("T", " "),
    ].filter(Boolean).join(" ・ ");
    const badgeText = s.status === "published" && s.current_revision
      ? `v${s.current_revision} 已發佈`
      : "草稿";
    card.innerHTML = `
      <div class="sop-card-title">${escapeHtml(s.title_zh)}</div>
      <div class="sop-card-sub muted">${sub}</div>
      <span class="badge">${badgeText}</span>`;
    card.addEventListener("click", () => onOpen(s.id));
    el.appendChild(card);
  }
}

export async function loadSops(onOpen) {
  const sops = await api("/api/sops");
  renderSopList(sops, onOpen);
  return sops;
}