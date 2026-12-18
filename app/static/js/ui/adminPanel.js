/**
 * 管理員後台（Admin Console）：
 * 1. 帳號審核與線外付費授權管理（待審核開通、效期 +30d/+1y/永久快捷設定、SOP 配額、AI 開關、對帳備註、密碼重設）
 * 2. 全站 SOP 開放權限矩陣與集中管理（建立者檢視、全站公開開關、指定使用者「唯讀＋執行工單」或「共同編輯」、強制刪除 SOP）
 */
import { api } from "../api.js";
import { icon } from "../icons.js";
import { state } from "../state.js";
import { confirmModal } from "./modal.js";
import { deleteSopWithConfirm, escapeHtml } from "./sopList.js";
import { pickLang, t } from "./i18n.js";

let activeSubtab = "users"; // 'users' | 'permissions' | 'mail'
let cachedUsers = [];
let cachedSops = [];
let cachedMailCfg = null;
let userSearchQuery = "";
let userStatusFilter = "all";
let sopSearchQuery = "";
let adminCallbacks = { showToast: null, onOpenSop: null };
let wiredLang = false;

function getFocusable(root) {
  return Array.from(
    root.querySelectorAll(
      'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  ).filter((el) => !el.classList.contains("hidden"));
}

function mountModal(innerHtml) {
  const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  backdrop.innerHTML = `<div class="modal-card modal-wide" role="dialog" aria-modal="true">${innerHtml}</div>`;
  document.body.appendChild(backdrop);

  const card = backdrop.querySelector(".modal-card");
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKeyDown, true);
    backdrop.remove();
    if (prevFocus && typeof prevFocus.focus === "function" && document.contains(prevFocus)) {
      prevFocus.focus();
    }
  };

  const onKeyDown = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key === "Tab") {
      const list = getFocusable(card);
      if (!list.length) return;
      const first = list[0];
      const last = list[list.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  document.addEventListener("keydown", onKeyDown, true);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });

  return { backdrop, card, close };
}

