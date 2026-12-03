/** M2 步驟編輯器（右側欄：中英雙 tab、工具/規格/時間、照片預覽、單步翻譯、自檢項目表）+ M4 i18n。 */
import { api } from "../api.js";
import { icon } from "../icons.js";
import { escapeHtml } from "./sopList.js";
import { t } from "./i18n.js";

function getCheckTypes() {
  return [
    { value: "bool", label: t("checkTypeBool") },
    { value: "number", label: t("checkTypeNumber") },
    { value: "text", label: t("checkTypeText") },
    { value: "photo", label: t("checkTypePhoto") },
  ];
}

function buildCheckRowHtml(item = {}) {
  const opts = getCheckTypes()
    .map(
      (ct) =>
        `<option value="${ct.value}"${(item.type || "bool") === ct.value ? " selected" : ""}>${escapeHtml(ct.label)}</option>`
    )
    .join("");
  const reqChecked = item.required === undefined || item.required === null ? true : Boolean(item.required);
  return `
    <tr class="check-item-row">
      <td><input type="text" class="ci-label-zh" value="${escapeHtml(item.label_zh || "")}" placeholder="${escapeHtml(t("checkLabelZhPlaceholder"))}"></td>
      <td><input type="text" class="ci-label-en" value="${escapeHtml(item.label_en || "")}" placeholder="${escapeHtml(t("checkLabelEnPlaceholder"))}"></td>
      <td class="col-type"><select class="ci-type">${opts}</select></td>
      <td class="col-unit"><input type="text" class="ci-unit" value="${escapeHtml(item.unit || "")}" placeholder="mm"></td>
      <td class="col-num"><input type="number" step="any" class="ci-min" value="${item.min_value ?? ""}"></td>
      <td class="col-num"><input type="number" step="any" class="ci-max" value="${item.max_value ?? ""}"></td>
      <td class="col-req"><input type="checkbox" class="ci-req"${reqChecked ? " checked" : ""}></td>
      <td class="col-del"><button type="button" class="row-del-btn" title="${escapeHtml(t("checkDeleteRowTitle"))}" aria-label="${escapeHtml(t("checkDeleteRowTitle"))}">${icon("x", 14)}</button></td>
    </tr>`;
}

function wireLangTabs(container) {
  container.querySelectorAll(".lang-tabs").forEach((tabs) => {
    const group = tabs.dataset.group;
    tabs.querySelectorAll(".lang-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        const lang = btn.dataset.lang;
        tabs.querySelectorAll(".lang-tab").forEach((b) =>
          b.classList.toggle("active", b.dataset.lang === lang)
        );
        container.querySelectorAll(`[data-lang-pane="${group}"]`).forEach((el) =>
          el.classList.toggle("hidden", el.dataset.lang !== lang)
        );
      });
    });
  });
}

