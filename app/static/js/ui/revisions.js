/** M2 修訂歷史面板與已發佈版本唯讀檢視（M4：全模式 i18n + 列印工作指示單）。 */
import { api } from "../api.js";
import { icon } from "../icons.js";
import { escapeHtml } from "./sopList.js";
import { t } from "./i18n.js";

let lastReadonlyCtx = null; // { sopId, data, callbacks }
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

function renderReadonlyContent(sopId, data, { onBackToDraft, onOpenLightbox } = {}) {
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

  ro.innerHTML = `
    <div class="revision-banner">
      <div class="revision-banner-info">
        <div class="revision-banner-title">${icon("lock", 16)}<span>${escapeHtml(t("revisionReadonlyBanner", { rev: data.revision }))}</span></div>
        <div class="revision-banner-sub">${escapeHtml(data.note || t("revisionNoNote"))}${dt ? " ・ " + escapeHtml(dt) : ""}</div>
      </div>
      <div class="ro-banner-actions">
        <button type="button" id="ro-print-btn" class="btn-ghost">${icon("printer", 16)}<span>${escapeHtml(t("printSop"))}</span></button>
        <button type="button" id="back-to-draft-btn" class="btn-primary">${escapeHtml(t("backToDraftBtn"))}</button>
      </div>
    </div>
    <div class="ro-step-list">${stepsHtml || `<p class="empty-tip">${escapeHtml(t("revisionNoSteps"))}</p>`}</div>
  `;

  ro.querySelector("#ro-print-btn").addEventListener("click", () => {
    window.open(`/print/sop/${sopId}?revision=${data.revision}`, "_blank");
  });
  ro.querySelector("#back-to-draft-btn").addEventListener("click", () => {
    exitRevisionReadonly();
    if (onBackToDraft) onBackToDraft();
  });
  ro.querySelectorAll(".step-thumb").forEach((img) =>
    img.addEventListener("click", () => {
      if (onOpenLightbox) onOpenLightbox(`/media/${img.dataset.media}`);
    })
  );
}

export async function openRevisionReadonly(sopId, revision, { onBackToDraft, onOpenLightbox, showToast } = {}) {
  const ro = document.getElementById("revision-readonly-view");
  const layout = document.getElementById("editor-layout");
  if (!ro || !layout) return;

  if (!wiredLang && typeof window !== "undefined") {
    wiredLang = true;
    window.addEventListener("langchange", () => {
      const roEl = document.getElementById("revision-readonly-view");
      if (lastReadonlyCtx && roEl && !roEl.classList.contains("hidden")) {
        renderReadonlyContent(lastReadonlyCtx.sopId, lastReadonlyCtx.data, lastReadonlyCtx.callbacks);
      }
    });
  }

  try {
    const data = await api(`/api/sops/${sopId}/revisions/${revision}`);
    closeRevisionPanel();
    layout.classList.add("hidden");
    ro.classList.remove("hidden");
    lastReadonlyCtx = { sopId, data, callbacks: { onBackToDraft, onOpenLightbox } };
    renderReadonlyContent(sopId, data, { onBackToDraft, onOpenLightbox });
  } catch (err) {
    if (showToast) showToast(t("revisionLoadFailed", { msg: err.message }), true);
  }
}
