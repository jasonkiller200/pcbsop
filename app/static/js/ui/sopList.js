/** SOP 清單（多人私有隔離與授權徽章 + Bento 統計磚 + SOP 兩段式防呆刪除輔助）。 */
import { api } from "../api.js";
import { icon } from "../icons.js";
import { state } from "../state.js";
import { confirmModal } from "./modal.js";
import { pickLang, t } from "./i18n.js";

let lastSops = [];
let lastOnOpen = null;
let wiredLang = false;

export function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

/**
 * 刪除 SOP 兩段式防呆確認：
 * 1. 先確認是否永久刪除整份 SOP
 * 2. 若後端回 409 (has_work_orders)：admin 可二次確認 ?force=1 強制連同工單刪除；一般擁有者顯示提示
 */
export async function deleteSopWithConfirm(sop, { showToast, onDeleted } = {}) {
  if (!sop) return false;
  const displayTitle = pickLang(sop, "title") || sop.title_zh || `#${sop.id}`;
  const ok = await confirmModal({
    title: t("deleteSopConfirmTitle"),
    message: t("deleteSopConfirmMsg", { title: displayTitle }),
    confirmText: t("confirmDeleteBtn"),
    cancelText: t("cancel"),
    danger: true,
  });
  if (!ok) return false;

  try {
    await api(`/api/sops/${sop.id}`, { method: "DELETE" });
    if (showToast) showToast(t("sopDeletedToast"));
    if (onDeleted) await onDeleted();
    return true;
  } catch (err) {
    if (err.status === 409 && err.data && err.data.code === "has_work_orders") {
      const count = err.data.work_order_count || 0;
      if (err.data.can_force) {
        const forceOk = await confirmModal({
          title: t("deleteSopHasWoTitle"),
          message: t("deleteSopHasWoAdminMsg", { title: displayTitle, count }),
          confirmText: t("forceDeleteSopBtn"),
          cancelText: t("cancel"),
          danger: true,
        });
        if (!forceOk) return false;
        try {
          await api(`/api/sops/${sop.id}?force=1`, { method: "DELETE" });
          if (showToast) showToast(t("sopDeletedToast"));
          if (onDeleted) await onDeleted();
          return true;
        } catch (forceErr) {
          if (showToast) showToast(t("deleteFailedToast", { msg: forceErr.message }), true);
          return false;
        }
      } else {
        if (showToast) {
          showToast(t("deleteSopHasWoOwnerMsg", { count }), true);
        }
        return false;
      }
    }
    if (showToast) showToast(t("deleteFailedToast", { msg: err.message }), true);
    return false;
  }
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

function buildAccessBadgesHtml(s) {
  const meId = state.me?.id;
  const chips = [];
  if (s.owner_id && meId && s.owner_id === meId) {
    chips.push(`<span class="access-chip is-mine">${escapeHtml(t("accessBadgeMine"))}</span>`);
  } else if (s.my_access === "edit") {
    chips.push(`<span class="access-chip is-collab">${escapeHtml(t("accessBadgeCollab"))}</span>`);
  } else if (s.my_access === "execute") {
    chips.push(`<span class="access-chip">${escapeHtml(t("accessBadgeSharedRead"))}</span>`);
  }
  if (s.is_public) {
    chips.push(`<span class="access-chip is-public">${escapeHtml(t("accessBadgePublic"))}</span>`);
  }
  return chips.join("");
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
    const accessHtml = buildAccessBadgesHtml(s);

    const ownerPart = s.owner_name ? t("sopOwnerMeta", { name: s.owner_name }) : "";
    const editorPart =
      s.updated_by_name && s.updated_by_name !== s.owner_name
        ? t("sopUpdatedByMeta", { name: s.updated_by_name })
        : "";
    const metaParts = [
      escapeHtml(t("sopStepsCount", { count: s.step_count || 0 })),
      ownerPart ? escapeHtml(ownerPart) : "",
      editorPart ? escapeHtml(editorPart) : "",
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
          ${accessHtml}
          <span class="sop-card-sub muted">${metaParts}</span>
        </div>
      </div>
      <div class="sop-card-right">
        <span class="${badgeCls}">${escapeHtml(badgeText)}</span>
        <span class="sop-card-arrow" aria-hidden="true">${icon("chevronRight", 18)}</span>
      </div>`;
    card.addEventListener("click", () => {
      if (lastOnOpen) lastOnOpen(s.id, s);
    });
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        if (lastOnOpen) lastOnOpen(s.id, s);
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