export function renderStepEditor(step, { onStepUpdated, onOpenLightbox, showToast } = {}) {
  const pane = document.getElementById("step-editor-pane");
  if (!pane) return;

  if (!step) {
    pane.innerHTML = `<div class="editor-empty">${escapeHtml(t("editorEmptyTip"))}</div>`;
    return;
  }

  const translated = Boolean((step.title_en || "").trim());
  const statusBadge = translated
    ? `<span id="ed-trans-badge" class="badge-ok">${escapeHtml(t("badgeTranslated"))}</span>`
    : `<span id="ed-trans-badge" class="badge-warn">${escapeHtml(t("badgeUntranslated"))}</span>`;

  const photosHtml = (step.photo_names || []).length
    ? (step.photo_names || [])
        .map((n) => `<img class="step-thumb" src="/media/${escapeHtml(n)}" data-media="${escapeHtml(n)}" alt="" loading="lazy" decoding="async">`)
        .join("")
    : `<span class="muted" style="font-size:13px">${escapeHtml(t("noPhotosTip"))}</span>`;

  const rowsHtml = (step.check_items || []).map((ci) => buildCheckRowHtml(ci)).join("");

  pane.innerHTML = `
    <div class="editor-step-head">
      <h3><span class="step-seq">${step.seq}</span> ${escapeHtml(t("editorStepHeading"))}</h3>
      <div style="display:flex;align-items:center;gap:8px">
        ${statusBadge}
      </div>
    </div>

    <form id="step-edit-form" class="editor-form">
      <div class="field-group">
        <div class="field-header">
          <span class="field-label">${escapeHtml(t("stepTitleLabel"))}</span>
          <div class="lang-tabs" data-group="title">
            <button type="button" class="lang-tab active" data-lang="zh">${escapeHtml(t("langTabZh"))}</button>
            <button type="button" class="lang-tab" data-lang="en">${escapeHtml(t("langTabEn"))}</button>
          </div>
        </div>
        <input id="ed-title-zh" class="editor-input" data-lang-pane="title" data-lang="zh"
               value="${escapeHtml(step.title_zh || "")}" placeholder="${escapeHtml(t("stepTitleZhPlaceholder"))}" required>
        <input id="ed-title-en" class="editor-input hidden" data-lang-pane="title" data-lang="en"
               value="${escapeHtml(step.title_en || "")}" placeholder="${escapeHtml(t("stepTitleEnPlaceholder"))}">
      </div>

      <div class="field-group">
        <div class="field-header">
          <span class="field-label">${escapeHtml(t("stepContentLabel"))}</span>
          <div class="lang-tabs" data-group="content">
            <button type="button" class="lang-tab active" data-lang="zh">${escapeHtml(t("langTabZh"))}</button>
            <button type="button" class="lang-tab" data-lang="en">${escapeHtml(t("langTabEn"))}</button>
          </div>
        </div>
        <textarea id="ed-content-zh" class="editor-textarea" rows="5" data-lang-pane="content" data-lang="zh"
                  placeholder="${escapeHtml(t("stepContentZhPlaceholder"))}">${escapeHtml(step.content_zh || "")}</textarea>
        <textarea id="ed-content-en" class="editor-textarea hidden" rows="5" data-lang-pane="content" data-lang="en"
                  placeholder="${escapeHtml(t("stepContentEnPlaceholder"))}">${escapeHtml(step.content_en || "")}</textarea>
      </div>

      <div class="field-group">
        <div class="field-header">
          <span class="field-label">${escapeHtml(t("stepWarningsLabel"))}</span>
          <div class="lang-tabs" data-group="warnings">
            <button type="button" class="lang-tab active" data-lang="zh">${escapeHtml(t("langTabZh"))}</button>
            <button type="button" class="lang-tab" data-lang="en">${escapeHtml(t("langTabEn"))}</button>
          </div>
        </div>
        <textarea id="ed-warnings-zh" class="editor-textarea" rows="2" data-lang-pane="warnings" data-lang="zh"
                  placeholder="${escapeHtml(t("stepWarningsZhPlaceholder"))}">${escapeHtml(step.warnings_zh || "")}</textarea>
        <textarea id="ed-warnings-en" class="editor-textarea hidden" rows="2" data-lang-pane="warnings" data-lang="en"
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
        <span class="field-label">${escapeHtml(t("photosFieldLabel"))}</span>
        <div class="step-photos">${photosHtml}</div>
      </div>

      <div class="editor-action-bar">
        <button type="submit" id="ed-save-btn" class="btn-primary">${escapeHtml(t("saveStepBtn"))}</button>
        <button type="button" id="ed-translate-btn" class="btn-accent-soft hidden">${escapeHtml(t("promptTranslateBtn"))}</button>
        <button type="button" id="ed-translate-direct-btn" class="btn-ghost">${escapeHtml(t("translateStepBtn"))}</button>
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
              <th>${escapeHtml(t("checkColLabelZh"))}</th>
              <th>${escapeHtml(t("checkColLabelEn"))}</th>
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
        <button type="button" id="ci-save-btn" class="btn-primary">${escapeHtml(t("saveCheckItemsBtn"))}</button>
      </div>
    </div>
  `;

  wireLangTabs(pane);

  // 照片燈箱
  pane.querySelectorAll(".step-thumb").forEach((img) =>
    img.addEventListener("click", () => {
      if (onOpenLightbox) onOpenLightbox(`/media/${img.dataset.media}`);
    })
  );

  // 儲存步驟
  const saveForm = pane.querySelector("#step-edit-form");
  const saveBtn = pane.querySelector("#ed-save-btn");
  const promptTransBtn = pane.querySelector("#ed-translate-btn");
  const directTransBtn = pane.querySelector("#ed-translate-direct-btn");
  const transStatus = pane.querySelector("#ed-translate-status");
  const transBadge = pane.querySelector("#ed-trans-badge");

  saveForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const titleZh = pane.querySelector("#ed-title-zh").value.trim();
    if (!titleZh) {
      if (showToast) showToast(t("stepTitleZhRequired"), true);
      return;
    }
    const durRaw = pane.querySelector("#ed-duration").value.trim();
    const body = {
      title_zh: titleZh,
      title_en: pane.querySelector("#ed-title-en").value.trim(),
      content_zh: pane.querySelector("#ed-content-zh").value,
      content_en: pane.querySelector("#ed-content-en").value,
      warnings_zh: pane.querySelector("#ed-warnings-zh").value,
      warnings_en: pane.querySelector("#ed-warnings-en").value,
      tool: pane.querySelector("#ed-tool").value.trim(),
      spec: pane.querySelector("#ed-spec").value.trim(),
      duration_min: durRaw === "" ? null : Number(durRaw),
    };
    saveBtn.disabled = true;
    try {
      const updated = await api(`/api/steps/${step.id}`, { method: "PUT", body });
      Object.assign(step, updated);
      if (onStepUpdated) onStepUpdated(updated);
      promptTransBtn.classList.remove("hidden");
      promptTransBtn.textContent = t("promptTranslateBtn");
      transStatus.textContent = t("stepSavedHint");
      transStatus.classList.remove("err");
      if (showToast) showToast(t("stepSavedEditorToast"));
    } catch (err) {
      if (showToast) showToast(t("saveFailedToast", { msg: err.message }), true);
    } finally {
      saveBtn.disabled = false;
    }
  });

  // 單步翻譯
  async function runTranslate() {
    promptTransBtn.disabled = true;
    directTransBtn.disabled = true;
    transStatus.textContent = t("translatingStatus");
    transStatus.classList.remove("err");
    try {
      const updated = await api(`/api/steps/${step.id}/translate`, { method: "POST" });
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
      promptTransBtn.disabled = false;
      directTransBtn.disabled = false;
    }
  }
  promptTransBtn.addEventListener("click", runTranslate);
  directTransBtn.addEventListener("click", runTranslate);

  // 自檢項目表格
  const tbody = pane.querySelector("#ci-tbody");
  function wireRowDelete(tr) {
    tr.querySelector(".row-del-btn").addEventListener("click", () => tr.remove());
  }
  tbody.querySelectorAll("tr").forEach(wireRowDelete);

  pane.querySelector("#ci-add-btn").addEventListener("click", () => {
    const tmp = document.createElement("tbody");
    tmp.innerHTML = buildCheckRowHtml({ type: "bool", required: 1 });
    const tr = tmp.firstElementChild;
    wireRowDelete(tr);
    tbody.appendChild(tr);
    tr.querySelector(".ci-label-zh").focus();
  });

  const ciSaveBtn = pane.querySelector("#ci-save-btn");
  ciSaveBtn.addEventListener("click", async () => {
    const rows = Array.from(tbody.querySelectorAll("tr.check-item-row"));
    const items = [];
    for (let i = 0; i < rows.length; i++) {
      const tr = rows[i];
      const labelZh = tr.querySelector(".ci-label-zh").value.trim();
      if (!labelZh) {
        if (showToast) showToast(t("checkItemLabelRequired", { row: i + 1 }), true);
        tr.querySelector(".ci-label-zh").focus();
        return;
      }
      const minStr = tr.querySelector(".ci-min").value.trim();
      const maxStr = tr.querySelector(".ci-max").value.trim();
      items.push({
        label_zh: labelZh,
        label_en: tr.querySelector(".ci-label-en").value.trim() || null,
        type: tr.querySelector(".ci-type").value,
        unit: tr.querySelector(".ci-unit").value.trim() || null,
        min_value: minStr === "" ? null : Number(minStr),
        max_value: maxStr === "" ? null : Number(maxStr),
        required: tr.querySelector(".ci-req").checked ? 1 : 0,
      });
    }
    ciSaveBtn.disabled = true;
    try {
      const res = await api(`/api/steps/${step.id}/check-items`, {
        method: "PUT",
        body: { items },
      });
      step.check_items = res.items || [];
      if (onStepUpdated) onStepUpdated(step);
      if (showToast) showToast(t("checkItemsSavedToast", { count: step.check_items.length }));
    } catch (err) {
      if (showToast) showToast(t("checkItemsSaveFailedToast", { msg: err.message }), true);
    } finally {
      ciSaveBtn.disabled = false;
    }
  });
}