function addDaysIso(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export function updatePendingNavBadge(pendingCount) {
  const badge = document.getElementById("nav-admin-badge");
  if (!badge) return;
  const n = Number(pendingCount || 0);
  badge.textContent = String(n);
  badge.classList.toggle("hidden", n <= 0);
}

export async function refreshPendingBadgeSilently() {
  if (!state.me || state.me.role !== "admin") {
    updatePendingNavBadge(0);
    return;
  }
  try {
    const users = await api("/api/users");
    if (Array.isArray(users)) {
      cachedUsers = users;
      const cnt = users.filter((u) => u.status === "pending").length;
      updatePendingNavBadge(cnt);
    }
  } catch {
    // 離線時忽略
  }
}

async function reloadAdminData() {
  const [users, sops, mailCfg] = await Promise.all([
    api("/api/users"),
    api("/api/sops"),
    api("/api/admin/mail-config").catch(() => null),
  ]);
  cachedUsers = Array.isArray(users) ? users : [];
  cachedSops = Array.isArray(sops) ? sops : [];
  cachedMailCfg = mailCfg;
  const pendingCnt = cachedUsers.filter((u) => u.status === "pending").length;
  updatePendingNavBadge(pendingCnt);
}

function openUserLicenseModal(user = null, { approveMode = false } = {}) {
  const isCreate = !user;
  const isSelf = user && state.me && user.id === state.me.id;
  const titleText = isCreate
    ? t("adminCreateUserTitle")
    : approveMode
      ? t("adminApproveUserTitle", { username: user.username })
      : t("adminEditUserTitle", { username: user.username });

  const initStatus = isCreate ? "active" : approveMode ? "active" : user.status || "active";
  const initRole = isCreate ? "author" : user.role || "author";
  const initExpires = isCreate ? "" : user.expires_at || "";
  const initMaxSops = isCreate || user.max_sops == null ? "" : String(user.max_sops);
  const initAi = isCreate ? true : user.ai_enabled !== false;

  const html = `
    <div class="modal-head-row">
      <h3 class="modal-title">${icon("shield", 18)} <span>${escapeHtml(titleText)}</span></h3>
      <button type="button" id="adm-u-x" class="btn-ghost" aria-label="${escapeHtml(t("closeBtnLabel"))}">${icon("x", 18)}</button>
    </div>
    <form id="adm-user-form" class="modal-scroll-body">
      <div class="admin-form-grid">
        <label>
          <span>${escapeHtml(t("loginUsername"))}</span>
          <input id="adm-u-username" value="${escapeHtml(user?.username || "")}" ${isCreate ? "required minlength=\"3\"" : "disabled"}>
        </label>
        <label>
          <span>${escapeHtml(t("regDisplayName"))}</span>
          <input id="adm-u-display" value="${escapeHtml(user?.display_name || "")}" placeholder="${escapeHtml(t("regDisplayNamePlaceholder"))}">
        </label>
        <label>
          <span>${escapeHtml(t("regEmail"))}</span>
          <input type="email" id="adm-u-email" value="${escapeHtml(user?.email || "")}" placeholder="${escapeHtml(t("regEmailPlaceholder"))}">
        </label>
        <label>
          <span>${escapeHtml(t("regOrgName"))}</span>
          <input id="adm-u-org" value="${escapeHtml(user?.org_name || "")}" placeholder="${escapeHtml(t("regOrgPlaceholder"))}">
        </label>
        <label>
          <span>${escapeHtml(t("regContact"))}</span>
          <input id="adm-u-contact" value="${escapeHtml(user?.contact_info || "")}" placeholder="${escapeHtml(t("regContactPlaceholder"))}">
        </label>
        <label>
          <span>${escapeHtml(t("adminRoleLabel"))}</span>
          <select id="adm-u-role" ${isSelf ? "disabled" : ""}>
            <option value="author" ${initRole === "author" ? "selected" : ""}>${escapeHtml(t("role_author"))}</option>
            <option value="operator" ${initRole === "operator" ? "selected" : ""}>${escapeHtml(t("role_operator"))}</option>
            <option value="admin" ${initRole === "admin" ? "selected" : ""}>${escapeHtml(t("role_admin"))}</option>
          </select>
        </label>
        <label>
          <span>${escapeHtml(t("adminStatusLabel"))}</span>
          <select id="adm-u-status" ${isSelf ? "disabled" : ""}>
            <option value="active" ${initStatus === "active" ? "selected" : ""}>${escapeHtml(t("adminStatus_active"))}</option>
            <option value="pending" ${initStatus === "pending" ? "selected" : ""}>${escapeHtml(t("adminStatus_pending"))}</option>
            <option value="suspended" ${initStatus === "suspended" ? "selected" : ""}>${escapeHtml(t("adminStatus_suspended"))}</option>
          </select>
        </label>
      </div>

      <div class="admin-license-box">
        <div class="admin-form-grid">
          <label>
            <span>${escapeHtml(t("adminExpiresLabel"))}</span>
            <input type="date" id="adm-u-expires" value="${escapeHtml(initExpires)}">
            <div class="preset-btn-row">
              <button type="button" class="preset-chip-btn" data-days="30">${escapeHtml(t("adminPreset30d"))}</button>
              <button type="button" class="preset-chip-btn" data-days="365">${escapeHtml(t("adminPreset1y"))}</button>
              <button type="button" class="preset-chip-btn" data-days="0">${escapeHtml(t("adminPresetClear"))}</button>
            </div>
          </label>
          <label>
            <span>${escapeHtml(t("adminMaxSopsLabel"))}</span>
            <input type="number" min="0" step="1" id="adm-u-max-sops" value="${escapeHtml(initMaxSops)}" placeholder="${escapeHtml(t("adminMaxSopsUnlimited"))}">
          </label>
        </div>

        <label class="admin-form-full checkbox-inline-row">
          <input type="checkbox" id="adm-u-ai" ${initAi ? "checked" : ""}>
          <span>${escapeHtml(t("adminAiEnabledLabel"))}</span>
        </label>

        <label class="admin-form-full">
          <span>${escapeHtml(t("adminBillingNoteLabel"))}</span>
          <textarea id="adm-u-billing" rows="2" placeholder="${escapeHtml(t("adminBillingNotePlaceholder"))}">${escapeHtml(user?.billing_note || "")}</textarea>
        </label>

        <label class="admin-form-full">
          <span>${escapeHtml(isCreate ? t("regPasswordHint") : t("adminResetPwLabel"))}</span>
          <input type="password" id="adm-u-pw" ${isCreate ? "required minlength=\"6\"" : ""} placeholder="${escapeHtml(isCreate ? "" : t("adminResetPwPlaceholder"))}" autocomplete="new-password">
        </label>
      </div>

      <div class="modal-actions" style="margin-top:16px">
        <button type="button" id="adm-u-cancel" class="btn-ghost">${escapeHtml(t("cancel"))}</button>
        <button type="submit" id="adm-u-save" class="btn-cta">${icon("check", 15)}<span>${escapeHtml(t("adminSaveUserBtn"))}</span></button>
      </div>
    </form>
  `;

  const { card, close } = mountModal(html);
  const expiresInput = card.querySelector("#adm-u-expires");
  const saveBtn = card.querySelector("#adm-u-save");

  card.querySelector("#adm-u-x").addEventListener("click", close);
  card.querySelector("#adm-u-cancel").addEventListener("click", close);

  card.querySelectorAll(".preset-chip-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const days = Number(btn.dataset.days || 0);
      expiresInput.value = days > 0 ? addDaysIso(days) : "";
    });
  });

  card.querySelector("#adm-user-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const maxRaw = card.querySelector("#adm-u-max-sops").value.trim();
    const pwRaw = card.querySelector("#adm-u-pw").value;
    const body = {
      display_name: card.querySelector("#adm-u-display").value.trim(),
      email: card.querySelector("#adm-u-email").value.trim() || null,
      org_name: card.querySelector("#adm-u-org").value.trim() || null,
      contact_info: card.querySelector("#adm-u-contact").value.trim() || null,
      role: card.querySelector("#adm-u-role").value,
      status: card.querySelector("#adm-u-status").value,
      expires_at: expiresInput.value.trim() || null,
      max_sops: maxRaw === "" ? null : Number(maxRaw),
      ai_enabled: card.querySelector("#adm-u-ai").checked,
      billing_note: card.querySelector("#adm-u-billing").value.trim() || null,
    };
    if (isCreate) {
      body.username = card.querySelector("#adm-u-username").value.trim();
      body.password = pwRaw;
    } else if (pwRaw) {
      body.password = pwRaw;
    }

    saveBtn.disabled = true;
    try {
      if (isCreate) {
        await api("/api/users", { method: "POST", body });
      } else {
        await api(`/api/users/${user.id}`, { method: "PUT", body });
      }
      if (adminCallbacks.showToast) adminCallbacks.showToast(t("adminUserSavedToast"));
      close();
      await reloadAdminData();
      renderAdminPanel();
    } catch (err) {
      if (adminCallbacks.showToast) adminCallbacks.showToast(err.message, true);
      saveBtn.disabled = false;
    }
  });

  const firstInput = isCreate
    ? card.querySelector("#adm-u-username")
    : card.querySelector("#adm-u-expires");
  if (firstInput) firstInput.focus();
}

