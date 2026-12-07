/** SOP 詳情視圖：M1 現場捕捉（拍照 + 語音 + outbox）+ M2 PC 編輯器（拖曳排序、發佈、翻譯、修訂歷史）+ M4 AI/列印/全模式 i18n。 */
import { api } from "../api.js";
import { icon } from "../icons.js";
import { state } from "../state.js";
import {
  isServerUnreachableError,
  outboxAdd,
  outboxGetAll,
  syncOutbox,
  uuid,
} from "../offlineStore.js";
import { createDictation } from "../voice.js";
import { deleteSopWithConfirm, escapeHtml } from "./sopList.js";
import { isStepEditorDirty, renderStepEditor, resetStepEditorDirty } from "./stepEditor.js";
import {
  closeRevisionPanel,
  exitRevisionReadonly,
  openRevisionReadonly,
  renderSharedPublishedReadonly,
  toggleRevisionPanel,
} from "./revisions.js";
import { openAiDrawer } from "./aiAssistant.js";
import { confirmModal } from "./modal.js";
import { openDiffModal, openPublishModal } from "./publishModal.js";
import { openPhotoAnnotator } from "./photoAnnotator.js";
import { getLang, pickLang, t } from "./i18n.js";

let dictation = null;
let voiceTarget = null; // 'title' | 'content' | null
let voiceBaseText = "";
let currentPhotos = []; // Array<{ file: File|Blob, baseFile: File|Blob, url: string, baseUrl: string, annotation: object|null }>
let currentSop = null;
let toastTimer = null;
let draggedStepId = null;
let onReturnToList = null;
let outboxWired = false;
let onOutboxSynced = null;
let engineState = "checking"; // 'checking' | 'online' | 'offline'
let engineTitle = "";
let translateAllBusy = false;

const $ = (id) => document.getElementById(id);

// ── Temporary debugging (investigating mobile album photo preview; delete after diagnosis) ─────────────────────────────
const DEBUG_BUILD = "20261207-dbg1";
const debugRenderedUrls = new Set();

function debugReport(payload) {
  try {
    fetch("/api/debug-capture", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ build: DEBUG_BUILD, ...payload }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    /* ignore */
  }
}

async function debugProbeFile(file, source) {
  try {
    const head = new Uint8Array(await file.slice(0, 32).arrayBuffer());
    const head32 = Array.from(head).map((b) => b.toString(16).padStart(2, "0")).join(" ");
    const imgTest = await new Promise((r) => {
      const im = new Image();
      im.onload = () => r({ ok: true, w: im.naturalWidth, h: im.naturalHeight });
      im.onerror = () => r({ ok: false });
      setTimeout(() => r({ ok: null, timeout: true }), 6000);
      im.src = URL.createObjectURL(file);
    });
    let bmpTest = null;
    try {
      const b = await createImageBitmap(file);
      bmpTest = { ok: true, w: b.width, h: b.height };
    } catch (e) {
      bmpTest = { ok: false, error: String(e) };
    }
    debugReport({
      stage: "probe",
      source,
      name: file.name,
      type: file.type,
      size: file.size,
      head32,
      imgTest,
      bmpTest,
    });
  } catch (e) {
    debugReport({ stage: "probe-error", source, error: String(e) });
  }
}

if (typeof window !== "undefined") {
  debugReport({
    stage: "load",
    path: window.location.pathname,
    ua: navigator.userAgent,
    secure: window.isSecureContext,
    swActive: Boolean(navigator.serviceWorker && navigator.serviceWorker.controller),
  });
}

export async function confirmDiscardIfDirty() {
  if (!isStepEditorDirty()) return true;
  const discard = await confirmModal({
    title: t("unsavedDiscardTitle"),
    message: t("unsavedDiscardMsg"),
    confirmText: t("discardLeaveBtn"),
    cancelText: t("cancel"),
    danger: true,
  });
  if (discard) resetStepEditorDirty();
  return Boolean(discard);
}

export function setOnReturnToList(fn) {
  onReturnToList = fn;
}

export function showToast(msg, isError = false) {
  const el = $("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.toggle("error", Boolean(isError));
  el.classList.remove("hidden");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 3500);
}

let lightboxPrevFocus = null;

export function openLightbox(src) {
  lightboxPrevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  $("lightbox-img").src = src;
  $("lightbox").classList.remove("hidden");
  const closeBtn = $("lightbox-close");
  if (closeBtn) closeBtn.focus();
}

function closeLightbox() {
  const lb = $("lightbox");
  if (!lb || lb.classList.contains("hidden")) return;
  lb.classList.add("hidden");
  if (lightboxPrevFocus && document.contains(lightboxPrevFocus)) {
    lightboxPrevFocus.focus();
  }
  lightboxPrevFocus = null;
}

function showView(id) {
  $("sop-list-view").classList.add("hidden");
  $("sop-detail-view").classList.add("hidden");
  const cl = $("checklist-view");
  if (cl) cl.classList.add("hidden");
  const adm = $("admin-view");
  if (adm) adm.classList.add("hidden");
  $(id).classList.remove("hidden");
}

export function showList() {
  if (dictation && dictation.isActive && dictation.isActive()) dictation.stop();
  closeRevisionPanel();
  exitRevisionReadonly();
  $("sop-meta-form").classList.add("hidden");
  const editSopBtn = $("edit-sop-btn");
  if (editSopBtn) editSopBtn.setAttribute("aria-expanded", "false");
  resetStepEditorDirty();
  currentSop = null;
  state.currentSop = null;
  state.selectedStepId = null;
  state.viewingRevision = null;
  showView("sop-list-view");
  if (onReturnToList) onReturnToList();
}

