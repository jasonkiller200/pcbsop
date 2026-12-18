/** M2 步驟編輯器（右側欄：中英雙 tab、工具/規格/時間、照片預覽、單步翻譯、自檢項目表）+ M4 i18n。 */
import { api } from "../api.js";
import { icon } from "../icons.js";
import { state } from "../state.js";
import { escapeHtml } from "./sopList.js";
import { confirmModal } from "./modal.js";
import { openPhotoAnnotator } from "./photoAnnotator.js";
import { getLang, t } from "./i18n.js";

let cleanSnapshot = null;

function serializeEditorState(pane) {
  if (!pane) return null;
  const form = pane.querySelector("#step-edit-form");
  if (!form) return null;
  const fields = [
    "#ed-title-zh",
    "#ed-title-en",
    "#ed-content-zh",
    "#ed-content-en",
    "#ed-warnings-zh",
    "#ed-warnings-en",
    "#ed-tool",
    "#ed-spec",
    "#ed-duration",
  ].map((sel) => pane.querySelector(sel)?.value ?? "");
  const rows = Array.from(pane.querySelectorAll("tr.check-item-row")).map((tr) => [
    tr.querySelector(".ci-label-zh")?.value ?? "",
    tr.querySelector(".ci-label-en")?.value ?? "",
    tr.querySelector(".ci-type")?.value ?? "",
    tr.querySelector(".ci-unit")?.value ?? "",
    tr.querySelector(".ci-min")?.value ?? "",
    tr.querySelector(".ci-max")?.value ?? "",
    tr.querySelector(".ci-req")?.checked ? "1" : "0",
  ]);
  return JSON.stringify({ fields, rows });
}

function updateDirtyIndicator(pane) {
  if (!pane) return;
  const badge = pane.querySelector("#ed-unsaved-badge");
  if (!badge) return;
  const dirty = cleanSnapshot !== null && serializeEditorState(pane) !== cleanSnapshot;
  badge.textContent = t("unsavedBadge");
  badge.classList.toggle("hidden", !dirty);
}

export function isStepEditorDirty() {
  const pane = document.getElementById("step-editor-pane");
  if (!pane || cleanSnapshot === null) return false;
  const cur = serializeEditorState(pane);
  return cur !== null && cur !== cleanSnapshot;
}

export function resetStepEditorDirty() {
  const pane = document.getElementById("step-editor-pane");
  cleanSnapshot = serializeEditorState(pane);
  updateDirtyIndicator(pane);
}

function getCheckTypes() {
  return [
    { value: "bool", label: t("checkTypeBool") },
    { value: "number", label: t("checkTypeNumber") },
    { value: "text", label: t("checkTypeText") },
    { value: "photo", label: t("checkTypePhoto") },
  ];
}

function buildCheckRowHtml(item = {}) {
  const isEn = getLang() === "en";
  const opts = getCheckTypes()
    .map(
      (ct) =>
        `<option value="${ct.value}"${(item.type || "bool") === ct.value ? " selected" : ""}>${escapeHtml(ct.label)}</option>`
    )
    .join("");
  const reqChecked = item.required === undefined || item.required === null ? true : Boolean(item.required);
  const zhVal = item.label_zh || "";
  const enVal = item.label_en || "";
  const nameCellHtml = isEn
    ? `<input type="text" class="ci-label-en" value="${escapeHtml(enVal)}" aria-label="${escapeHtml(t("checkColLabelEn"))}" placeholder="${escapeHtml(t("checkLabelEnPlaceholder"))}">` +
      `<input type="hidden" class="ci-label-zh" value="${escapeHtml(zhVal)}">` +
      (zhVal ? `<span class="ci-translated-hint" title="${escapeHtml(zhVal)}">ZH: ${escapeHtml(zhVal)}</span>` : "")
    : `<input type="text" class="ci-label-zh" value="${escapeHtml(zhVal)}" aria-label="${escapeHtml(t("checkColLabelZh"))}" placeholder="${escapeHtml(t("checkLabelZhPlaceholder"))}">` +
      `<input type="hidden" class="ci-label-en" value="${escapeHtml(enVal)}">` +
      (enVal ? `<span class="ci-translated-hint" title="${escapeHtml(enVal)}">EN: ${escapeHtml(enVal)}</span>` : "");
  return `
    <tr class="check-item-row">
      <td class="col-label">${nameCellHtml}</td>
      <td class="col-type"><select class="ci-type" aria-label="${escapeHtml(t("checkColType"))}">${opts}</select></td>
      <td class="col-unit"><input type="text" class="ci-unit" value="${escapeHtml(item.unit || "")}" aria-label="${escapeHtml(t("checkColUnit"))}" placeholder="mm"></td>
      <td class="col-num"><input type="number" step="any" class="ci-min" value="${item.min_value ?? ""}" aria-label="${escapeHtml(t("checkColMin"))}"></td>
      <td class="col-num"><input type="number" step="any" class="ci-max" value="${item.max_value ?? ""}" aria-label="${escapeHtml(t("checkColMax"))}"></td>
      <td class="col-req"><input type="checkbox" class="ci-req" aria-label="${escapeHtml(t("checkColReq"))}"${reqChecked ? " checked" : ""}></td>
      <td class="col-del"><button type="button" class="row-del-btn" title="${escapeHtml(t("checkDeleteRowTitle"))}" aria-label="${escapeHtml(t("checkDeleteRowTitle"))}">${icon("x", 14)}</button></td>
    </tr>`;
}