async function openSopPermissionsModal(sop) {
  let permData;
  try {
    permData = await api(`/api/sops/${sop.id}/permissions`);
  } catch (err) {
    if (adminCallbacks.showToast) adminCallbacks.showToast(err.message, true);
    return;
  }

  const grantMap = new Map();
  for (const g of permData.grants || []) {
    grantMap.set(Number(g.user_id), g.access_level);
  }

  // 列出除 admin 與該 SOP 建立者以外的啟用中／待開通帳號
  const candidates = cachedUsers.filter(
    (u) => u.role !== "admin" && u.id !== permData.owner_id
  );

  const userRowsHtml = candidates.length
    ? candidates
        .map((u) => {
          const curLvl = grantMap.get(u.id) || "none";
          const canEditOption = u.role !== "operator";
          const orgTag = u.org_name ? ` · ${escapeHtml(u.org_name)}` : "";
          return `
            <div class="perm-user-row ${curLvl !== "none" ? "has-grant" : ""}" data-uid="${u.id}" data-search="${escapeHtml(
              `${u.username} ${u.display_name || ""} ${u.org_name || ""}`.toLowerCase()
            )}">
              <div>
                <div style="font-weight:700;font-size:14px">${escapeHtml(u.display_name || u.username)} <span class="admin-item-handle">@${escapeHtml(u.username)}</span></div>
                <div class="muted" style="font-size:12px">${escapeHtml(t(`role_${u.role}`))}${orgTag}</div>
              </div>
              <select class="perm-level-select" data-uid="${u.id}">
                <option value="none" ${curLvl === "none" ? "selected" : ""}>${escapeHtml(t("adminPermLevel_none"))}</option>
                <option value="execute" ${curLvl === "execute" ? "selected" : ""}>${escapeHtml(t("adminPermLevel_execute"))}</option>
                ${
                  canEditOption
                    ? `<option value="edit" ${curLvl === "edit" ? "selected" : ""}>${escapeHtml(
                        t("adminPermLevel_edit")
                      )}</option>`
                    : ""
                }
              </select>
            </div>
          `;
        })
        .join("")
    : `<p class="empty-tip">${escapeHtml(t("adminPermNoOtherUsers"))}</p>`;

  const displayTitle = pickLang(sop, "title") || sop.title_zh;
  const html = `
    <div class="modal-head-row">
      <h3 class="modal-title">${icon("globe", 18)} <span>${escapeHtml(t("adminPermModalTitle", { title: displayTitle }))}</span></h3>
      <button type="button" id="perm-modal-x" class="btn-ghost" aria-label="${escapeHtml(t("closeBtnLabel"))}">${icon("x", 18)}</button>
    </div>
    <div class="modal-scroll-body">
      <div class="muted" style="font-size:13px;margin-bottom:10px">
        ${escapeHtml(t("sopOwnerMeta", { name: permData.owner_name || "—" }))}
      </div>
      <div class="perm-public-card">
        <label class="checkbox-inline-row" style="font-weight:700;font-size:14px">
          <input type="checkbox" id="perm-is-public" ${permData.is_public ? "checked" : ""}>
          <span>${escapeHtml(t("adminPermPublicToggle"))}</span>
        </label>
        <div class="muted" style="font-size:12.5px;margin-top:4px">${escapeHtml(t("adminPermPublicHint"))}</div>
      </div>
      ${
        candidates.length > 3
          ? `<input type="search" id="perm-user-filter" class="admin-search-input" style="width:100%;margin-bottom:8px" placeholder="${escapeHtml(
              t("adminSearchUsersPlaceholder")
            )}">`
          : ""
      }
      <div id="perm-user-list" class="perm-user-list">${userRowsHtml}</div>
    </div>
    <div class="modal-actions">
      <button type="button" id="perm-cancel-btn" class="btn-ghost">${escapeHtml(t("cancel"))}</button>
      <button type="button" id="perm-save-btn" class="btn-cta">${icon("check", 15)}<span>${escapeHtml(t("adminSaveUserBtn"))}</span></button>
    </div>
  `;

  const { card, close } = mountModal(html);
  card.querySelector("#perm-modal-x").addEventListener("click", close);
  card.querySelector("#perm-cancel-btn").addEventListener("click", close);

  card.querySelectorAll(".perm-level-select").forEach((sel) => {
    sel.addEventListener("change", () => {
      const row = sel.closest(".perm-user-row");
      if (row) row.classList.toggle("has-grant", sel.value !== "none");
    });
  });

  const filterInput = card.querySelector("#perm-user-filter");
  if (filterInput) {
    filterInput.addEventListener("input", () => {
      const q = filterInput.value.trim().toLowerCase();
      card.querySelectorAll(".perm-user-row").forEach((row) => {
        const hay = row.dataset.search || "";
        row.classList.toggle("hidden", Boolean(q && !hay.includes(q)));
      });
    });
  }

  const saveBtn = card.querySelector("#perm-save-btn");
  saveBtn.addEventListener("click", async () => {
    const is_public = card.querySelector("#perm-is-public").checked;
    const grants = [];
    card.querySelectorAll(".perm-level-select").forEach((sel) => {
      if (sel.value !== "none") {
        grants.push({
          user_id: Number(sel.dataset.uid),
          access_level: sel.value,
        });
      }
    });
    saveBtn.disabled = true;
    try {
      await api(`/api/sops/${sop.id}/permissions`, {
        method: "PUT",
        body: { is_public, grants },
      });
      if (adminCallbacks.showToast) adminCallbacks.showToast(t("adminPermSavedToast"));
      close();
      await reloadAdminData();
      renderAdminPanel();
    } catch (err) {
      if (adminCallbacks.showToast) adminCallbacks.showToast(err.message, true);
      saveBtn.disabled = false;
    }
  });
}

function renderUsersTabHtml() {
  const q = userSearchQuery.trim().toLowerCase();
  const pendingCnt = cachedUsers.filter((u) => u.status === "pending").length;
  const pendingBanner =
    pendingCnt > 0
      ? `<div class="admin-pending-alert">${icon("alert", 18)}<span>${escapeHtml(
          t("adminPendingBanner", { count: pendingCnt })
        )}</span></div>`
      : "";

  const cardsHtml = cachedUsers.length
    ? cachedUsers
        .map((u) => {
          const isSelf = state.me && u.id === state.me.id;
          const hay = [
            u.username,
            u.display_name,
            u.email,
            u.org_name,
            u.contact_info,
            u.billing_note,
          ]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
          const matchStatus = userStatusFilter === "all" || u.status === userStatusFilter;
          const matchQuery = !q || hay.includes(q);
          const hiddenCls = matchStatus && matchQuery ? "" : " hidden";
          const stCls =
            u.status === "pending"
              ? "st-pending"
              : u.status === "suspended"
                ? "st-suspended"
                : "st-active";
          const expiredBadge =
            u.status === "active" && u.is_expired
              ? `<span class="status-pill st-expired">${escapeHtml(t("adminExpiredTag"))}</span>`
              : "";
          const expText = u.expires_at ? u.expires_at : t("adminExpiresPermanent");
          const maxText =
            u.max_sops == null
              ? `${u.owned_sop_count || 0} / ${t("adminMaxSopsUnlimited")}`
              : t("adminQuotaUsed", { used: u.owned_sop_count || 0, max: u.max_sops });
          const aiText = u.ai_enabled !== false ? "AI: ON" : "AI: OFF";

          const metaParts = [
            u.email ? `<span class="admin-meta-item">${icon("mail", 14)}<span>${escapeHtml(u.email)}</span></span>` : "",
            u.org_name ? `<span class="admin-meta-item">${icon("building", 14)}<span>${escapeHtml(u.org_name)}</span></span>` : "",
            u.contact_info ? `<span class="admin-meta-item">${icon("phone", 14)}<span>${escapeHtml(u.contact_info)}</span></span>` : "",
            `${escapeHtml(t("adminRoleLabel"))}: ${escapeHtml(t(`role_${u.role}`))}`,
            `${escapeHtml(t("adminExpiresLabel").split("（")[0].split("(")[0].trim())}: ${escapeHtml(expText)}`,
            `SOP: ${escapeHtml(maxText)}`,
            escapeHtml(aiText),
          ].filter(Boolean);

          const billingHtml = u.billing_note
            ? `<div class="admin-billing-note">${icon("key", 13)} ${escapeHtml(u.billing_note)}</div>`
            : "";

          const primaryActionBtn =
            u.status === "pending"
              ? `<button type="button" class="btn-cta adm-approve-btn" data-uid="${u.id}">${icon("check", 15)}<span>${escapeHtml(
                  t("adminApproveBtn")
                )}</span></button>`
              : `<button type="button" class="btn-ghost adm-edit-btn" data-uid="${u.id}">${icon("edit", 15)}<span>${escapeHtml(
                  t("adminEditLicenseBtn")
                )}</span></button>`;

          const delBtn = !isSelf
            ? `<button type="button" class="btn-danger-ghost adm-del-user-btn" data-uid="${u.id}" title="${escapeHtml(
                t("confirmDeleteBtn")
              )}">${icon("trash", 15)}</button>`
            : "";

          return `
            <div class="admin-user-card ${u.status === "pending" ? "is-pending" : ""}${hiddenCls}" data-search="${escapeHtml(hay)}" data-status="${escapeHtml(u.status)}">
              <div class="admin-item-main">
                <div class="admin-item-head">
                  <span class="admin-item-title">${escapeHtml(u.display_name || u.username)}</span>
                  <span class="admin-item-handle">@${escapeHtml(u.username)}</span>
                  <span class="status-pill ${stCls}">${escapeHtml(t(`adminStatus_${u.status}`))}</span>
                  ${expiredBadge}
                </div>
                <div class="admin-meta-grid">${metaParts.map((p) => `<span>${p}</span>`).join("")}</div>
                ${billingHtml}
              </div>
              <div class="admin-item-actions">
                ${primaryActionBtn}
                ${delBtn}
              </div>
            </div>
          `;
        })
        .join("")
    : `<p class="empty-tip">—</p>`;

  return `
    ${pendingBanner}
    <div class="admin-toolbar">
      <div class="admin-toolbar-filters">
        <input type="search" id="adm-user-search" class="admin-search-input" value="${escapeHtml(
          userSearchQuery
        )}" placeholder="${escapeHtml(t("adminSearchUsersPlaceholder"))}">
        <select id="adm-user-status-filter" class="admin-filter-select">
          <option value="all" ${userStatusFilter === "all" ? "selected" : ""}>${escapeHtml(t("adminFilterAll"))}</option>
          <option value="pending" ${userStatusFilter === "pending" ? "selected" : ""}>${escapeHtml(t("adminStatus_pending"))}</option>
          <option value="active" ${userStatusFilter === "active" ? "selected" : ""}>${escapeHtml(t("adminStatus_active"))}</option>
          <option value="suspended" ${userStatusFilter === "suspended" ? "selected" : ""}>${escapeHtml(t("adminStatus_suspended"))}</option>
        </select>
      </div>
      <button type="button" id="adm-new-user-btn" class="btn-primary">${icon("userPlus", 16)}<span>${escapeHtml(t("adminNewUserBtn"))}</span></button>
    </div>
    <div class="admin-card-list">${cardsHtml}</div>
  `;
}