function renderEngineBadge() {
  const badge = $("engine-status-badge");
  if (!badge) return;
  const textEl = $("engine-status-text");
  let label;
  if (engineState === "online") {
    label = t("engineOnline");
    badge.className = "engine-badge online";
  } else if (engineState === "offline") {
    label = t("engineOffline");
    badge.className = "engine-badge offline";
  } else {
    label = t("engineChecking");
    badge.className = "engine-badge";
  }
  if (textEl) {
    textEl.textContent = label;
  } else {
    badge.innerHTML = `<span class="status-dot" aria-hidden="true"></span><span>${escapeHtml(label)}</span>`;
  }
  badge.title = engineTitle;
}

function renderSopHeader() {
  if (!currentSop) return;
  $("sop-detail-title").textContent = pickLang(currentSop, "title");
  const badge = $("sop-detail-badge");
  const rev = Number(currentSop.current_revision || 0);
  const myAccess = currentSop.my_access || "owner";
  const isSharedReadonly = myAccess === "execute";
  const isExpired = Boolean(state.me && state.me.is_expired);
  const aiAllowed = !state.me || state.me.ai_enabled !== false;
  const canEdit = !isSharedReadonly && !isExpired;
  const canDelete = !isExpired && (myAccess === "admin" || myAccess === "owner");

  if (isSharedReadonly) {
    badge.textContent = t("sopStatusPublished", { rev });
    badge.className = "badge-static badge-published";
  } else if (rev > 0) {
    badge.textContent = t("sopBadgePublished", { rev });
    badge.className = "badge-static badge-published";
  } else {
    badge.textContent = t("sopBadgeDraft");
    badge.className = "badge-static";
  }
  const secondaryTitle = getLang() === "en" ? currentSop.title_zh : currentSop.title_en;
  const ownerInfo = currentSop.owner_name ? t("sopOwnerMeta", { name: currentSop.owner_name }) : null;
  const subParts = [
    secondaryTitle && secondaryTitle !== $("sop-detail-title").textContent ? secondaryTitle : null,
    currentSop.machine_model,
    ownerInfo,
  ].filter(Boolean);
  $("sop-detail-sub").textContent = subParts.join(" ・ ");

  const transAllLabel = $("translate-all-btn-label") || $("translate-all-btn");
  if (transAllLabel) {
    transAllLabel.textContent = translateAllBusy ? t("translatingBtn") : t("translateAllBtn");
  }

  $("edit-sop-btn")?.classList.toggle("hidden", !canEdit);
  $("translate-all-btn")?.classList.toggle("hidden", !canEdit || !aiAllowed);
  $("engine-status-badge")?.classList.toggle("hidden", !canEdit || !aiAllowed);
  $("sop-ai-btn")?.classList.toggle("hidden", !aiAllowed);
  $("diff-sop-btn")?.classList.toggle("hidden", isSharedReadonly);
  $("reset-draft-btn")?.classList.toggle("hidden", !canEdit || rev <= 0);
  $("revisions-btn")?.classList.toggle("hidden", isSharedReadonly);
  $("delete-sop-btn")?.classList.toggle("hidden", !canDelete);
  $("publish-btn")?.classList.toggle("hidden", !canEdit);
  $("capture-form")?.classList.toggle("hidden", !canEdit);
}

async function checkEngineStatus() {
  engineState = "checking";
  engineTitle = "";
  renderEngineBadge();
  try {
    const st = await api("/api/translate/status");
    if (st.ok) {
      engineState = "online";
      engineTitle = `${st.model} @ ${st.url}`;
    } else {
      engineState = "offline";
      engineTitle = st.detail || st.url || "";
    }
  } catch (err) {
    engineState = "offline";
    engineTitle = err.message || "";
  }
  renderEngineBadge();
}

async function selectStep(stepId, { fromUserClick = false } = {}) {
  if (fromUserClick && stepId !== state.selectedStepId) {
    const ok = await confirmDiscardIfDirty();
    if (!ok) return;
  }
  async function refreshSopTitleIfUpdated() {
    if (!currentSop || (currentSop.title_en && currentSop.title_en.trim())) return;
    try {
      const latest = await api(`/api/sops/${currentSop.id}`);
      if (latest && latest.sop) {
        currentSop = latest.sop;
        state.currentSop = latest.sop;
        renderSopHeader();
      }
    } catch { /* ignore */ }
  }

  state.selectedStepId = stepId;
  const step = (state.steps || []).find((s) => s.id === stepId) || null;
  renderSteps();
  renderStepEditor(step, {
    onStepUpdated: (updated) => {
      const idx = (state.steps || []).findIndex((s) => s.id === updated.id);
      if (idx >= 0) state.steps[idx] = updated;
      renderSteps();
      refreshSopTitleIfUpdated();
    },
    onOpenLightbox: openLightbox,
    showToast,
  });
  if (fromUserClick && typeof window !== "undefined" && window.innerWidth < 900) {
    const pane = $("step-editor-pane");
    if (pane) {
      const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      pane.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
    }
  }
}