function wireLangTabs(container) {
  container.querySelectorAll(".lang-tabs").forEach((tabs) => {
    const group = tabs.dataset.group;
    tabs.querySelectorAll(".lang-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        const lang = btn.dataset.lang;
        tabs.querySelectorAll(".lang-tab").forEach((b) => {
          const isActive = b.dataset.lang === lang;
          b.classList.toggle("active", isActive);
          b.setAttribute("aria-pressed", isActive ? "true" : "false");
        });
        container.querySelectorAll(`[data-lang-pane="${group}"]`).forEach((el) =>
          el.classList.toggle("hidden", el.dataset.lang !== lang)
        );
      });
    });
  });
}

async function uploadMultipartPhoto(url, method, formData) {
  const res = await fetch(url, { method, body: formData });
  let data = null;
  try {
    data = await res.json();
  } catch { /* ignore */ }
  if (!res.ok) {
    throw new Error((data && data.error) || `HTTP ${res.status}`);
  }
  return data;
}

function renderPhotosSection(pane, step, { onStepUpdated, onOpenLightbox, showToast } = {}) {
  const container = pane.querySelector("#ed-photos-container");
  if (!container) return;

  const names = step.photo_names || [];
  if (!names.length) {
    container.innerHTML = `<span class="muted" style="font-size:13px">${escapeHtml(t("noPhotosTip"))}</span>`;
    return;
  }

  container.innerHTML = `<div class="ed-photo-grid">${names
    .map((n, idx) => {
      const isPrimary = idx === 0;
      const primaryTag = isPrimary
        ? `<span class="ed-photo-primary-tag">${icon("star", 11)}<span>${escapeHtml(t("photoPrimaryBadge"))}</span></span>`
        : "";
      const setPrimaryBtn =
        !isPrimary && names.length > 1
          ? `<button type="button" class="ed-photo-btn ed-photo-primary" data-name="${escapeHtml(n)}" title="${escapeHtml(t("photoSetPrimaryBtn"))}" aria-label="${escapeHtml(t("photoSetPrimaryBtn"))}">${icon("star", 13)}</button>`
          : "";
      return `
        <div class="ed-photo-card${isPrimary ? " is-primary" : ""}">
          <div class="ed-photo-img-wrap">
            <img src="/media/${escapeHtml(n)}" data-media="${escapeHtml(n)}" alt="${escapeHtml(t("photosFieldLabel"))} ${idx + 1}" loading="lazy" decoding="async">
            ${primaryTag}
          </div>
          <div class="ed-photo-actions">
            <button type="button" class="ed-photo-btn ed-photo-ann" data-name="${escapeHtml(n)}" title="${escapeHtml(t("photoAnnotateBtn"))}">${icon("edit", 13)}<span>${escapeHtml(t("photoAnnotateBtn"))}</span></button>
            ${setPrimaryBtn}
            <button type="button" class="ed-photo-btn ed-photo-del" data-name="${escapeHtml(n)}" title="${escapeHtml(t("photoDeleteBtn"))}" aria-label="${escapeHtml(t("photoDeleteBtn"))}">${icon("trash", 13)}</button>
          </div>
        </div>`;
    })
    .join("")}</div>`;

  // 點圖放大檢視
  container.querySelectorAll(".ed-photo-img-wrap img").forEach((img) => {
    img.addEventListener("click", () => {
      if (onOpenLightbox) onOpenLightbox(`/media/${img.dataset.media}`);
    });
  });

  // 標註編輯（載入既有標註圖層，可再次單獨選取／移動／刪除）
  container.querySelectorAll(".ed-photo-ann").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const targetName = btn.dataset.name;
      let initialAnnotation = null;
      btn.disabled = true;
      try {
        const ann = await api(
          `/api/steps/${step.id}/photos/${encodeURIComponent(targetName)}/annotation`
        );
        if (ann && ann.has_layers) initialAnnotation = ann;
      } catch {
        // 讀不到圖層時直接以目前圖片開啟（相容舊照片）
      } finally {
        btn.disabled = false;
      }
      openPhotoAnnotator({
        src: `/media/${encodeURIComponent(targetName)}`,
        initialAnnotation,
        showToast,
        onSave: async ({ compositeBlob, baseBlob, annotation, mode }) => {
          const fd = new FormData();
          fd.append("photo", compositeBlob, "annotated.jpg");
          fd.append("mode", mode);
          fd.append("annotation", JSON.stringify(annotation));
          if (baseBlob) fd.append("base_photo", baseBlob, "base.jpg");
          const updated = await uploadMultipartPhoto(
            `/api/steps/${step.id}/photos/${encodeURIComponent(targetName)}`,
            "PUT",
            fd
          );
          step.photo_names = updated.photo_names || [];
          renderPhotosSection(pane, step, { onStepUpdated, onOpenLightbox, showToast });
          if (onStepUpdated) onStepUpdated(step);
          if (showToast) {
            showToast(t(mode === "copy" ? "photoAnnotatedCopyToast" : "photoAnnotatedSavedToast"));
          }
        },
      });
    });
  });

  // 設為主圖（排到第 1 張）
  container.querySelectorAll(".ed-photo-primary").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const targetName = btn.dataset.name;
      const cur = step.photo_names || [];
      const nextOrder = [targetName, ...cur.filter((x) => x !== targetName)];
      btn.disabled = true;
      try {
        const updated = await api(`/api/steps/${step.id}/photos/order`, {
          method: "PUT",
          body: { photo_names: nextOrder },
        });
        step.photo_names = updated.photo_names || [];
        renderPhotosSection(pane, step, { onStepUpdated, onOpenLightbox, showToast });
        if (onStepUpdated) onStepUpdated(step);
        if (showToast) showToast(t("photoPrimarySavedToast"));
      } catch (err) {
        btn.disabled = false;
        if (showToast) showToast(t("photoOrderFailedToast", { msg: err.message }), true);
      }
    });
  });

  // 刪除單張照片
  container.querySelectorAll(".ed-photo-del").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const targetName = btn.dataset.name;
      const ok = await confirmModal({
        title: t("confirmDeletePhotoTitle"),
        message: t("confirmDeletePhotoMsg"),
        confirmText: t("confirmDeleteBtn"),
        cancelText: t("cancel"),
        danger: true,
      });
      if (!ok) return;
      btn.disabled = true;
      try {
        const updated = await api(
          `/api/steps/${step.id}/photos/${encodeURIComponent(targetName)}`,
          { method: "DELETE" }
        );
        step.photo_names = updated.photo_names || [];
        renderPhotosSection(pane, step, { onStepUpdated, onOpenLightbox, showToast });
        if (onStepUpdated) onStepUpdated(step);
        if (showToast) showToast(t("photoDeletedToast"));
      } catch (err) {
        btn.disabled = false;
        if (showToast) showToast(t("photoDeleteFailedToast", { msg: err.message }), true);
      }
    });
  });
}

