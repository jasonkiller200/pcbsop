/** M2 修訂歷史面板、已發佈版本唯讀檢視與 Git 風格「與草稿比對／還原此版至草稿」功能。 */
import { api } from "../api.js";
import { icon } from "../icons.js";
import { state } from "../state.js";
import { confirmModal } from "./modal.js";
import { escapeHtml } from "./sopList.js";
import { openDiffModal } from "./publishModal.js";
import { t } from "./i18n.js";

let lastReadonlyCtx = null; // { sopId, data, callbacks, sharedReadonly }
let wiredLang = false;

function typeShortLabel(type) {
  const map = {
    bool: t("typeShortBool"),
    number: t("typeShortNumber"),
    text: t("typeShortText"),
    photo: t("typeShortPhoto"),
  };
  return map[type] || type;
}

function syncRevisionsAriaExpanded(expanded) {
  const btn = document.getElementById("revisions-btn");
  if (btn) btn.setAttribute("aria-expanded", expanded ? "true" : "false");
}

export function closeRevisionPanel() {
  const panel = document.getElementById("revision-panel");
  if (panel) panel.classList.add("hidden");
  syncRevisionsAriaExpanded(false);
}

export async function toggleRevisionPanel(sopId, { onSelectRevision, showToast } = {}) {
  const panel = document.getElementById("revision-panel");
  if (!panel) return;
  if (!panel.classList.contains("hidden")) {
    panel.classList.add("hidden");
    syncRevisionsAriaExpanded(false);
    return;
  }
  panel.innerHTML = `<p class="muted" style="font-size:13px">${escapeHtml(t("revisionsLoading"))}</p>`;
  panel.classList.remove("hidden");
  syncRevisionsAriaExpanded(true);
  try {
    const revs = await api(`/api/sops/${sopId}/revisions`);
    if (!revs.length) {
      panel.innerHTML = `
        <div class="revision-panel-head">
          <h3>${escapeHtml(t("revisionsTitle"))}</h3>
          <button type="button" id="rev-panel-close" class="btn-ghost">${escapeHtml(t("revisionsClose"))}</button>
        </div>
        <p class="empty-tip">${escapeHtml(t("revisionsEmpty"))}</p>`;
    } else {
      const rows = revs.map((r) => {
        const dt = (r.created_at || "").slice(0, 16).replace("T", " ");
        return `
          <div class="revision-row" data-rev="${r.revision}" role="button" tabindex="0">
            <span class="revision-tag">v${r.revision}</span>
            <span class="revision-note">${escapeHtml(r.note || t("revisionNoNote"))}</span>
            <span class="revision-meta">${escapeHtml(r.created_by_name || "")} ・ ${escapeHtml(dt)}</span>
          </div>`;
      }).join("");
      panel.innerHTML = `
        <div class="revision-panel-head">
          <h3>${escapeHtml(t("revisionsTitleHint"))}</h3>
          <button type="button" id="rev-panel-close" class="btn-ghost">${escapeHtml(t("revisionsClose"))}</button>
        </div>
        <div class="revision-list">${rows}</div>`;
    }
    const closeBtn = panel.querySelector("#rev-panel-close");
    if (closeBtn) closeBtn.addEventListener("click", closeRevisionPanel);
    panel.querySelectorAll(".revision-row").forEach((row) => {
      const openRev = () => {
        const rev = Number(row.dataset.rev);
        if (onSelectRevision) onSelectRevision(rev);
      };
      row.addEventListener("click", openRev);
      row.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openRev();
        }
      });
    });
  } catch (err) {
    panel.classList.add("hidden");
    syncRevisionsAriaExpanded(false);
    if (showToast) showToast(t("revisionsLoadFailed", { msg: err.message }), true);
  }
}

export function exitRevisionReadonly() {
  lastReadonlyCtx = null;
  const ro = document.getElementById("revision-readonly-view");
  const layout = document.getElementById("editor-layout");
  if (ro) ro.classList.add("hidden");
  if (layout) layout.classList.remove("hidden");
}