export async function openSop(id, { preserveSeq = null, sopSummary = null } = {}) {
  if (sopSummary && sopSummary.my_access === "execute") {
    const pub = await api(`/api/sops/${id}/published`);
    currentSop = {
      ...pub.sop,
      owner_name: sopSummary.owner_name || pub.sop?.owner_name,
      current_revision: pub.revision,
      my_access: "execute",
    };
    state.currentSop = currentSop;
    state.steps = [];
    state.selectedStepId = null;
    state.viewingRevision = pub.revision;
    closeRevisionPanel();
    $("sop-meta-form").classList.add("hidden");
    renderSopHeader();
    renderSharedPublishedReadonly(pub, { onOpenLightbox: openLightbox, showToast });
    showView("sop-detail-view");
    return;
  }

  const data = await api(`/api/sops/${id}`);
  currentSop = data.sop;
  state.currentSop = data.sop;
  state.steps = data.steps || [];
  state.viewingRevision = null;

  closeRevisionPanel();
  exitRevisionReadonly();
  $("sop-meta-form").classList.add("hidden");
  const editSopBtn = $("edit-sop-btn");
  if (editSopBtn) editSopBtn.setAttribute("aria-expanded", "false");
  renderSopHeader();

  // 決定選中哪一個步驟
  let targetStep = null;
  if (preserveSeq != null) {
    targetStep = state.steps.find((s) => s.seq === preserveSeq) || null;
  }
  if (!targetStep && state.selectedStepId != null) {
    targetStep = state.steps.find((s) => s.id === state.selectedStepId) || null;
  }
  if (!targetStep && state.steps.length > 0) {
    targetStep = state.steps[0];
  }
  state.selectedStepId = targetStep ? targetStep.id : null;

  renderSteps();
  renderStepEditor(targetStep, {
    onStepUpdated: (updated) => {
      const idx = (state.steps || []).findIndex((s) => s.id === updated.id);
      if (idx >= 0) state.steps[idx] = updated;
      renderSteps();
    },
    onOpenLightbox: openLightbox,
    showToast,
  });

  showView("sop-detail-view");
  if (!dictation) initVoice();
  if (!state.me || state.me.ai_enabled !== false) {
    checkEngineStatus();
  }
}

async function applyReorder(fromId, toId) {
  if (!currentSop || fromId === toId) return;
  const list = [...(state.steps || [])];
  const fromIdx = list.findIndex((s) => s.id === fromId);
  const toIdx = list.findIndex((s) => s.id === toId);
  if (fromIdx < 0 || toIdx < 0) return;

  const [moved] = list.splice(fromIdx, 1);
  list.splice(toIdx, 0, moved);
  list.forEach((s, i) => { s.seq = i + 1; });
  state.steps = list;
  renderSteps();

  try {
    await api(`/api/sops/${currentSop.id}/steps/order`, {
      method: "PUT",
      body: { order: list.map((s) => s.id) },
    });
    const active = state.steps.find((s) => s.id === state.selectedStepId) || null;
    if (active) {
      renderStepEditor(active, {
        onStepUpdated: (updated) => {
          const idx = (state.steps || []).findIndex((s) => s.id === updated.id);
          if (idx >= 0) state.steps[idx] = updated;
          renderSteps();
        },
        onOpenLightbox: openLightbox,
        showToast,
      });
    }
    showToast(t("reorderSavedToast"));
  } catch (err) {
    showToast(t("reorderFailedToast", { msg: err.message }), true);
    await openSop(currentSop.id);
  }
}

