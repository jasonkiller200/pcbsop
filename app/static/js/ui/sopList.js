/** SOP 清單（M1 + M4 全模式 i18n + Bento 統計磚與工程銘牌卡）。 */
import { api } from "../api.js";
import { icon } from "../icons.js";
import { pickLang, t } from "./i18n.js";

let lastSops = [];
let lastOnOpen = null;
let wiredLang = false;

export function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

function renderSopStats(sops) {
  const strip = document.getElementById("sop-stats-strip");
  if (!strip) return;
  const total = sops.length;
  const published = sops.filter((s) => s.status === "published" && Number(s.current_revision || 0) > 0).length;
  const drafts = total - published;

  strip.classList.remove("hidden");
  strip.innerHTML = `
    <div class="bento-stat-card">
      <div class="bento-stat-top"><span>${escapeHtml(t("statTotalSops"))}</span>${icon("layers", 15)}</div>
      <div class="bento-stat-val">${total}</div>
    </div>
    <div class="bento-stat-card tone-emerald">
      <div class="bento-stat-top"><span>${escapeHtml(t("statPublishedSops"))}</span>${icon("checkCircle", 15)}</div>
      <div class="bento-stat-val">${published}</div>
    </div>
    <div class="bento-stat-card tone-warn">
      <div class="bento-stat-top"><span>${escapeHtml(t("statDraftSops"))}</span>${icon("edit", 15)}</div>
      <div class="bento-stat-val">${drafts}</div>
    </div>
  `;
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

  renderSopStats(lastSops);

  const el = document.getElementById("sop-list");
  if (!el) return;
  el.innerHTML = "";
  if (!lastSops.length) {
    el.innerHTML = `
      <div class="empty-state-card">
        <span class="empty-state-icon">${icon("layers", 22)}</span>
        <p class="empty-tip">${escapeHtml(t("emptySopList"))}</p>
      </div>`;
    return;
  }
  for (const s of lastSops) {
    const isPub = s.status === "published" && Number(s.current_revision || 0) > 0;
    const card = document.createElement("div");
    card.className = `sop-card ${isPub ? "is-published" : "is-draft"}`;
    card.setAttribute("role", "button");
    card.tabIndex = 0;

    const modelHtml = s.machine_model
      ? `<span class="model-chip">${escapeHtml(s.machine_model)}</span>`
      : "";
    const metaParts = [
      escapeHtml(t("sopStepsCount", { count: s.step_count || 0 })),
      (s.updated_at || "").slice(0, 16).replace("T", " "),
    ].filter(Boolean).join(" · ");

    const badgeText = isPub
      ? t("sopStatusPublished", { rev: s.current_revision })
      : t("sopStatusDraft");
    const badgeCls = isPub ? "badge badge-published" : "badge badge-draft";
    const displayTitle = pickLang(s, "title");

    card.innerHTML = `
      <div class="sop-card-body">
        <div class="sop-card-title">${escapeHtml(displayTitle)}</div>
        <div class="sop-card-meta-row">
          ${modelHtml}
          <span class="sop-card-sub muted">${metaParts}</span>
        </div>
      </div>
      <div class="sop-card-right">
        <span class="${badgeCls}">${escapeHtml(badgeText)}</span>
        <span class="sop-card-arrow" aria-hidden="true">${icon("chevronRight", 18)}</span>
      </div>`;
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