function renderReadonlyContent(
  sopId,
  data,
  { onBackToDraft, onOpenLightbox, onRestoredDraft, showToast } = {},
  { sharedReadonly = false } = {}
) {
  const ro = document.getElementById("revision-readonly-view");
  if (!ro) return;

  const dt = (data.created_at || "").slice(0, 16).replace("T", " ");
  const stepsHtml = (data.steps || []).map((st) => {
    const photos = (st.photo_names || [])
      .map((n) => `<img class="step-thumb" src="/media/${escapeHtml(n)}" data-media="${escapeHtml(n)}" alt="" loading="lazy" decoding="async">`)
      .join("");

    const chips = [
      st.tool ? `<span class="ro-chip">${icon("wrench", 14)}<span>${escapeHtml(t("toolLabel"))}: ${escapeHtml(st.tool)}</span></span>` : "",
      st.spec ? `<span class="ro-chip">${icon("ruler", 14)}<span>${escapeHtml(t("specLabel"))}: ${escapeHtml(st.spec)}</span></span>` : "",
      st.duration_min != null
        ? `<span class="ro-chip">${icon("clock", 14)}<span>${escapeHtml(t("durationLabel"))}: ${st.duration_min} ${escapeHtml(t("minutesUnit"))}</span></span>`
        : "",
    ].filter(Boolean).join("");

    const warningsHtml = (st.warnings_zh || st.warnings_en) ? `
      <div class="ro-bilingual">
        <div class="ro-box ro-warn"><div class="ro-box-label">${icon("alert", 13)}<span>${escapeHtml(t("roWarnZh"))}</span></div>${escapeHtml(st.warnings_zh || "—")}</div>
        <div class="ro-box ro-warn"><div class="ro-box-label">${icon("alert", 13)}<span>${escapeHtml(t("roWarnEn"))}</span></div>${escapeHtml(st.warnings_en || "—")}</div>
      </div>` : "";

    const ciRows = (st.check_items || []).map((ci) => {
      const range = [
        ci.min_value != null ? `min ${ci.min_value}` : "",
        ci.max_value != null ? `max ${ci.max_value}` : "",
      ].filter(Boolean).join(" ~ ") || "—";
      return `
        <tr>
          <td>${ci.seq}</td>
          <td>${escapeHtml(ci.label_zh)}</td>
          <td>${escapeHtml(ci.label_en || "—")}</td>
          <td>${escapeHtml(typeShortLabel(ci.type))}</td>
          <td>${escapeHtml(ci.unit || "—")}</td>
          <td>${escapeHtml(range)}</td>
          <td>${escapeHtml(ci.required ? t("yesLabel") : t("noLabel"))}</td>
        </tr>`;
    }).join("");

    const ciTable = (st.check_items || []).length ? `
      <div class="table-wrap">
        <table class="check-table">
          <thead>
            <tr>
              <th>#</th>
              <th>${escapeHtml(t("roCheckItemZh"))}</th>
              <th>${escapeHtml(t("roCheckItemEn"))}</th>
              <th>${escapeHtml(t("checkColType"))}</th>
              <th>${escapeHtml(t("checkColUnit"))}</th>
              <th>${escapeHtml(t("roToleranceCol"))}</th>
              <th>${escapeHtml(t("checkColReq"))}</th>
            </tr>
          </thead>
          <tbody>${ciRows}</tbody>
        </table>
      </div>` : "";

    return `
      <div class="ro-step-card">
        <div class="ro-step-head">
          <span class="step-seq">${st.seq}</span>
          <h3>${escapeHtml(st.title_zh)}</h3>
          ${st.title_en ? `<span class="muted">${escapeHtml(st.title_en)}</span>` : ""}
        </div>
        <div class="ro-bilingual">
          <div class="ro-box"><div class="ro-box-label">${escapeHtml(t("roContentZh"))}</div>${escapeHtml(st.content_zh || "—")}</div>
          <div class="ro-box"><div class="ro-box-label">${escapeHtml(t("roContentEn"))}</div>${escapeHtml(st.content_en || "—")}</div>
        </div>
        ${warningsHtml}
        ${chips ? `<div class="ro-meta-chips">${chips}</div>` : ""}
        ${photos ? `<div class="step-photos">${photos}</div>` : ""}
        ${ciTable}
      </div>`;
  }).join("");

  const canWrite = !sharedReadonly && (!state.me || !state.me.is_expired);
  const bannerTitle = sharedReadonly
    ? t("sopReadonlyBanner", { rev: data.revision })
    : t("revisionReadonlyBanner", { rev: data.revision });

  const gitButtonsHtml = !sharedReadonly
    ? `
      <button type="button" id="ro-diff-btn" class="btn-ghost">${icon("gitCompare", 15)}<span>${escapeHtml(t("compareWithDraftBtn"))}</span></button>
      ${
        canWrite
          ? `<button type="button" id="ro-restore-btn" class="btn-ghost">${icon("rotateCcw", 15)}<span>${escapeHtml(t("restoreRevBtn"))}</span></button>`
          : ""
      }
      <button type="button" id="back-to-draft-btn" class="btn-primary">${escapeHtml(t("backToDraftBtn"))}</button>
    `
    : "";

  ro.innerHTML = `
    <div class="revision-banner">
      <div class="revision-banner-info">
        <div class="revision-banner-title">${icon("lock", 16)}<span>${escapeHtml(bannerTitle)}</span></div>
        <div class="revision-banner-sub">${escapeHtml(data.note || t("revisionNoNote"))}${dt ? " ・ " + escapeHtml(dt) : ""}</div>
      </div>
      <div class="ro-banner-actions">
        <button type="button" id="ro-print-btn" class="btn-ghost">${icon("printer", 16)}<span>${escapeHtml(t("printSop"))}</span></button>
        ${gitButtonsHtml}
      </div>
    </div>
    <div class="ro-step-list">${stepsHtml || `<p class="empty-tip">${escapeHtml(t("revisionNoSteps"))}</p>`}</div>
  `;

  ro.querySelector("#ro-print-btn").addEventListener("click", () => {
    window.open(`/print/sop/${sopId}?revision=${data.revision}`, "_blank");
  });

  const diffBtn = ro.querySelector("#ro-diff-btn");
  if (diffBtn) {
    diffBtn.addEventListener("click", () => {
      if (state.currentSop) {
        openDiffModal(state.currentSop, {
          initialBase: data.revision,
          initialTarget: "draft",
          showToast,
        });
      }
    });
  }

  const restoreBtn = ro.querySelector("#ro-restore-btn");
  if (restoreBtn) {
    restoreBtn.addEventListener("click", async () => {
      const ok = await confirmModal({
        title: t("restoreRevConfirmTitle"),
        message: t("restoreRevConfirmMsg", { rev: data.revision }),
        confirmText: t("restoreRevBtn"),
        cancelText: t("cancel"),
      });
      if (!ok) return;
      restoreBtn.disabled = true;
      try {
        await api(`/api/sops/${sopId}/draft/restore`, {
          method: "POST",
          body: { revision: data.revision },
        });
        exitRevisionReadonly();
        if (showToast) showToast(t("revRestoredToast", { rev: data.revision }));
        if (onRestoredDraft) await onRestoredDraft();
      } catch (err) {
        restoreBtn.disabled = false;
        if (showToast) showToast(err.message, true);
      }
    });
  }

  const backBtn = ro.querySelector("#back-to-draft-btn");
  if (backBtn) {
    backBtn.addEventListener("click", () => {
      exitRevisionReadonly();
      if (onBackToDraft) onBackToDraft();
    });
  }

  ro.querySelectorAll(".step-thumb").forEach((img) =>
    img.addEventListener("click", () => {
      if (onOpenLightbox) onOpenLightbox(`/media/${img.dataset.media}`);
    })
  );
}