function renderSteps() {
  const list = $("step-list");
  list.innerHTML = "";
  const steps = state.steps || [];
  $("step-empty").classList.toggle("hidden", steps.length > 0);
  const countLabel = $("step-count-label");
  if (countLabel) countLabel.textContent = t("stepListCount", { count: steps.length });

  const lang = getLang();
  for (let idx = 0; idx < steps.length; idx++) {
    const st = steps[idx];
    const isFirst = idx === 0;
    const isLast = idx === steps.length - 1;
    const item = document.createElement("div");
    item.className = "step-item" + (st.id === state.selectedStepId ? " active" : "");
    item.draggable = true;
    item.tabIndex = 0;
    item.dataset.id = String(st.id);

    const photos = (st.photo_names || [])
      .map((n) => `<img class="step-thumb-sm" src="/media/${escapeHtml(n)}" data-media="${escapeHtml(n)}" alt="" loading="lazy" decoding="async">`)
      .join("");
    const primaryTitle = pickLang(st, "title");
    const hasEn = Boolean((st.title_en || "").trim());
    const secondaryHtml = hasEn
      ? `<span class="step-item-en-text">${escapeHtml(lang === "en" ? st.title_zh : st.title_en)}</span>`
      : `<span class="badge-warn">${escapeHtml(t("badgeUntranslated"))}</span>`;

    item.innerHTML = `
      <div class="step-item-head">
        <span class="drag-handle" title="${escapeHtml(t("dragToReorder"))}">${icon("grip", 16)}</span>
        <span class="step-seq">${st.seq}</span>
        <div class="step-item-titles">
          <span class="step-item-title">${escapeHtml(primaryTitle)}</span>
          <div class="step-item-en-row">${secondaryHtml}</div>
        </div>
        <div class="step-item-actions">
          <button type="button" class="step-move-btn" data-id="${st.id}" data-dir="-1" title="${escapeHtml(t("moveStepUp"))}" aria-label="${escapeHtml(t("moveStepUp"))}" ${isFirst ? "disabled" : ""}>${icon("chevronUp", 16)}</button>
          <button type="button" class="step-move-btn" data-id="${st.id}" data-dir="1" title="${escapeHtml(t("moveStepDown"))}" aria-label="${escapeHtml(t("moveStepDown"))}" ${isLast ? "disabled" : ""}>${icon("chevronDown", 16)}</button>
          <button type="button" class="step-del" data-id="${st.id}" title="${escapeHtml(t("deleteStepTitle"))}" aria-label="${escapeHtml(t("deleteStepTitle"))}">${icon("trash", 16)}</button>
        </div>
      </div>
      ${photos ? `<div class="step-photos">${photos}</div>` : ""}`;

    // 點選／鍵盤載入右側編輯器
    item.addEventListener("click", (e) => {
      if (e.target.closest(".step-item-actions") || e.target.closest(".step-thumb-sm")) return;
      selectStep(st.id, { fromUserClick: true });
    });
    item.addEventListener("keydown", (e) => {
      if (e.target !== item) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        selectStep(st.id, { fromUserClick: true });
      }
    });

    // HTML5 拖曳排序
    item.addEventListener("dragstart", (e) => {
      draggedStepId = st.id;
      item.classList.add("dragging");
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", String(st.id));
      }
    });
    item.addEventListener("dragover", (e) => {
      e.preventDefault();
      if (draggedStepId != null && draggedStepId !== st.id) {
        item.classList.add("drag-over");
      }
    });
    item.addEventListener("dragleave", () => item.classList.remove("drag-over"));
    item.addEventListener("drop", (e) => {
      e.preventDefault();
      item.classList.remove("drag-over");
      const fromId = draggedStepId != null
        ? draggedStepId
        : Number(e.dataTransfer && e.dataTransfer.getData("text/plain"));
      draggedStepId = null;
      if (fromId && fromId !== st.id) {
        applyReorder(fromId, st.id);
      }
    });
    item.addEventListener("dragend", () => {
      draggedStepId = null;
      item.classList.remove("dragging");
      list.querySelectorAll(".drag-over").forEach((el) => el.classList.remove("drag-over"));
    });

    list.appendChild(item);
  }

  list.querySelectorAll(".step-move-btn").forEach((b) =>
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = Number(b.dataset.id);
      const dir = Number(b.dataset.dir);
      const curSteps = state.steps || [];
      const curIdx = curSteps.findIndex((s) => s.id === id);
      const targetIdx = curIdx + dir;
      if (curIdx >= 0 && targetIdx >= 0 && targetIdx < curSteps.length) {
        applyReorder(id, curSteps[targetIdx].id);
      }
    })
  );

  list.querySelectorAll(".step-del").forEach((b) =>
    b.addEventListener("click", async (e) => {
      e.stopPropagation();
      const ok = await confirmModal({
        title: t("deleteStepTitle"),
        message: t("confirmDeleteStep"),
        confirmText: t("confirmDeleteBtn"),
        cancelText: t("cancel"),
        danger: true,
      });
      if (!ok) return;
      try {
        await api(`/api/steps/${b.dataset.id}`, { method: "DELETE" });
        if (state.selectedStepId === Number(b.dataset.id)) {
          state.selectedStepId = null;
        }
        await openSop(currentSop.id);
        showToast(t("stepDeletedToast"));
      } catch (err) {
        showToast(t("deleteFailedToast", { msg: err.message }), true);
      }
    })
  );
  list.querySelectorAll(".step-thumb-sm").forEach((img) =>
    img.addEventListener("click", (e) => {
      e.stopPropagation();
      openLightbox(`/media/${img.dataset.media}`);
    })
  );
}

// AI 助手（模式 B：帶入編輯草稿模式與目前選中的焦點步驟）
$("sop-ai-btn").addEventListener("click", () => {
  if (!currentSop) return;
  const focusStep = (state.steps || []).find((s) => s.id === state.selectedStepId) || null;
  openAiDrawer({
    ...currentSop,
    mode: state.viewingRevision ? "execute" : "editor",
    focusStep,
  });
});

// 列印 SOP 工作指示單（模式 B）
$("print-sop-btn").addEventListener("click", () => {
  if (!currentSop) return;
  if (state.viewingRevision) {
    window.open(`/print/sop/${currentSop.id}?revision=${state.viewingRevision}`, "_blank");
    return;
  }
  const rev = Number(currentSop.current_revision || 0);
  if (rev <= 0) {
    showToast(t("printSopUnpublished"), true);
    return;
  }
  window.open(`/print/sop/${currentSop.id}`, "_blank");
});

// SOP 主檔編輯（標題/機型）
function setSopMetaFormOpen(opening) {
  const form = $("sop-meta-form");
  const btn = $("edit-sop-btn");
  form.classList.toggle("hidden", !opening);
  if (btn) btn.setAttribute("aria-expanded", opening ? "true" : "false");
}
$("edit-sop-btn").addEventListener("click", () => {
  if (!currentSop) return;
  const opening = $("sop-meta-form").classList.contains("hidden");
  setSopMetaFormOpen(opening);
  if (opening) {
    $("sop-meta-title-zh").value = currentSop.title_zh || "";
    $("sop-meta-title-en").value = currentSop.title_en || "";
    $("sop-meta-model").value = currentSop.machine_model || "";
    $("sop-meta-title-zh").focus();
  }
});
$("sop-meta-cancel").addEventListener("click", () => setSopMetaFormOpen(false));
$("sop-meta-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!currentSop) return;
  const title_zh = $("sop-meta-title-zh").value.trim();
  const title_en = $("sop-meta-title-en").value.trim();
  const machine_model = $("sop-meta-model").value.trim();
  if (!title_zh && !title_en) return;
  try {
    const updated = await api(`/api/sops/${currentSop.id}`, {
      method: "PUT",
      body: { title_zh, title_en, machine_model },
    });
    currentSop = updated;
    state.currentSop = updated;
    renderSopHeader();
    setSopMetaFormOpen(false);
    showToast(t("sopMetaUpdatedToast"));
  } catch (err) {
    showToast(t("updateFailedToast", { msg: err.message }), true);
  }
});