function renderPermissionsTabHtml() {
  const q = sopSearchQuery.trim().toLowerCase();
  const cardsHtml = cachedSops.length
    ? cachedSops
        .map((s) => {
          const hay = [s.title_zh, s.title_en, s.machine_model, s.owner_name]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
          const hiddenCls = !q || hay.includes(q) ? "" : " hidden";
          const isPub = s.status === "published" && Number(s.current_revision || 0) > 0;
          const revLabel = isPub
            ? t("sopStatusPublished", { rev: s.current_revision })
            : t("sopStatusDraft");
          const visChip = s.is_public
            ? `<span class="access-chip is-public">${escapeHtml(t("accessBadgePublic"))}</span>`
            : `<span class="access-chip">${escapeHtml(t("accessBadgePrivate"))}</span>`;
          const sharedChip =
            Number(s.shared_count || 0) > 0
              ? `<span class="access-chip is-collab">${escapeHtml(
                  t("adminSopSharedSummary", { count: s.shared_count })
                )}</span>`
              : "";
          const modelChip = s.machine_model
            ? `<span class="model-chip">${escapeHtml(s.machine_model)}</span>`
            : "";

          const metaParts = [
            escapeHtml(t("sopOwnerMeta", { name: s.owner_name || "—" })),
            escapeHtml(t("sopStepsCount", { count: s.step_count || 0 })),
            `${escapeHtml(t("statTotalWorkOrders"))}: ${Number(s.work_order_count || 0)}`,
          ].join(" · ");

          return `
            <div class="admin-sop-card${hiddenCls}" data-search="${escapeHtml(hay)}">
              <div class="admin-item-main">
                <div class="admin-item-head">
                  <span class="admin-item-title">${escapeHtml(pickLang(s, "title"))}</span>
                  ${modelChip}
                  <span class="badge ${isPub ? "badge-published" : "badge-draft"}">${escapeHtml(revLabel)}</span>
                  ${visChip}
                  ${sharedChip}
                </div>
                <div class="admin-meta-grid"><span>${metaParts}</span></div>
              </div>
              <div class="admin-item-actions">
                <button type="button" class="btn-ghost adm-open-sop-btn" data-sid="${s.id}">${icon("edit", 15)}<span>${escapeHtml(
                  t("adminOpenSopBtn")
                )}</span></button>
                <button type="button" class="btn-primary adm-perm-sop-btn" data-sid="${s.id}">${icon("users", 15)}<span>${escapeHtml(
                  t("adminConfigPermBtn")
                )}</span></button>
                <button type="button" class="btn-danger-ghost adm-del-sop-btn" data-sid="${s.id}" title="${escapeHtml(
                  t("deleteSopBtn")
                )}">${icon("trash", 15)}</button>
              </div>
            </div>
          `;
        })
        .join("")
    : `<p class="empty-tip">${escapeHtml(t("emptySopList"))}</p>`;

  return `
    <div class="admin-toolbar">
      <div class="admin-toolbar-filters">
        <input type="search" id="adm-sop-search" class="admin-search-input" value="${escapeHtml(
          sopSearchQuery
        )}" placeholder="${escapeHtml(t("adminSearchSopsPlaceholder"))}">
      </div>
    </div>
    <div class="admin-card-list">${cardsHtml}</div>
  `;
}