function ensureLangListener() {
  if (!wiredLang && typeof window !== "undefined") {
    wiredLang = true;
    window.addEventListener("langchange", () => {
      const roEl = document.getElementById("revision-readonly-view");
      if (lastReadonlyCtx && roEl && !roEl.classList.contains("hidden")) {
        renderReadonlyContent(
          lastReadonlyCtx.sopId,
          lastReadonlyCtx.data,
          lastReadonlyCtx.callbacks,
          { sharedReadonly: lastReadonlyCtx.sharedReadonly }
        );
      }
    });
  }
}

export async function openRevisionReadonly(
  sopId,
  revision,
  { onBackToDraft, onOpenLightbox, onRestoredDraft, showToast } = {}
) {
  const ro = document.getElementById("revision-readonly-view");
  const layout = document.getElementById("editor-layout");
  if (!ro || !layout) return;
  ensureLangListener();

  try {
    const data = await api(`/api/sops/${sopId}/revisions/${revision}`);
    closeRevisionPanel();
    layout.classList.add("hidden");
    ro.classList.remove("hidden");
    const callbacks = { onBackToDraft, onOpenLightbox, onRestoredDraft, showToast };
    lastReadonlyCtx = { sopId, data, callbacks, sharedReadonly: false };
    renderReadonlyContent(sopId, data, callbacks, { sharedReadonly: false });
  } catch (err) {
    if (showToast) showToast(t("revisionLoadFailed", { msg: err.message }), true);
  }
}

/** 供僅具 execute（唯讀檢視）權限的使用者在 SOP 管理直接檢視已發佈內容。 */
export function renderSharedPublishedReadonly(pubData, { onOpenLightbox, showToast } = {}) {
  const ro = document.getElementById("revision-readonly-view");
  const layout = document.getElementById("editor-layout");
  if (!ro || !layout) return;
  ensureLangListener();

  const data = {
    revision: pubData.revision,
    note: pubData.note,
    created_at: pubData.published_at || pubData.sop?.updated_at || "",
    steps: pubData.steps || [],
  };
  layout.classList.add("hidden");
  ro.classList.remove("hidden");
  const callbacks = { onOpenLightbox, showToast };
  lastReadonlyCtx = { sopId: pubData.sop.id, data, callbacks, sharedReadonly: true };
  renderReadonlyContent(pubData.sop.id, data, callbacks, { sharedReadonly: true });
}