// 發佈（Git 風格差異預覽 + AI 自動產生修訂說明）
$("publish-btn").addEventListener("click", async () => {
  if (!currentSop) return;
  const okDirty = await confirmDiscardIfDirty();
  if (!okDirty) return;
  const note = await openPublishModal(currentSop, { showToast });
  if (note === null) return;
  const btn = $("publish-btn");
  const activeStep = (state.steps || []).find((s) => s.id === state.selectedStepId);
  const activeSeq = activeStep ? activeStep.seq : null;
  btn.disabled = true;
  try {
    const res = await api(`/api/sops/${currentSop.id}/publish`, {
      method: "POST",
      body: { note },
    });
    await openSop(currentSop.id, { preserveSeq: activeSeq });
    showToast(t("publishSuccessToast", { rev: res.published_revision }));
  } catch (err) {
    showToast(t("publishFailedToast", { msg: err.message }), true);
  } finally {
    btn.disabled = false;
  }
});

// 版本差異（Diff）
const diffSopBtn = $("diff-sop-btn");
if (diffSopBtn) {
  diffSopBtn.addEventListener("click", () => {
    if (!currentSop) return;
    openDiffModal(currentSop, { showToast });
  });
}

// 重置草稿（捨棄未發佈修改，還原為目前正式版 current_revision）
const resetDraftBtn = $("reset-draft-btn");
if (resetDraftBtn) {
  resetDraftBtn.addEventListener("click", async () => {
    if (!currentSop || Number(currentSop.current_revision || 0) <= 0) return;
    const rev = Number(currentSop.current_revision);
    const ok = await confirmModal({
      title: t("resetDraftConfirmTitle"),
      message: t("resetDraftConfirmMsg", { rev }),
      confirmText: t("resetDraftBtn"),
      cancelText: t("cancel"),
      danger: true,
    });
    if (!ok) return;
    resetDraftBtn.disabled = true;
    try {
      resetStepEditorDirty();
      await api(`/api/sops/${currentSop.id}/draft/restore`, {
        method: "POST",
        body: { revision: rev },
      });
      await openSop(currentSop.id);
      showToast(t("draftResetToast", { rev }));
    } catch (err) {
      showToast(err.message, true);
    } finally {
      resetDraftBtn.disabled = false;
    }
  });
}

// 刪除整份 SOP（含歷史工單兩段式防呆）
const deleteSopBtn = $("delete-sop-btn");
if (deleteSopBtn) {
  deleteSopBtn.addEventListener("click", async () => {
    if (!currentSop) return;
    await deleteSopWithConfirm(currentSop, {
      showToast,
      onDeleted: () => {
        showList();
      },
    });
  });
}

// 修訂歷史
$("revisions-btn").addEventListener("click", () => {
  if (!currentSop) return;
  toggleRevisionPanel(currentSop.id, {
    onSelectRevision: (rev) => {
      state.viewingRevision = rev;
      openRevisionReadonly(currentSop.id, rev, {
        onBackToDraft: () => { state.viewingRevision = null; },
        onRestoredDraft: () => {
          state.viewingRevision = null;
          return openSop(currentSop.id);
        },
        onOpenLightbox: openLightbox,
        showToast,
      });
    },
    showToast,
  });
});

// 全部翻譯
$("translate-all-btn").addEventListener("click", async () => {
  if (!currentSop) return;
  const btn = $("translate-all-btn");
  const labelEl = $("translate-all-btn-label") || btn;
  translateAllBusy = true;
  btn.disabled = true;
  labelEl.textContent = t("translatingBtn");
  try {
    const res = await api(`/api/sops/${currentSop.id}/translate-all`, {
      method: "POST",
      body: { ui_lang: getLang() },
    });
    await openSop(currentSop.id);
    showToast(
      t("translateAllDoneToast", { translated: res.translated, failed: res.failed }),
      res.failed > 0 && res.translated === 0
    );
  } catch (err) {
    showToast(t("translateAllFailedToast", { msg: err.message }), true);
  } finally {
    translateAllBusy = false;
    btn.disabled = false;
    labelEl.textContent = t("translateAllBtn");
  }
});