function renderMailTabHtml() {
  const c = cachedMailCfg || {
    enabled: false,
    provider: "smtp",
    ready: false,
    smtp_host: "smtp.gmail.com",
    smtp_port: 587,
    smtp_user: "",
    has_password: false,
    masked_password: "",
    webhook_url: "",
    has_webhook_secret: false,
    masked_webhook_secret: "",
    sender_name: "PCB 鑽孔機裝配 SOP 系統",
    admin_notify_email: "",
    notify_on_register: true,
    notify_on_approve: true,
  };

  const isWebhook = (c.provider || "smtp") === "webhook";
  const readyLabel = isWebhook ? t("adminMailStatusWebhookReady") : t("adminMailStatusReady");
  const statusPill = c.ready
    ? `<span class="status-pill st-active">${icon("checkCircle", 13)} ${escapeHtml(readyLabel)}</span>`
    : `<span class="status-pill st-pending">${escapeHtml(t("adminMailStatusOff"))}</span>`;

  const passHint = c.has_password
    ? `<span class="muted" style="font-size:12px;font-weight:400">${escapeHtml(
        t("adminMailPassKeepHint", { masked: c.masked_password })
      )}</span>`
    : "";

  const wsecHint = c.has_webhook_secret
    ? `<span class="muted" style="font-size:12px;font-weight:400">${escapeHtml(
        t("adminMailPassKeepHint", { masked: c.masked_webhook_secret })
      )}</span>`
    : "";

  return `
    <form id="adm-mail-form" class="admin-user-card" style="flex-direction:column;align-items:stretch;gap:16px">
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px">
        <label class="checkbox-inline-row" style="font-weight:700;font-size:15px">
          <input type="checkbox" id="adm-mail-enabled" ${c.enabled ? "checked" : ""}>
          <span>${escapeHtml(t("adminMailEnabledLabel"))}</span>
        </label>
        ${statusPill}
      </div>

      <div class="admin-form-grid">
        <label class="admin-form-full">
          <span>${escapeHtml(t("adminMailProviderLabel"))}</span>
          <select id="adm-mail-provider">
            <option value="smtp" ${!isWebhook ? "selected" : ""}>${escapeHtml(t("adminMailProviderSmtp"))}</option>
            <option value="webhook" ${isWebhook ? "selected" : ""}>${escapeHtml(t("adminMailProviderWebhook"))}</option>
          </select>
        </label>

        <label class="adm-smtp-field${isWebhook ? " hidden" : ""}">
          <span>${escapeHtml(t("adminMailHostLabel"))}</span>
          <input id="adm-mail-host" value="${escapeHtml(c.smtp_host || "smtp.gmail.com")}" ${isWebhook ? "" : "required"}>
        </label>
        <label class="adm-smtp-field${isWebhook ? " hidden" : ""}">
          <span>${escapeHtml(t("adminMailPortLabel"))}</span>
          <input type="number" id="adm-mail-port" value="${escapeHtml(String(c.smtp_port || 587))}" ${isWebhook ? "" : "required"}>
        </label>
        <label class="adm-smtp-field${isWebhook ? " hidden" : ""}">
          <span>${escapeHtml(t("adminMailUserLabel"))}</span>
          <input type="email" id="adm-mail-user" value="${escapeHtml(c.smtp_user || "")}" placeholder="example@gmail.com">
        </label>
        <label class="adm-smtp-field${isWebhook ? " hidden" : ""}">
          <span>${escapeHtml(t("adminMailPassLabel"))}</span>
          <input type="password" id="adm-mail-pass" placeholder="${escapeHtml(t("adminMailPassPlaceholder"))}" autocomplete="new-password">
          ${passHint}
        </label>

        <label class="admin-form-full adm-webhook-field${isWebhook ? "" : " hidden"}">
          <span>${escapeHtml(t("adminMailWebhookUrlLabel"))}</span>
          <input type="url" id="adm-mail-webhook-url" value="${escapeHtml(c.webhook_url || "")}" placeholder="${escapeHtml(t("adminMailWebhookUrlPlaceholder"))}">
        </label>
        <label class="admin-form-full adm-webhook-field${isWebhook ? "" : " hidden"}">
          <span>${escapeHtml(t("adminMailWebhookSecretLabel"))}</span>
          <input type="password" id="adm-mail-webhook-secret" placeholder="${escapeHtml(t("adminMailWebhookSecretPlaceholder"))}" autocomplete="new-password">
          ${wsecHint}
          <span class="muted" style="font-size:12px;font-weight:400">${escapeHtml(t("adminMailWebhookHint"))}</span>
        </label>

        <label>
          <span>${escapeHtml(t("adminMailSenderLabel"))}</span>
          <input id="adm-mail-sender" value="${escapeHtml(c.sender_name || "")}">
        </label>
        <label>
          <span>${escapeHtml(t("adminMailAdminToLabel"))}</span>
          <input type="email" id="adm-mail-admin-to" value="${escapeHtml(c.admin_notify_email || "")}" placeholder="example@gmail.com">
        </label>
      </div>

      <div class="admin-license-box" style="margin-top:0">
        <label class="admin-form-full checkbox-inline-row">
          <input type="checkbox" id="adm-mail-notify-reg" ${c.notify_on_register ? "checked" : ""}>
          <span>${escapeHtml(t("adminMailNotifyReg"))}</span>
        </label>
        <label class="admin-form-full checkbox-inline-row">
          <input type="checkbox" id="adm-mail-notify-approve" ${c.notify_on_approve ? "checked" : ""}>
          <span>${escapeHtml(t("adminMailNotifyApprove"))}</span>
        </label>
      </div>

      <div style="display:flex;flex-wrap:wrap;justify-content:flex-end;gap:10px">
        <button type="button" id="adm-mail-test-btn" class="btn-ghost">${icon("mail", 15)}<span id="adm-mail-test-label">${escapeHtml(t("adminMailTestBtn"))}</span></button>
        <button type="submit" id="adm-mail-save-btn" class="btn-cta">${icon("save", 15)}<span>${escapeHtml(t("adminMailSaveBtn"))}</span></button>
      </div>
    </form>
  `;
}