export function renderStepEditor(step, { onStepUpdated, onOpenLightbox, showToast } = {}) {
  const pane = document.getElementById("step-editor-pane");
  if (!pane) return;

  if (!step) {
    cleanSnapshot = null;
    pane.innerHTML = `<div class="editor-empty">${escapeHtml(t("editorEmptyTip"))}</div>`;
    return;
  }

  const translated = Boolean((step.title_zh || "").trim() && (step.title_en || "").trim());
  const defaultEn = getLang() === "en";
  const statusBadge = translated
    ? `<span id="ed-trans-badge" class="badge-ok">${escapeHtml(t("badgeTranslated"))}</span>`
    : `<span id="ed-trans-badge" class="badge-warn">${escapeHtml(t("badgeUntranslated"))}</span>`;

  const auditText =
    step.updated_by_name && step.updated_at
      ? t("stepLastEditedBy", {
          name: step.updated_by_name,
          time: (step.updated_at || "").slice(0, 16).replace("T", " "),
        })
      : "";

  const rowsHtml = (step.check_items || []).map((ci) => buildCheckRowHtml(ci)).join("");

  pane.innerHTML = `
    <div class="editor-step-head">
      <h3><span class="step-seq">${step.seq}</span> ${escapeHtml(t("editorStepHeading"))}</h3>
      <div class="editor-head-meta">
        <span id="ed-audit-meta" class="step-audit-meta ${auditText ? "" : "hidden"}">${escapeHtml(auditText)}</span>
        <span id="ed-unsaved-badge" class="badge-warn hidden"></span>
        ${statusBadge}
      </div>
    </div>

    <form id="step-edit-form" class="editor-form">
      <div class="field-group">
        <div class="field-header">
          <span class="field-label">${escapeHtml(t("stepTitleLabel"))}</span>
          <div class="lang-tabs" data-group="title" role="group" aria-label="${escapeHtml(t("stepTitleLabel"))}">
            <button type="button" class="lang-tab${defaultEn ? "" : " active"}" data-lang="zh" aria-pressed="${defaultEn ? "false" : "true"}">${escapeHtml(t("langTabZh"))}</button>
            <button type="button" class="lang-tab${defaultEn ? " active" : ""}" data-lang="en" aria-pressed="${defaultEn ? "true" : "false"}">${escapeHtml(t("langTabEn"))}</button>
          </div>
        </div>
        <input id="ed-title-zh" class="editor-input${defaultEn ? " hidden" : ""}" data-lang-pane="title" data-lang="zh"
               aria-label="${escapeHtml(t("stepTitleLabel"))} (${escapeHtml(t("langTabZh"))})"
               value="${escapeHtml(step.title_zh || "")}" placeholder="${escapeHtml(t("stepTitleZhPlaceholder"))}">
        <input id="ed-title-en" class="editor-input${defaultEn ? "" : " hidden"}" data-lang-pane="title" data-lang="en"
               aria-label="${escapeHtml(t("stepTitleLabel"))} (${escapeHtml(t("langTabEn"))})"
               value="${escapeHtml(step.title_en || "")}" placeholder="${escapeHtml(t("stepTitleEnPlaceholder"))}">
      </div>

      <div class="field-group">
        <div class="field-header">
          <span class="field-label">${escapeHtml(t("stepContentLabel"))}</span>
          <div class="lang-tabs" data-group="content" role="group" aria-label="${escapeHtml(t("stepContentLabel"))}">
            <button type="button" class="lang-tab${defaultEn ? "" : " active"}" data-lang="zh" aria-pressed="${defaultEn ? "false" : "true"}">${escapeHtml(t("langTabZh"))}</button>
            <button type="button" class="lang-tab${defaultEn ? " active" : ""}" data-lang="en" aria-pressed="${defaultEn ? "true" : "false"}">${escapeHtml(t("langTabEn"))}</button>
          </div>
        </div>
        <textarea id="ed-content-zh" class="editor-textarea${defaultEn ? " hidden" : ""}" rows="5" data-lang-pane="content" data-lang="zh"
                  aria-label="${escapeHtml(t("stepContentLabel"))} (${escapeHtml(t("langTabZh"))})"
                  placeholder="${escapeHtml(t("stepContentZhPlaceholder"))}">${escapeHtml(step.content_zh || "")}</textarea>
        <textarea id="ed-content-en" class="editor-textarea${defaultEn ? "" : " hidden"}" rows="5" data-lang-pane="content" data-lang="en"
                  aria-label="${escapeHtml(t("stepContentLabel"))} (${escapeHtml(t("langTabEn"))})"
                  placeholder="${escapeHtml(t("stepContentEnPlaceholder"))}">${escapeHtml(step.content_en || "")}</textarea>
      </div>

      <div class="field-group">
        <div class="field-header">
          <span class="field-label">${escapeHtml(t("stepWarningsLabel"))}</span>
          <div class="lang-tabs" data-group="warnings" role="group" aria-label="${escapeHtml(t("stepWarningsLabel"))}">
            <button type="button" class="lang-tab${defaultEn ? "" : " active"}" data-lang="zh" aria-pressed="${defaultEn ? "false" : "true"}">${escapeHtml(t("langTabZh"))}</button>
            <button type="button" class="lang-tab${defaultEn ? " active" : ""}" data-lang="en" aria-pressed="${defaultEn ? "true" : "false"}">${escapeHtml(t("langTabEn"))}</button>
          </div>
        </div>
        <textarea id="ed-warnings-zh" class="editor-textarea${defaultEn ? " hidden" : ""}" rows="2" data-lang-pane="warnings" data-lang="zh"
                  aria-label="${escapeHtml(t("stepWarningsLabel"))} (${escapeHtml(t("langTabZh"))})"
                  placeholder="${escapeHtml(t("stepWarningsZhPlaceholder"))}">${escapeHtml(step.warnings_zh || "")}</textarea>
        <textarea id="ed-warnings-en" class="editor-textarea${defaultEn ? "" : " hidden"}" rows="2" data-lang-pane="warnings" data-lang="en"
                  aria-label="${escapeHtml(t("stepWarningsLabel"))} (${escapeHtml(t("langTabEn"))})"
                  placeholder="${escapeHtml(t("stepWarningsEnPlaceholder"))}">${escapeHtml(step.warnings_en || "")}</textarea>
      </div>

      <div class="field-grid-3">
        <div class="field-group">
          <label class="field-label" for="ed-tool">${escapeHtml(t("toolFieldLabel"))}</label>
          <input id="ed-tool" class="editor-input" value="${escapeHtml(step.tool || "")}" placeholder="${escapeHtml(t("toolFieldPlaceholder"))}">
        </div>
        <div class="field-group">
          <label class="field-label" for="ed-spec">${escapeHtml(t("specFieldLabel"))}</label>
          <input id="ed-spec" class="editor-input" value="${escapeHtml(step.spec || "")}" placeholder="${escapeHtml(t("specFieldPlaceholder"))}">
        </div>
        <div class="field-group">
          <label class="field-label" for="ed-duration">${escapeHtml(t("durationFieldLabel"))}</label>
          <input id="ed-duration" type="number" min="0" class="editor-input" value="${step.duration_min ?? ""}" placeholder="${escapeHtml(t("durationFieldPlaceholder"))}">
        </div>
      </div>

      <div class="field-group">
        <div class="field-header">
          <span class="field-label">${escapeHtml(t("photosFieldLabel"))}</span>
          <div class="ed-photo-toolbar">
            <label class="btn-ghost">
              ${icon("camera", 15)}<span>${escapeHtml(t("addPhotoCameraBtn"))}</span>
              <input type="file" accept="image/*" capture="environment" class="ed-add-photo-input sr-only" aria-label="${escapeHtml(t("addPhotoCameraBtn"))}">
            </label>
            <label class="btn-ghost">
              ${icon("image", 15)}<span>${escapeHtml(t("addPhotoGalleryBtn"))}</span>
              <input type="file" accept="image/*" multiple class="ed-add-photo-input sr-only" aria-label="${escapeHtml(t("addPhotoGalleryBtn"))}">
            </label>
          </div>
        </div>
        <div id="ed-photos-container"></div>
      </div>

      <div class="editor-action-bar">
        <button type="submit" id="ed-save-btn" class="btn-primary">${icon("save", 16)}<span>${escapeHtml(t("saveStepBtn"))}</span></button>
        <button type="button" id="ed-polish-btn" class="btn-ghost">${icon("edit", 16)}<span>${escapeHtml(t("polishStepBtn"))}</span></button>
        <button type="button" id="ed-polish-translate-btn" class="btn-accent-soft">${icon("languages", 16)}<span>${escapeHtml(t("polishAndTranslateBtn"))}</span></button>
        <button type="button" id="ed-translate-btn" class="btn-accent-soft hidden">${escapeHtml(t("promptTranslateBtn"))}</button>
        <button type="button" id="ed-translate-direct-btn" class="btn-ghost">${icon("languages", 16)}<span>${escapeHtml(t("translateStepBtn"))}</span></button>
        <span id="ed-translate-status" class="translate-status-msg"></span>
      </div>
    </form>

    <div class="check-items-section">
      <div class="check-items-head">
        <h4>${escapeHtml(t("checkItemsHeading"))}</h4>
        <span class="muted" style="font-size:12px">${escapeHtml(t("checkItemsSub"))}</span>
      </div>
      <div class="table-wrap">
        <table class="check-table">
          <thead>
            <tr>
              <th class="col-label">${escapeHtml(t(defaultEn ? "checkColLabelEn" : "checkColLabelZh"))}</th>
              <th class="col-type">${escapeHtml(t("checkColType"))}</th>
              <th class="col-unit">${escapeHtml(t("checkColUnit"))}</th>
              <th class="col-num">${escapeHtml(t("checkColMin"))}</th>
              <th class="col-num">${escapeHtml(t("checkColMax"))}</th>
              <th class="col-req">${escapeHtml(t("checkColReq"))}</th>
              <th class="col-del"></th>
            </tr>
          </thead>
          <tbody id="ci-tbody">${rowsHtml}</tbody>
        </table>
      </div>
      <div class="check-items-foot">
        <button type="button" id="ci-add-btn" class="btn-ghost">${escapeHtml(t("addCheckItemBtn"))}</button>
        <button type="button" id="ci-translate-btn" class="btn-accent-soft">${icon("languages", 15)}<span id="ci-translate-label">${escapeHtml(t("translateCheckItemsBtn"))}</span></button>
        <button type="button" id="ci-save-btn" class="btn-primary">${escapeHtml(t("saveCheckItemsBtn"))}</button>
      </div>
    </div>
  `;

  wireLangTabs(pane);
  renderPhotosSection(pane, step, { onStepUpdated, onOpenLightbox, showToast });

  // 補傳新照片（拍照 / 相簿多選）
  pane.querySelectorAll(".ed-add-photo-input").forEach((inp) => {
    inp.addEventListener("change", async () => {
      const files = Array.from(inp.files || []).filter((f) => f && f.size > 0);
      inp.value = "";
      if (!files.length) return;
      const fd = new FormData();
      files.forEach((f, idx) => fd.append("photo", f, f.name || `photo_${idx + 1}.jpg`));
      try {
        const updated = await uploadMultipartPhoto(`/api/steps/${step.id}/photos`, "POST", fd);
        step.photo_names = updated.photo_names || [];
        renderPhotosSection(pane, step, { onStepUpdated, onOpenLightbox, showToast });
        if (onStepUpdated) onStepUpdated(step);
        if (showToast) showToast(t("photoUploadedToast"));
      } catch (err) {
        if (showToast) showToast(t("photoUploadFailedToast", { msg: err.message }), true);
      }
    });
  });

  // 儲存步驟、AI 中文潤飾、單步翻譯
  const saveForm = pane.querySelector("#step-edit-form");
  const saveBtn = pane.querySelector("#ed-save-btn");
  const polishBtn = pane.querySelector("#ed-polish-btn");
  const polishTransBtn = pane.querySelector("#ed-polish-translate-btn");
  const promptTransBtn = pane.querySelector("#ed-translate-btn");
  const directTransBtn = pane.querySelector("#ed-translate-direct-btn");
  const ciTranslateBtn = pane.querySelector("#ci-translate-btn");
  const ciTranslateLabel = pane.querySelector("#ci-translate-label");
  const transStatus = pane.querySelector("#ed-translate-status");
  const transBadge = pane.querySelector("#ed-trans-badge");
  const auditEl = pane.querySelector("#ed-audit-meta");
  const aiAllowed = !state.me || state.me.ai_enabled !== false;
  const isExpired = Boolean(state.me && state.me.is_expired);

  if (!aiAllowed) {
    [polishBtn, polishTransBtn, promptTransBtn, directTransBtn, ciTranslateBtn].forEach((b) => {
      if (!b) return;
      b.disabled = true;
      b.title = t("aiDisabledHint");
    });
  }
  if (isExpired) {
    saveBtn.disabled = true;
    const ciBtn = pane.querySelector("#ci-save-btn");
    if (ciBtn) ciBtn.disabled = true;
    if (ciTranslateBtn) ciTranslateBtn.disabled = true;
  }

  function setAiActionBusy(busy) {
    saveBtn.disabled = busy || isExpired;
    polishBtn.disabled = busy || !aiAllowed || isExpired;
    polishTransBtn.disabled = busy || !aiAllowed || isExpired;
    promptTransBtn.disabled = busy || !aiAllowed || isExpired;
    directTransBtn.disabled = busy || !aiAllowed || isExpired;
    if (ciTranslateBtn) ciTranslateBtn.disabled = busy || !aiAllowed || isExpired;
  }

  async function runPolish(alsoTranslate = false) {
    const titleZh = pane.querySelector("#ed-title-zh").value.trim();
    if (!titleZh) {
      if (showToast) showToast(t("stepTitleZhRequired"), true);
      pane.querySelector("#ed-title-zh").focus();
      return;
    }
    setAiActionBusy(true);
    transStatus.textContent = t(alsoTranslate ? "polishAndTranslatingStatus" : "polishingStatus");
    transStatus.classList.remove("err");
    try {
      const res = await api(`/api/steps/${step.id}/polish`, {
        method: "POST",
        body: {
          title_zh: titleZh,
          content_zh: pane.querySelector("#ed-content-zh").value,
          warnings_zh: pane.querySelector("#ed-warnings-zh").value,
          tool: pane.querySelector("#ed-tool").value.trim(),
          spec: pane.querySelector("#ed-spec").value.trim(),
          also_translate: alsoTranslate,
        },
      });
      const autoFilled = Array.isArray(res.auto_filled) ? res.auto_filled : [];
      const transErr = res.translation_error || null;
      delete res.auto_filled;
      delete res.translation_error;
      Object.assign(step, res);
      if (onStepUpdated) onStepUpdated(step);
      renderStepEditor(step, { onStepUpdated, onOpenLightbox, showToast });

      const fieldNameMap = {
        warnings_zh: t("stepWarningsLabel"),
        tool: t("toolFieldLabel"),
        spec: t("specFieldLabel"),
      };
      const filledLabels = autoFilled.map((k) => fieldNameMap[k] || k).join("、");
      const suffix = filledLabels ? t("polishAutoFilledSuffix", { fields: filledLabels }) : "";

      if (alsoTranslate && transErr) {
        if (showToast) showToast(t("polishPartialWarnToast", { msg: transErr }), true);
      } else if (alsoTranslate) {
        if (showToast) showToast(t("polishAndTranslateToast") + suffix);
      } else {
        if (showToast) showToast(t("polishSuccessToast") + suffix);
      }
    } catch (err) {
      transStatus.textContent = err.message;
      transStatus.classList.add("err");
      if (showToast) showToast(err.message, true);
      setAiActionBusy(false);
    }
  }

  polishBtn.addEventListener("click", () => runPolish(false));
  polishTransBtn.addEventListener("click", () => runPolish(true));

  saveForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const titleZh = pane.querySelector("#ed-title-zh").value.trim();
    const titleEn = pane.querySelector("#ed-title-en").value.trim();
    if (!titleZh && !titleEn) {
      if (showToast) showToast(t("stepTitleZhRequired"), true);
      return;
    }
    const durRaw = pane.querySelector("#ed-duration").value.trim();
    const body = {
      title_zh: titleZh,
      title_en: titleEn,
      content_zh: pane.querySelector("#ed-content-zh").value,
      content_en: pane.querySelector("#ed-content-en").value,
      warnings_zh: pane.querySelector("#ed-warnings-zh").value,
      warnings_en: pane.querySelector("#ed-warnings-en").value,
      tool: pane.querySelector("#ed-tool").value.trim(),
      spec: pane.querySelector("#ed-spec").value.trim(),
      duration_min: durRaw === "" ? null : Number(durRaw),
      expected_updated_at: step.updated_at || null,
    };
    saveBtn.disabled = true;
    try {
      const updated = await api(`/api/steps/${step.id}`, { method: "PUT", body });
      Object.assign(step, updated);
      if (auditEl && updated.updated_by_name && updated.updated_at) {
        auditEl.textContent = t("stepLastEditedBy", {
          name: updated.updated_by_name,
          time: (updated.updated_at || "").slice(0, 16).replace("T", " "),
        });
        auditEl.classList.remove("hidden");
      }
      if (onStepUpdated) onStepUpdated(updated);
      resetStepEditorDirty();
      if (aiAllowed) {
        promptTransBtn.classList.remove("hidden");
        promptTransBtn.textContent = t("promptTranslateBtn");
      }
      transStatus.textContent = t("stepSavedHint");
      transStatus.classList.remove("err");
      if (showToast) showToast(t("stepSavedEditorToast"));
    } catch (err) {
      if (err.status === 409 && err.data && err.data.code === "conflict" && err.data.latest_step) {
        const latest = err.data.latest_step;
        const reload = await confirmModal({
          title: t("conflictModalTitle"),
          message: t("conflictModalMsg", { user: latest.updated_by_name || "—" }),
          confirmText: t("conflictReloadBtn"),
          cancelText: t("conflictKeepMineBtn"),
        });
        if (reload) {
          Object.assign(step, latest);
          if (onStepUpdated) onStepUpdated(latest);
          renderStepEditor(latest, { onStepUpdated, onOpenLightbox, showToast });
        } else {
          // 保留目前輸入框內容，但同步基準時間戳，讓使用者再次點擊儲存時可覆蓋
          step.updated_at = latest.updated_at;
        }
        return;
      }
      if (showToast) showToast(t("saveFailedToast", { msg: err.message }), true);
    } finally {
      saveBtn.disabled = isExpired;
    }
  });

  // 單步翻譯
  async function runTranslate() {
    setAiActionBusy(true);
    transStatus.textContent = t("translatingStatus");
    transStatus.classList.remove("err");
    try {
      const updated = await api(`/api/steps/${step.id}/translate`, {
        method: "POST",
        body: { ui_lang: getLang() },
      });
      Object.assign(step, updated);
      if (onStepUpdated) onStepUpdated(updated);
      renderStepEditor(updated, { onStepUpdated, onOpenLightbox, showToast });
      if (showToast) showToast(t("translationUpdatedToast"));
    } catch (err) {
      transBadge.className = "badge-pending";
      transBadge.textContent = t("badgePendingTranslate");
      transStatus.textContent = t("translationPendingStatus", { msg: err.message });
      transStatus.classList.add("err");
      promptTransBtn.classList.remove("hidden");
      promptTransBtn.textContent = t("retryTranslateBtn");
      if (showToast) showToast(err.message, true);
    } finally {
      setAiActionBusy(false);
    }
  }
  promptTransBtn.addEventListener("click", runTranslate);
  directTransBtn.addEventListener("click", runTranslate);

  // 自檢項目表格
  const tbody = pane.querySelector("#ci-tbody");
  function wireRowDelete(tr) {
    tr.querySelector(".row-del-btn").addEventListener("click", () => {
      tr.remove();
      updateDirtyIndicator(pane);
    });
  }
  tbody.querySelectorAll("tr").forEach(wireRowDelete);

  pane.querySelector("#ci-add-btn").addEventListener("click", () => {
    const tmp = document.createElement("tbody");
    tmp.innerHTML = buildCheckRowHtml({ type: "bool", required: 1 });
    const tr = tmp.firstElementChild;
    wireRowDelete(tr);
    tbody.appendChild(tr);
    updateDirtyIndicator(pane);
    (getLang() === "en" ? tr.querySelector(".ci-label-en") : tr.querySelector(".ci-label-zh")).focus();
  });

  pane.addEventListener("input", () => updateDirtyIndicator(pane));
  pane.addEventListener("change", () => updateDirtyIndicator(pane));
  resetStepEditorDirty();

  const ciSaveBtn = pane.querySelector("#ci-save-btn");

  function collectCheckItemsFromTable() {
    const rows = Array.from(tbody.querySelectorAll("tr.check-item-row"));
    const items = [];
    for (let i = 0; i < rows.length; i++) {
      const tr = rows[i];
      const labelZh = tr.querySelector(".ci-label-zh").value.trim();
      const labelEn = tr.querySelector(".ci-label-en").value.trim();
      if (!labelZh && !labelEn) {
        if (showToast) showToast(t("checkItemLabelRequired", { row: i + 1 }), true);
        (getLang() === "en" ? tr.querySelector(".ci-label-en") : tr.querySelector(".ci-label-zh")).focus();
        return null;
      }
      const minStr = tr.querySelector(".ci-min").value.trim();
      const maxStr = tr.querySelector(".ci-max").value.trim();
      items.push({
        label_zh: labelZh,
        label_en: labelEn || null,
        type: tr.querySelector(".ci-type").value,
        unit: tr.querySelector(".ci-unit").value.trim() || null,
        min_value: minStr === "" ? null : Number(minStr),
        max_value: maxStr === "" ? null : Number(maxStr),
        required: tr.querySelector(".ci-req").checked ? 1 : 0,
      });
    }
    return items;
  }

  function syncCheckRowsDirtySnapshot() {
    if (!cleanSnapshot) {
      resetStepEditorDirty();
      return;
    }
    try {
      const prev = JSON.parse(cleanSnapshot);
      const cur = JSON.parse(serializeEditorState(pane));
      if (prev && cur) {
        prev.rows = cur.rows;
        cleanSnapshot = JSON.stringify(prev);
      }
    } catch {
      resetStepEditorDirty();
    }
    updateDirtyIndicator(pane);
  }

  if (ciTranslateBtn) {
    ciTranslateBtn.addEventListener("click", async () => {
      const items = collectCheckItemsFromTable();
      if (items === null) return;
      if (!items.length) {
        if (showToast) showToast(t("checkItemsEmptyForTranslate"), true);
        return;
      }
      setAiActionBusy(true);
      ciSaveBtn.disabled = true;
      if (ciTranslateLabel) ciTranslateLabel.textContent = t("translatingCheckItemsBtn");
      try {
        const stepContext = {
          title_zh: pane.querySelector("#ed-title-zh")?.value?.trim() || "",
          title_en: pane.querySelector("#ed-title-en")?.value?.trim() || "",
          content_zh: pane.querySelector("#ed-content-zh")?.value || "",
          content_en: pane.querySelector("#ed-content-en")?.value || "",
          warnings_zh: pane.querySelector("#ed-warnings-zh")?.value || "",
          warnings_en: pane.querySelector("#ed-warnings-en")?.value || "",
          tool: pane.querySelector("#ed-tool")?.value?.trim() || "",
          spec: pane.querySelector("#ed-spec")?.value?.trim() || "",
        };
        const res = await api(`/api/steps/${step.id}/check-items/translate`, {
          method: "POST",
          body: { items, ui_lang: getLang(), step_context: stepContext },
        });
        step.check_items = res.items || [];
        tbody.innerHTML = step.check_items.map((ci) => buildCheckRowHtml(ci)).join("");
        tbody.querySelectorAll("tr").forEach(wireRowDelete);
        if (onStepUpdated) onStepUpdated(step);
        syncCheckRowsDirtySnapshot();
        if (showToast) showToast(t("checkItemsTranslatedToast", { count: step.check_items.length }));
      } catch (err) {
        if (showToast) showToast(t("checkItemsTranslateFailedToast", { msg: err.message }), true);
      } finally {
        setAiActionBusy(false);
        ciSaveBtn.disabled = isExpired;
        if (ciTranslateLabel) ciTranslateLabel.textContent = t("translateCheckItemsBtn");
      }
    });
  }

  ciSaveBtn.addEventListener("click", async () => {
    const items = collectCheckItemsFromTable();
    if (items === null) return;
    ciSaveBtn.disabled = true;
    try {
      const res = await api(`/api/steps/${step.id}/check-items`, {
        method: "PUT",
        body: { items },
      });
      step.check_items = res.items || [];
      if (onStepUpdated) onStepUpdated(step);
      syncCheckRowsDirtySnapshot();
      if (showToast) showToast(t("checkItemsSavedToast", { count: step.check_items.length }));
    } catch (err) {
      if (showToast) showToast(t("checkItemsSaveFailedToast", { msg: err.message }), true);
    } finally {
      ciSaveBtn.disabled = isExpired;
    }
  });
}