// M1 語音輸入（步驟標題與步驟說明各自獨立按鈕，共用單一互斥麥克風引擎）
function syncVoiceButtonsUi() {
  const titleBtn = $("voice-title-btn");
  const contentBtn = $("voice-btn");
  const status = $("voice-status");
  const titleActive = voiceTarget === "title";
  const contentActive = voiceTarget === "content";

  if (titleBtn) {
    const label = titleActive ? t("voiceTitleStop") : t("voiceTitleStart");
    titleBtn.innerHTML = icon(titleActive ? "square" : "mic", 18);
    titleBtn.classList.toggle("voice-active", titleActive);
    titleBtn.title = label;
    titleBtn.setAttribute("aria-label", label);
    titleBtn.setAttribute("aria-pressed", titleActive ? "true" : "false");
  }
  if (contentBtn) {
    const label = contentActive ? t("voiceStopBtn") : t("voiceStartBtn");
    contentBtn.innerHTML = icon(contentActive ? "square" : "mic", 18);
    contentBtn.classList.toggle("voice-active", contentActive);
    contentBtn.title = label;
    contentBtn.setAttribute("aria-label", label);
    contentBtn.setAttribute("aria-pressed", contentActive ? "true" : "false");
  }
  if (status) {
    let statusText = "";
    if (contentBtn && contentBtn.disabled) statusText = t("voiceUnsupported");
    else if (voiceTarget) statusText = t("voiceListening");
    status.textContent = statusText;
    status.classList.toggle("hidden", !statusText);
  }
}

function combineVoiceText(base, spoken, target) {
  const cleanSpoken = (spoken || "").trim();
  if (!cleanSpoken) return base;
  if (!base) return cleanSpoken;
  const sep = target === "title" ? " " : (/\s$/.test(base) ? "" : " ");
  return `${base}${sep}${cleanSpoken}`;
}

function initVoice() {
  const titleBtn = $("voice-title-btn");
  const contentBtn = $("voice-btn");
  const status = $("voice-status");
  const titleInterimEl = $("voice-title-interim");
  const contentInterimEl = $("voice-interim");
  const titleInput = $("capture-title");
  const contentInput = $("capture-content");

  const getTargetInput = () => (voiceTarget === "title" ? titleInput : contentInput);
  const getTargetInterim = () => (voiceTarget === "title" ? titleInterimEl : contentInterimEl);

  dictation = createDictation({
    onState: (on) => {
      if (!on) {
        voiceTarget = null;
        titleInterimEl.classList.add("hidden");
        contentInterimEl.classList.add("hidden");
      }
      syncVoiceButtonsUi();
    },
    onInterim: (interim, final) => {
      if (!voiceTarget) return;
      const inp = getTargetInput();
      const interimEl = getTargetInterim();
      const otherInterim = voiceTarget === "title" ? contentInterimEl : titleInterimEl;
      otherInterim.classList.add("hidden");
      if (interim) {
        interimEl.textContent = interim;
        interimEl.classList.remove("hidden");
      } else {
        interimEl.classList.add("hidden");
      }
      if (final) {
        inp.value = combineVoiceText(voiceBaseText, final, voiceTarget);
      }
    },
    onFinal: (final) => {
      if (!voiceTarget) return;
      const inp = getTargetInput();
      inp.value = combineVoiceText(voiceBaseText, final, voiceTarget);
    },
    onUnsupported: () => {
      status.textContent = t("voiceUnsupported");
      if (titleBtn) titleBtn.disabled = true;
      if (contentBtn) contentBtn.disabled = true;
    },
  });

  const toggleTarget = (target) => {
    if (!dictation || !dictation.supported) return;
    if (voiceTarget === target) {
      dictation.stop();
      return;
    }
    voiceTarget = target;
    voiceBaseText = (target === "title" ? titleInput.value : contentInput.value).trim();
    dictation.start();
  };

  if (titleBtn) titleBtn.addEventListener("click", () => toggleTarget("title"));
  if (contentBtn) contentBtn.addEventListener("click", () => toggleTarget("content"));
  syncVoiceButtonsUi();
}

// M1 照片（支援相機拍照 + 手機相簿多選）
const photoInput = $("capture-photo-input");
const galleryInput = $("capture-gallery-input");
const photoListEl = $("capture-photo-list");
const photoRemove = $("capture-photo-remove");