export function renderAdminPanel() {
  const root = document.getElementById("admin-view");
  if (!root) return;

  const totalUsers = cachedUsers.length;
  const pendingUsers = cachedUsers.filter((u) => u.status === "pending").length;
  const activeUsers = cachedUsers.filter((u) => u.status === "active" && !u.is_expired).length;
  const totalSops = cachedSops.length;

  root.innerHTML = `
    <div class="view-head">
      <h2>${escapeHtml(t("modeAdminTitle"))}</h2>
    </div>
    <div class="bento-stats-grid cols-4">
      <div class="bento-stat-card">
        <div class="bento-stat-top"><span>${escapeHtml(t("adminStatUsers"))}</span></div>
        <div class="bento-stat-val">${totalUsers}</div>
      </div>
      <div class="bento-stat-card tone-warn">
        <div class="bento-stat-top"><span>${escapeHtml(t("adminStatPending"))}</span></div>
        <div class="bento-stat-val">${pendingUsers}</div>
      </div>
      <div class="bento-stat-card tone-emerald">
        <div class="bento-stat-top"><span>${escapeHtml(t("adminStatActive"))}</span></div>
        <div class="bento-stat-val">${activeUsers}</div>
      </div>
      <div class="bento-stat-card">
        <div class="bento-stat-top"><span>${escapeHtml(t("adminStatSops"))}</span></div>
        <div class="bento-stat-val">${totalSops}</div>
      </div>
    </div>

    <div class="admin-subtabs" role="tablist">
      <button type="button" class="admin-subtab ${activeSubtab === "users" ? "active" : ""}" data-tab="users">
        ${icon("shield", 16)}<span>${escapeHtml(t("adminTabUsers"))}</span>
        ${pendingUsers > 0 ? `<span class="nav-badge">${pendingUsers}</span>` : ""}
      </button>
      <button type="button" class="admin-subtab ${activeSubtab === "permissions" ? "active" : ""}" data-tab="permissions">
        ${icon("globe", 16)}<span>${escapeHtml(t("adminTabPermissions"))}</span>
      </button>
      <button type="button" class="admin-subtab ${activeSubtab === "mail" ? "active" : ""}" data-tab="mail">
        ${icon("mail", 16)}<span>${escapeHtml(t("adminTabMail"))}</span>
      </button>
    </div>

    <div id="admin-tab-body">
      ${
        activeSubtab === "users"
          ? renderUsersTabHtml()
          : activeSubtab === "permissions"
            ? renderPermissionsTabHtml()
            : renderMailTabHtml()
      }
    </div>
  `;

  root.querySelectorAll(".admin-subtab").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeSubtab = btn.dataset.tab;
      renderAdminPanel();
    });
  });

  if (activeSubtab === "users") {
    const applyUserFilter = () => {
      const q = userSearchQuery.trim().toLowerCase();
      root.querySelectorAll(".admin-user-card").forEach((card) => {
        const hay = card.dataset.search || "";
        const st = card.dataset.status || "";
        const ok = (userStatusFilter === "all" || st === userStatusFilter) && (!q || hay.includes(q));
        card.classList.toggle("hidden", !ok);
      });
    };
    const searchEl = root.querySelector("#adm-user-search");
    if (searchEl) {
      searchEl.addEventListener("input", () => {
        userSearchQuery = searchEl.value;
        applyUserFilter();
      });
    }
    const statusEl = root.querySelector("#adm-user-status-filter");
    if (statusEl) {
      statusEl.addEventListener("change", () => {
        userStatusFilter = statusEl.value;
        applyUserFilter();
      });
    }
    const newBtn = root.querySelector("#adm-new-user-btn");
    if (newBtn) {
      newBtn.addEventListener("click", () => openUserLicenseModal(null));
    }
    root.querySelectorAll(".adm-approve-btn").forEach((b) => {
      b.addEventListener("click", () => {
        const u = cachedUsers.find((x) => x.id === Number(b.dataset.uid));
        if (u) openUserLicenseModal(u, { approveMode: true });
      });
    });
    root.querySelectorAll(".adm-edit-btn").forEach((b) => {
      b.addEventListener("click", () => {
        const u = cachedUsers.find((x) => x.id === Number(b.dataset.uid));
        if (u) openUserLicenseModal(u, { approveMode: false });
      });
    });
    root.querySelectorAll(".adm-del-user-btn").forEach((b) => {
      b.addEventListener("click", async () => {
        const u = cachedUsers.find((x) => x.id === Number(b.dataset.uid));
        if (!u) return;
        const ok = await confirmModal({
          title: t("confirmDeleteBtn"),
          message: t("adminDeleteUserConfirm", { username: u.username }),
          confirmText: t("confirmDeleteBtn"),
          cancelText: t("cancel"),
          danger: true,
        });
        if (!ok) return;
        try {
          await api(`/api/users/${u.id}`, { method: "DELETE" });
          if (adminCallbacks.showToast) adminCallbacks.showToast(t("adminUserDeletedToast"));
          await reloadAdminData();
          renderAdminPanel();
        } catch (err) {
          if (adminCallbacks.showToast) adminCallbacks.showToast(err.message, true);
        }
      });
    });
  } else if (activeSubtab === "permissions") {
    const sopSearch = root.querySelector("#adm-sop-search");
    if (sopSearch) {
      sopSearch.addEventListener("input", () => {
        sopSearchQuery = sopSearch.value;
        const q = sopSearchQuery.trim().toLowerCase();
        root.querySelectorAll(".admin-sop-card").forEach((card) => {
          const hay = card.dataset.search || "";
          card.classList.toggle("hidden", Boolean(q && !hay.includes(q)));
        });
      });
    }
    root.querySelectorAll(".adm-open-sop-btn").forEach((b) => {
      b.addEventListener("click", () => {
        const sid = Number(b.dataset.sid);
        if (adminCallbacks.onOpenSop) adminCallbacks.onOpenSop(sid);
      });
    });
    root.querySelectorAll(".adm-perm-sop-btn").forEach((b) => {
      b.addEventListener("click", () => {
        const sop = cachedSops.find((x) => x.id === Number(b.dataset.sid));
        if (sop) openSopPermissionsModal(sop);
      });
    });
    root.querySelectorAll(".adm-del-sop-btn").forEach((b) => {
      b.addEventListener("click", async () => {
        const sop = cachedSops.find((x) => x.id === Number(b.dataset.sid));
        if (!sop) return;
        await deleteSopWithConfirm(sop, {
          showToast: adminCallbacks.showToast,
          onDeleted: async () => {
            await reloadAdminData();
            renderAdminPanel();
          },
        });
      });
    });
  } else if (activeSubtab === "mail") {
    const mailForm = root.querySelector("#adm-mail-form");
    const providerSel = root.querySelector("#adm-mail-provider");
    const saveBtn = root.querySelector("#adm-mail-save-btn");
    const testBtn = root.querySelector("#adm-mail-test-btn");
    const testLabel = root.querySelector("#adm-mail-test-label");

    const syncProviderVisibility = () => {
      const isWebhook = providerSel && providerSel.value === "webhook";
      root.querySelectorAll(".adm-smtp-field").forEach((el) => el.classList.toggle("hidden", isWebhook));
      root.querySelectorAll(".adm-webhook-field").forEach((el) => el.classList.toggle("hidden", !isWebhook));
      const hostInp = root.querySelector("#adm-mail-host");
      const portInp = root.querySelector("#adm-mail-port");
      if (hostInp) hostInp.required = !isWebhook;
      if (portInp) portInp.required = !isWebhook;
    };
    if (providerSel) providerSel.addEventListener("change", syncProviderVisibility);

    const collectMailBody = () => ({
      enabled: root.querySelector("#adm-mail-enabled").checked,
      provider: providerSel ? providerSel.value : "smtp",
      smtp_host: root.querySelector("#adm-mail-host").value.trim(),
      smtp_port: Number(root.querySelector("#adm-mail-port").value || 587),
      smtp_user: root.querySelector("#adm-mail-user").value.trim(),
      app_password: root.querySelector("#adm-mail-pass").value,
      webhook_url: root.querySelector("#adm-mail-webhook-url").value.trim(),
      webhook_secret: root.querySelector("#adm-mail-webhook-secret").value,
      sender_name: root.querySelector("#adm-mail-sender").value.trim(),
      admin_notify_email: root.querySelector("#adm-mail-admin-to").value.trim(),
      notify_on_register: root.querySelector("#adm-mail-notify-reg").checked,
      notify_on_approve: root.querySelector("#adm-mail-notify-approve").checked,
    });

    mailForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      saveBtn.disabled = true;
      try {
        cachedMailCfg = await api("/api/admin/mail-config", {
          method: "PUT",
          body: collectMailBody(),
        });
        if (adminCallbacks.showToast) adminCallbacks.showToast(t("adminMailSavedToast"));
        renderAdminPanel();
      } catch (err) {
        if (adminCallbacks.showToast) adminCallbacks.showToast(err.message, true);
        saveBtn.disabled = false;
      }
    });

    testBtn.addEventListener("click", async () => {
      testBtn.disabled = true;
      if (testLabel) testLabel.textContent = t("adminMailTesting");
      try {
        cachedMailCfg = await api("/api/admin/mail-config", {
          method: "PUT",
          body: collectMailBody(),
        });
        const to = cachedMailCfg.admin_notify_email || cachedMailCfg.smtp_user;
        const res = await api("/api/admin/mail-test", {
          method: "POST",
          body: { to_email: to },
        });
        if (adminCallbacks.showToast) {
          adminCallbacks.showToast(t("adminMailTestSuccessToast", { to: res.to || to }));
        }
        renderAdminPanel();
      } catch (err) {
        if (adminCallbacks.showToast) adminCallbacks.showToast(err.message, true);
      } finally {
        testBtn.disabled = false;
        if (testLabel) testLabel.textContent = t("adminMailTestBtn");
      }
    });
  }
}

export async function enterAdminConsole({ showToast, onOpenSop } = {}) {
  adminCallbacks = { showToast, onOpenSop };
  if (!wiredLang && typeof window !== "undefined") {
    wiredLang = true;
    window.addEventListener("langchange", () => {
      const root = document.getElementById("admin-view");
      if (root && !root.classList.contains("hidden")) {
        renderAdminPanel();
      }
    });
  }
  try {
    await reloadAdminData();
    renderAdminPanel();
  } catch (err) {
    if (showToast) showToast(err.message, true);
  }
}
