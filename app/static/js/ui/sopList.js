/** SOP 清單（M1 + M4 全模式 i18n）。 */
import { api } from "../api.js";
import { pickLang, t } from "./i18n.js";

let lastSops = [];
let lastOnOpen = null;
let wiredLang = false;

export function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

export function renderSopList(sops, onOpen) {
  lastSops = sops || [];
  if (onOpen) lastOnOpen = onOpen;
  if (!wiredLang && typeof window !== "undefined") {
    wiredLang = true;
    window.addEventListener("langchange", () => {
      const view = document.getElementById("sop-list-view");
      if (view && !view.classList.contains("hidden") && lastOnOpen) {
        renderSopList(lastSops, lastOnOpen);
      }
    });
  }

  const el = document.getElementById("sop-list");
  if (!el) return;
  el.innerHTML = "";
  if (!lastSops.length) {
    el.innerHTML = `<p class="empty-tip">${escapeHtml(t("emptySopList"))}</p>`;
    return;
  }
  for (const s of lastSops) {
    const card = document.createElement("div");
    card.className = "sop-card";
    card.setAttribute("role", "button");
    card.tabIndex = 0;
    const sub = [
      s.machine_model ? escapeHtml(s.machine_model) : null,
      escapeHtml(t("sopStepsCount", { count: s.step_count || 0 })),
      (s.updated_at || "").slice(0, 16).replace("T", " "),
    ].filter(Boolean).join(" ・ ");
    const badgeText = s.status === "published" && s.current_revision
      ? t("sopStatusPublished", { rev: s.current_revision })
      : t("sopStatusDraft");
    const displayTitle = pickLang(s, "title");
    card.innerHTML = `
      <div class="sop-card-title">${escapeHtml(displayTitle)}</div>
      <div class="sop-card-sub muted">${sub}</div>
      <span class="badge">${escapeHtml(badgeText)}</span>`;
    card.addEventListener("click", () => {
      if (lastOnOpen) lastOnOpen(s.id);
    });
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        if (lastOnOpen) lastOnOpen(s.id);
      }
    });
    el.appendChild(card);
  }
}

export async function loadSops(onOpen) {
  const sops = await api("/api/sops");
  renderSopList(sops, onOpen);
  return sops;
}