function renderCapturePreviews() {
  if (!photoListEl) return;
  photoListEl.innerHTML = "";
  const hasAny = currentPhotos.length > 0;
  photoListEl.classList.toggle("hidden", !hasAny);
  if (photoRemove) photoRemove.classList.toggle("hidden", !hasAny);
  if (!hasAny) return;

  const grid = document.createElement("div");
  grid.className = "ed-photo-grid";

  currentPhotos.forEach((entry, idx) => {
    const isPrimary = idx === 0;
    const card = document.createElement("div");
    card.className = `ed-photo-card${isPrimary ? " is-primary" : ""}`;
    const primaryTag = isPrimary
      ? `<span class="ed-photo-primary-tag">${icon("star", 11)}<span>${escapeHtml(t("photoPrimaryBadge"))}</span></span>`
      : "";
    const setPrimaryBtn =
      !isPrimary && currentPhotos.length > 1
        ? `<button type="button" class="ed-photo-btn cap-photo-primary" title="${escapeHtml(t("photoSetPrimaryBtn"))}" aria-label="${escapeHtml(t("photoSetPrimaryBtn"))}">${icon("star", 13)}</button>`
        : "";

    card.innerHTML = `
      <div class="ed-photo-img-wrap">
        <img src="${entry.url}" alt="${escapeHtml(t("capturePhotoAlt"))} ${idx + 1}">
        ${primaryTag}
      </div>
      <div class="ed-photo-actions">
        <button type="button" class="ed-photo-btn cap-photo-ann" title="${escapeHtml(t("photoAnnotateBtn"))}">${icon("edit", 13)}<span>${escapeHtml(t("photoAnnotateBtn"))}</span></button>
        ${setPrimaryBtn}
        <button type="button" class="ed-photo-btn ed-photo-del cap-photo-del" aria-label="${escapeHtml(t("photoDeleteBtn"))}" title="${escapeHtml(t("photoDeleteBtn"))}">${icon("trash", 13)}</button>
      </div>
    `;

    const imgEl = card.querySelector(".ed-photo-img-wrap img");
    imgEl.addEventListener("click", () => openLightbox(entry.url));
    // 臨時偵錯：圖片解碼成功/失敗回報（同一 URL 只報一次）
    if (!debugRenderedUrls.has(entry.url)) {
      debugRenderedUrls.add(entry.url);
      const t0 = performance.now();
      imgEl.addEventListener("load", () =>
        debugReport({
          stage: "render",
          ok: true,
          name: entry.file && entry.file.name,
          w: imgEl.naturalWidth,
          h: imgEl.naturalHeight,
          ms: Math.round(performance.now() - t0),
        })
      );
      imgEl.addEventListener("error", () =>
        debugReport({
          stage: "render",
          ok: false,
          name: entry.file && entry.file.name,
          ms: Math.round(performance.now() - t0),
        })
      );
    }

    const priBtn = card.querySelector(".cap-photo-primary");
    if (priBtn) {
      priBtn.addEventListener("click", () => {
        const [picked] = currentPhotos.splice(idx, 1);
        currentPhotos.unshift(picked);
        renderCapturePreviews();
      });
    }

    card.querySelector(".cap-photo-ann").addEventListener("click", () => {
      const initAnn = entry.annotation
        ? {
            has_layers: true,
            base_url: entry.baseUrl,
            shapes: entry.annotation.shapes || [],
            next_callout: entry.annotation.next_callout || 1,
            canvas_w: entry.annotation.canvas_w,
            canvas_h: entry.annotation.canvas_h,
          }
        : null;
      openPhotoAnnotator({
        src: entry.url,
        initialAnnotation: initAnn,
        showToast,
        onSave: async ({ compositeBlob, baseBlob, annotation, mode }) => {
          const compUrl = URL.createObjectURL(compositeBlob);
          const hasShapes = annotation && Array.isArray(annotation.shapes) && annotation.shapes.length > 0;
          if (mode === "copy") {
            const copyBaseFile = baseBlob || entry.baseFile || entry.file;
            const copyBaseUrl = URL.createObjectURL(copyBaseFile);
            currentPhotos.splice(idx + 1, 0, {
              file: compositeBlob,
              baseFile: copyBaseFile,
              url: compUrl,
              baseUrl: copyBaseUrl,
              annotation: hasShapes ? annotation : null,
            });
            showToast(t("photoAnnotatedCopyToast"));
          } else {
            if (entry.url && entry.url !== entry.baseUrl) URL.revokeObjectURL(entry.url);
            if (baseBlob) {
              if (entry.baseUrl) URL.revokeObjectURL(entry.baseUrl);
              entry.baseFile = baseBlob;
              entry.baseUrl = URL.createObjectURL(baseBlob);
            }
            entry.file = compositeBlob;
            entry.url = compUrl;
            entry.annotation = hasShapes ? annotation : null;
            showToast(t("photoAnnotatedSavedToast"));
          }
          renderCapturePreviews();
        },
      });
    });

    card.querySelector(".cap-photo-del").addEventListener("click", () => {
      if (entry.url) URL.revokeObjectURL(entry.url);
      if (entry.baseUrl && entry.baseUrl !== entry.url) URL.revokeObjectURL(entry.baseUrl);
      currentPhotos.splice(idx, 1);
      renderCapturePreviews();
    });

    grid.appendChild(card);
  });

  photoListEl.appendChild(grid);
}

function clearAllCapturePhotos() {
  currentPhotos.forEach((p) => {
    if (p.url) URL.revokeObjectURL(p.url);
    if (p.baseUrl && p.baseUrl !== p.url) URL.revokeObjectURL(p.baseUrl);
  });
  currentPhotos = [];
  if (photoInput) photoInput.value = "";
  if (galleryInput) galleryInput.value = "";
  renderCapturePreviews();
}

function appendCaptureFiles(fileList) {
  const files = Array.from(fileList || []).filter((f) => f && f.size > 0);
  if (!files.length) return;
  for (const file of files) {
    const u = URL.createObjectURL(file);
    currentPhotos.push({
      file,
      baseFile: file,
      url: u,
      baseUrl: u,
      annotation: null,
    });
  }
  renderCapturePreviews();
}

if (photoInput) {
  photoInput.addEventListener("change", () => {
    const files = Array.from(photoInput.files || []);
    debugReport({
      stage: "change",
      source: "camera",
      count: files.length,
      files: files.map((f) => ({ name: f.name, type: f.type, size: f.size })),
    });
    files.forEach((f) => debugProbeFile(f, "camera"));
    appendCaptureFiles(photoInput.files);
    photoInput.value = "";
  });
}
if (galleryInput) {
  galleryInput.addEventListener("change", () => {
    const files = Array.from(galleryInput.files || []);
    debugReport({
      stage: "change",
      source: "album",
      count: files.length,
      files: files.map((f) => ({ name: f.name, type: f.type, size: f.size })),
    });
    files.forEach((f) => debugProbeFile(f, "album"));
    appendCaptureFiles(galleryInput.files);
    galleryInput.value = "";
  });
}
if (photoRemove) {
  photoRemove.addEventListener("click", () => clearAllCapturePhotos());
}

// M1 快速儲存新步驟
async function postStep(fd) {
  const res = await fetch(`/api/sops/${currentSop.id}/steps`, { method: "POST", body: fd });
  if (!res.ok) {
    let msg = "HTTP " + res.status;
    try { msg = (await res.json()).error || msg; } catch { /* 忽略 */ }
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

$("capture-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!currentSop) return;
  const title = $("capture-title").value.trim();
  const content = $("capture-content").value.trim();
  if (!title) return;
  if (dictation) dictation.stop();

  const client_uuid = uuid();
  let createdStep = null;

  const queueCaptureOffline = async () => {
    await outboxAdd({
      id: client_uuid,
      sopId: currentSop.id,
      title,
      content,
      photos: currentPhotos.map((entry) => entry.file),
      photo: currentPhotos[0] ? currentPhotos[0].file : null,
      photoName: "step.jpg",
      createdAt: new Date().toISOString(),
    });
    refreshOutboxBar();
    showToast(t("captureOfflineQueuedToast"));
  };

  try {
    if (navigator.onLine) {
      const fd = new FormData();
      fd.append("title", title);
      fd.append("content", content);
      fd.append("lang", getLang());
      currentPhotos.forEach((entry, idx) => {
        fd.append("photo", entry.file, entry.file.name || `step_${idx + 1}.jpg`);
        if (entry.annotation && Array.isArray(entry.annotation.shapes) && entry.annotation.shapes.length) {
          fd.append(`photo_ann_${idx}`, JSON.stringify(entry.annotation));
          if (entry.baseFile && entry.baseFile !== entry.file) {
            fd.append(`photo_base_${idx}`, entry.baseFile, `base_${idx + 1}.jpg`);
          }
        }
      });
      fd.append("client_uuid", client_uuid);
      try {
        createdStep = await postStep(fd);
      } catch (err) {
        // 手機有網路但伺服器未啟動（TypeError / 502 / 503 / 504）→ 自動轉存離線佇列
        if (isServerUnreachableError(err)) {
          await queueCaptureOffline();
        } else {
          throw err;
        }
      }
    } else {
      await queueCaptureOffline();
    }
  } catch (err) {
    showToast(t("addStepFailedToast", { msg: err.message }), true);
    return;
  }

  e.target.reset();
  clearAllCapturePhotos();
  $("voice-title-interim").classList.add("hidden");
  $("voice-interim").classList.add("hidden");
  if (createdStep && createdStep.id) {
    state.selectedStepId = createdStep.id;
  }
  await openSop(currentSop.id).catch(() => {});
});

// outbox
export function refreshOutboxBar() {
  outboxGetAll()
    .then((items) => {
      state.outboxCount = items.length;
      $("outbox-bar").classList.toggle("hidden", items.length === 0);
      $("outbox-count").textContent = t("outboxPending", { count: items.length });
    })
    .catch(() => {});
}

export function setOnOutboxSynced(fn) {
  onOutboxSynced = fn;
}

export async function runOutboxSync() {
  const before = (await outboxGetAll().catch(() => [])).length;
  const result = (await syncOutbox()) || {};
  refreshOutboxBar();
  const after = (await outboxGetAll().catch(() => [])).length;
  if (before > 0 && after < before) {
    showToast(t("syncDoneToast"));
  } else if (result.failedStatus === 401) {
    showToast(t("syncAuthExpiredToast"), true);
  }
  if (currentSop && before > 0 && after < before) {
    await openSop(currentSop.id).catch(() => {});
  }
  if (onOutboxSynced && before > 0 && after < before) {
    await onOutboxSynced();
  }
}

export function initOutbox() {
  if (outboxWired) {
    refreshOutboxBar();
    return;
  }
  outboxWired = true;
  $("outbox-sync-btn").addEventListener("click", () => runOutboxSync());
  refreshOutboxBar();
}

// 語言切換時即時重繪模式 A/B 介面
window.addEventListener("langchange", () => {
  refreshOutboxBar();
  if (!currentSop) return;
  const detailView = $("sop-detail-view");
  if (!detailView || detailView.classList.contains("hidden")) return;
  renderSopHeader();
  renderEngineBadge();
  renderSteps();
  const active = (state.steps || []).find((s) => s.id === state.selectedStepId) || null;
  renderStepEditor(active, {
    onStepUpdated: (updated) => {
      const idx = (state.steps || []).findIndex((s) => s.id === updated.id);
      if (idx >= 0) state.steps[idx] = updated;
      renderSteps();
    },
    onOpenLightbox: openLightbox,
    showToast,
  });
  syncVoiceButtonsUi();
});

// 燈箱關閉 / 返回
$("lightbox-close").addEventListener("click", closeLightbox);
$("lightbox").addEventListener("click", (e) => {
  if (e.target.id === "lightbox") closeLightbox();
});
document.addEventListener("keydown", (e) => {
  const lb = $("lightbox");
  if (!lb || lb.classList.contains("hidden")) return;
  if (e.key === "Escape") {
    e.preventDefault();
    closeLightbox();
    return;
  }
  if (e.key === "Tab") {
    e.preventDefault();
    const closeBtn = $("lightbox-close");
    if (closeBtn) closeBtn.focus();
  }
});
$("back-btn").addEventListener("click", async () => {
  const ok = await confirmDiscardIfDirty();
  if (!ok) return;
  showList();
});
