/** M3 模式 C：裝配執行（工單清單、開工單、逐步檢視器+門控+自檢容差判定+離線 outbox、唯讀工單詳情+CSV）。 */
import { api } from "../api.js";
import { icon } from "../icons.js";
import { state } from "../state.js";
import { isServerUnreachableError, outboxAdd, uuid } from "../offlineStore.js";
import { escapeHtml } from "./sopList.js";
import { openLightbox, refreshOutboxBar, showToast } from "./fieldCapture.js";
import { openAiDrawer } from "./aiAssistant.js";
import { confirmModal } from "./modal.js";
import { pickLang, t } from "./i18n.js";

const viewEl = () => document.getElementById("checklist-view");

let mode = "list"; // 'list' | 'exec' | 'detail'
let statusFilter = ""; // '' | 'in_progress' | 'passed' | 'failed'
let workOrders = [];
let woSummary = { total: 0, in_progress: 0, passed: 0, failed: 0 };
let publishedSops = [];
let activeWo = null;
let activeStepIdx = 0;
let showNewForm = false;
let showEarlyFail = false;
let initialized = false;

// 暫存未送出的步驟表單輸入（切換語系時不遺失輸入內容）
// key: `${woId}:${stepId}` -> { values: { [ciId]: string }, photos: { [ciId]: {name, data_base64} }, extraPhoto: {name, data_base64}|null, clientUuid: string }
const stepDrafts = new Map();

function fmtDt(iso) {
  return iso ? String(iso).slice(0, 16).replace("T", " ") : "—";
}

function getDraft(woId, step) {
  const key = `${woId}:${step.step_id}`;
  let draft = stepDrafts.get(key);
  if (!draft) {
    const values = {};
    const photos = {};
    for (const cv of step.check_values || []) {
      if (cv.value_text != null) values[cv.check_item_id] = String(cv.value_text);
      if (cv.photo_name) photos[cv.check_item_id] = { existingName: cv.photo_name };
    }
    draft = {
      values,
      photos,
      extraPhoto: null,
      clientUuid: step.client_uuid || uuid(),
    };
    stepDrafts.set(key, draft);
  }
  return draft;
}

function clearDraftsForWo(woId) {
  const prefix = `${woId}:`;
  for (const k of Array.from(stepDrafts.keys())) {
    if (k.startsWith(prefix)) stepDrafts.delete(k);
  }
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const idx = result.indexOf(",");
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error("讀取照片失敗"));
    reader.readAsDataURL(file);
  });
}

function isStepUnlocked(steps, idx) {
  for (let i = 0; i < idx; i++) {
    if (steps[i].status !== "checked" && steps[i].status !== "queued") return false;
  }
  return true;
}

function findNextStepIndex(steps) {
  const idx = steps.findIndex((s) => s.status !== "checked" && s.status !== "queued");
  return idx >= 0 ? idx : Math.max(0, steps.length - 1);
}

function isOutOfRange(ci, valStr) {
  if (ci.type !== "number") return false;
  if (ci.min_value == null && ci.max_value == null) return false;
  if (valStr === "" || valStr == null) return false;
  const num = Number(valStr);
  if (!Number.isFinite(num)) return false;
  if (ci.min_value != null && num < Number(ci.min_value)) return true;
  if (ci.max_value != null && num > Number(ci.max_value)) return true;
  return false;
}

function countMissingRequired(step, draft) {
  let missing = 0;
  for (const ci of step.check_items || []) {
    const val = (draft.values[ci.id] ?? "").trim();
    if (ci.type === "photo") {
      const hasPhoto = Boolean(draft.photos[ci.id] || val);
      if (ci.required && !hasPhoto) missing++;
    } else if (ci.type === "number") {
      if (ci.required && val === "") missing++;
      else if (val !== "" && Number.isNaN(Number(val))) missing++;
    } else if (ci.type === "bool") {
      if (ci.required && val !== "1" && val !== "0") missing++;
    } else {
      if (ci.required && val === "") missing++;
    }
  }
  return missing;
}

function isStepFormValid(step, draft) {
  return countMissingRequired(step, draft) === 0;
}

function renderToleranceHint(ci) {
  const unit = ci.unit || "";
  if (ci.min_value != null && ci.max_value != null) {
    return t("toleranceRange", { min: ci.min_value, max: ci.max_value, unit }).trim();
  }
  if (ci.min_value != null) {
    return t("toleranceMin", { min: ci.min_value, unit }).trim();
  }
  if (ci.max_value != null) {
    return t("toleranceMax", { max: ci.max_value, unit }).trim();
  }
  return "";
}

async function loadListData() {
  const qs = statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : "";
  const reqs = [
    api(`/api/work-orders${qs}`),
    api("/api/sops"),
  ];
  if (statusFilter) {
    reqs.push(api("/api/work-orders"));
  }
  const [woList, sopList, allList] = await Promise.all(reqs);
  workOrders = woList || [];
  publishedSops = (sopList || []).filter((s) => Number(s.current_revision || 0) > 0);
  const full = statusFilter ? (allList || []) : workOrders;
  woSummary = {
    total: full.length,
    in_progress: full.filter((w) => w.status === "in_progress").length,
    passed: full.filter((w) => w.status === "passed").length,
    failed: full.filter((w) => w.status === "failed").length,
  };
}

export async function refreshChecklistView() {
  const el = viewEl();
  if (!el || el.classList.contains("hidden")) return;
  try {
    if (mode === "list") {
      await loadListData();
      renderListView();
    } else if (activeWo) {
      activeWo = await api(`/api/work-orders/${activeWo.id}`);
      if (mode === "exec") {
        if (activeWo.status !== "in_progress") {
          mode = "detail";
          renderDetailView();
        } else {
          activeStepIdx = Math.min(activeStepIdx, Math.max(0, activeWo.steps.length - 1));
          renderExecView();
        }
      } else {
        renderDetailView();
      }
    }
  } catch (err) {
    showToast(t("loadFailed", { msg: err.message }), true);
  }
}

export async function enterChecklist() {
  if (!initialized) {
    initialized = true;
    window.addEventListener("langchange", () => {
      const el = viewEl();
      if (!el || el.classList.contains("hidden")) return;
      renderCurrent();
    });
  }
  mode = "list";
  activeWo = null;
  showNewForm = false;
  showEarlyFail = false;
  try {
    await loadListData();
    renderListView();
  } catch (err) {
    showToast(t("loadFailed", { msg: err.message }), true);
    renderListView();
  }
}

export function resetChecklistState() {
  mode = "list";
  statusFilter = "";
  workOrders = [];
  woSummary = { total: 0, in_progress: 0, passed: 0, failed: 0 };
  publishedSops = [];
  activeWo = null;
  activeStepIdx = 0;
  showNewForm = false;
  showEarlyFail = false;
  stepDrafts.clear();
}

function renderCurrent() {
  if (mode === "list") renderListView();
  else if (mode === "exec") renderExecView();
  else if (mode === "detail") renderDetailView();
}

/* ==================== 1. 工單清單 ==================== */

function renderListView() {
  const el = viewEl();
  if (!el) return;

  const isAdmin = state.me && state.me.role === "admin";
  const heading = isAdmin ? t("allWorkOrders") : t("myWorkOrders");

  const filters = [
    { key: "", label: t("filterAll") },
    { key: "in_progress", label: t("status_in_progress") },
    { key: "passed", label: t("status_passed") },
    { key: "failed", label: t("status_failed") },
  ];
  const filterHtml = filters
    .map(
      (f) =>
        `<button type="button" class="wo-filter-btn${statusFilter === f.key ? " active" : ""}" data-status="${f.key}" aria-pressed="${statusFilter === f.key ? "true" : "false"}">${escapeHtml(f.label)}</button>`
    )
    .join("");

  const sopOptions = publishedSops.length
    ? publishedSops
        .map((s) => {
          const title = pickLang(s, "title");
          const model = s.machine_model ? ` (${s.machine_model})` : "";
          return `<option value="${s.id}">${escapeHtml(title)}${escapeHtml(model)} — v${s.current_revision}</option>`;
        })
        .join("")
    : `<option value="">${escapeHtml(t("noPublishedSops"))}</option>`;

  const newFormHtml = showNewForm
    ? `
      <form id="new-wo-form" class="new-wo-form">
        <label>${escapeHtml(t("selectSop"))}
          <select id="new-wo-sop" ${publishedSops.length ? "" : "disabled"} required>
            ${sopOptions}
          </select>
        </label>
        <label>${escapeHtml(t("unitSerial"))}
          <input id="new-wo-serial" type="text" placeholder="${escapeHtml(t("unitSerialPlaceholder"))}">
        </label>
        <div class="form-actions">
          <button type="submit" id="new-wo-submit" class="btn-primary" ${publishedSops.length ? "" : "disabled"}>${escapeHtml(t("startWorkOrder"))}</button>
          <button type="button" id="new-wo-cancel" class="btn-ghost">${escapeHtml(t("cancel"))}</button>
        </div>
      </form>`
    : "";

  const statsHtml = `
    <div class="bento-stats-grid cols-4">
      <button type="button" class="bento-stat-card${statusFilter === "" ? " active" : ""}" data-status="" aria-pressed="${statusFilter === "" ? "true" : "false"}">
        <div class="bento-stat-top"><span>${escapeHtml(t("statTotalWorkOrders"))}</span></div>
        <div class="bento-stat-val">${woSummary.total}</div>
      </button>
      <button type="button" class="bento-stat-card tone-info${statusFilter === "in_progress" ? " active" : ""}" data-status="in_progress" aria-pressed="${statusFilter === "in_progress" ? "true" : "false"}">
        <div class="bento-stat-top"><span>${escapeHtml(t("status_in_progress"))}</span></div>
        <div class="bento-stat-val">${woSummary.in_progress}</div>
      </button>
      <button type="button" class="bento-stat-card tone-emerald${statusFilter === "passed" ? " active" : ""}" data-status="passed" aria-pressed="${statusFilter === "passed" ? "true" : "false"}">
        <div class="bento-stat-top"><span>${escapeHtml(t("status_passed"))}</span></div>
        <div class="bento-stat-val">${woSummary.passed}</div>
      </button>
      <button type="button" class="bento-stat-card tone-danger${statusFilter === "failed" ? " active" : ""}" data-status="failed" aria-pressed="${statusFilter === "failed" ? "true" : "false"}">
        <div class="bento-stat-top"><span>${escapeHtml(t("status_failed"))}</span></div>
        <div class="bento-stat-val">${woSummary.failed}</div>
      </button>
    </div>`;

  const listHtml = workOrders.length
    ? workOrders
        .map((wo) => {
          const title = pickLang(wo, "sop_title");
          const statusLabel = t(`status_${wo.status}`);
          const checked = wo.checked_steps ?? 0;
          const total = wo.total_steps ?? 0;
          const woPct = total > 0 ? Math.round((checked / total) * 100) : 0;
          const stepsMeta = t("stepsCount", { checked, total });
          const canContinue =
            wo.status === "in_progress" &&
            state.me &&
            (state.me.role === "admin" || state.me.id === wo.operator_id);
          return `
            <div class="wo-card wo-status-${escapeHtml(wo.status)}" data-wo-id="${wo.id}" role="button" tabindex="0">
              <div class="wo-card-main">
                <div class="wo-card-top">
                  <span class="wo-id-tag">#${wo.id}</span>
                  ${wo.unit_serial ? `<span class="model-chip">${escapeHtml(wo.unit_serial)}</span>` : ""}
                  <span class="wo-badge wo-badge-${escapeHtml(wo.status)}">${escapeHtml(statusLabel)}</span>
                </div>
                <div class="wo-card-title">${escapeHtml(title)} <span class="model-chip">v${wo.revision}</span></div>
                <div class="wo-card-meta-bar">
                  <span class="wo-card-meta">${escapeHtml(wo.operator_name || "")} · ${escapeHtml(stepsMeta)} · ${escapeHtml(fmtDt(wo.started_at))}</span>
                  <div class="wo-mini-progress" aria-hidden="true"><div class="wo-mini-fill" style="width:${woPct}%"></div></div>
                </div>
              </div>
              <div class="wo-card-actions">
                ${canContinue ? `<button type="button" class="btn-primary wo-continue-btn" data-wo-id="${wo.id}">${escapeHtml(t("continueBtn"))}</button>` : `<span class="sop-card-arrow" aria-hidden="true">${icon("chevronRight", 18)}</span>`}
              </div>
            </div>`;
        })
        .join("")
    : `
      <div class="empty-state-card">
        <span class="empty-state-icon">${icon("clipboard", 22)}</span>
        <p class="empty-tip">${escapeHtml(t("emptyWorkOrders"))}</p>
      </div>`;

  el.innerHTML = `
    <div class="wo-list-head">
      <h2>${escapeHtml(heading)}</h2>
      <button type="button" id="new-wo-toggle-btn" class="btn-primary" aria-expanded="${showNewForm ? "true" : "false"}">${escapeHtml(t("newWorkOrder"))}</button>
    </div>
    ${statsHtml}
    <div class="wo-filter-bar" role="group" aria-label="${escapeHtml(heading)}">${filterHtml}</div>
    ${newFormHtml}
    <div class="wo-list">${listHtml}</div>
  `;

  el.querySelector("#new-wo-toggle-btn").addEventListener("click", () => {
    showNewForm = !showNewForm;
    renderListView();
    if (showNewForm) el.querySelector("#new-wo-sop")?.focus();
  });

  el.querySelectorAll(".wo-filter-btn, button.bento-stat-card").forEach((btn) =>
    btn.addEventListener("click", async () => {
      statusFilter = btn.dataset.status || "";
      try {
        await loadListData();
        renderListView();
      } catch (err) {
        showToast(t("loadFailed", { msg: err.message }), true);
      }
    })
  );

  const form = el.querySelector("#new-wo-form");
  if (form) {
    el.querySelector("#new-wo-cancel").addEventListener("click", () => {
      showNewForm = false;
      renderListView();
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const sopId = Number(el.querySelector("#new-wo-sop").value);
      const unitSerial = el.querySelector("#new-wo-serial").value.trim();
      if (!sopId) {
        showToast(t("selectSopRequired"), true);
        return;
      }
      const btn = el.querySelector("#new-wo-submit");
      btn.disabled = true;
      try {
        const created = await api("/api/work-orders", {
          method: "POST",
          body: { sop_id: sopId, unit_serial: unitSerial || null },
        });
        showNewForm = false;
        activeWo = created;
        clearDraftsForWo(created.id);
        activeStepIdx = findNextStepIndex(created.steps || []);
        showEarlyFail = false;
        mode = "exec";
        renderExecView();
      } catch (err) {
        showToast(t("submitFailed", { msg: err.message }), true);
        btn.disabled = false;
      }
    });
  }

  el.querySelectorAll(".wo-continue-btn").forEach((btn) =>
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      await openWorkOrderExec(Number(btn.dataset.woId));
    })
  );

  el.querySelectorAll(".wo-card").forEach((card) => {
    card.addEventListener("click", async () => {
      await openWorkOrderDetail(Number(card.dataset.woId));
    });
    card.addEventListener("keydown", async (e) => {
      if (e.target !== card) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        await openWorkOrderDetail(Number(card.dataset.woId));
      }
    });
  });
}

async function openWorkOrderExec(woId) {
  try {
    activeWo = await api(`/api/work-orders/${woId}`);
    if (activeWo.status !== "in_progress") {
      mode = "detail";
      renderDetailView();
      return;
    }
    activeStepIdx = findNextStepIndex(activeWo.steps || []);
    showEarlyFail = false;
    mode = "exec";
    renderExecView();
  } catch (err) {
    showToast(t("loadFailed", { msg: err.message }), true);
  }
}

async function openWorkOrderDetail(woId) {
  try {
    activeWo = await api(`/api/work-orders/${woId}`);
    mode = "detail";
    renderDetailView();
  } catch (err) {
    showToast(t("loadFailed", { msg: err.message }), true);
  }
}

/* ==================== 2. 步驟執行視圖 ==================== */

function renderExecView() {
  const el = viewEl();
  if (!el || !activeWo) return;

  const steps = activeWo.steps || [];
  const total = steps.length;
  const checkedCount = steps.filter((s) => s.status === "checked").length;
  const allChecked = total > 0 && checkedCount === total;
  const pct = total > 0 ? Math.round((checkedCount / total) * 100) : 0;

  if (activeStepIdx >= total) activeStepIdx = Math.max(0, total - 1);
  const step = steps[activeStepIdx] || null;
  const draft = step ? getDraft(activeWo.id, step) : null;

  const sopTitle = pickLang(activeWo, "sop_title");
  const progressText = allChecked
    ? t("allStepsChecked", { total })
    : t("stepProgress", { n: activeStepIdx + 1, total });

  const pillsHtml = steps
    .map((s, idx) => {
      const unlocked = isStepUnlocked(steps, idx);
      const isCurrent = idx === activeStepIdx;
      const cls = [
        "step-pill",
        s.status === "checked" ? "checked" : "",
        isCurrent ? "active" : "",
        !unlocked ? "locked" : "",
      ]
        .filter(Boolean)
        .join(" ");
      const pillIcon = s.status === "checked" ? icon("check", 12) : !unlocked ? icon("lock", 12) : "";
      const stateText = s.status === "checked" ? t("checkedStatus") : !unlocked ? t("stepLockedTip") : t("pendingStatus");
      const pillLabel = `${t("stepProgress", { n: s.seq, total })} (${stateText})`;
      return `<button type="button" class="${cls}" data-idx="${idx}" aria-label="${escapeHtml(pillLabel)}"${isCurrent ? ' aria-current="step"' : ""} ${unlocked ? "" : "disabled"}>${pillIcon}<span>${s.seq}</span></button>`;
    })
    .join("");

  let stepCardHtml = "";
  if (step) {
    const title = pickLang(step, "title");
    const content = pickLang(step, "content");
    const warnings = pickLang(step, "warnings");
    const sopPhotos = step.sop_photo_names || [];
    const heroPhoto = sopPhotos.length
      ? `<img class="exec-hero-photo" src="/media/${escapeHtml(sopPhotos[0])}" data-media="${escapeHtml(sopPhotos[0])}" alt="" decoding="async">`
      : "";
    const extraThumbs =
      sopPhotos.length > 1
        ? `<div class="exec-extra-thumbs">${sopPhotos
            .slice(1)
            .map(
              (n) =>
                `<img class="step-thumb" src="/media/${escapeHtml(n)}" data-media="${escapeHtml(n)}" alt="" loading="lazy" decoding="async">`
            )
            .join("")}</div>`
        : "";

    const warningHtml = warnings.trim()
      ? `<div class="exec-warning"><div class="exec-warning-head">${icon("alert", 16)}<span>${escapeHtml(t("warningLabel"))}</span></div>${escapeHtml(warnings)}</div>`
      : "";

    const chips = [
      step.tool ? `<span class="exec-chip">${icon("wrench", 14)}<span>${escapeHtml(t("toolLabel"))}: ${escapeHtml(step.tool)}</span></span>` : "",
      step.spec ? `<span class="exec-chip">${icon("ruler", 14)}<span>${escapeHtml(t("specLabel"))}: ${escapeHtml(step.spec)}</span></span>` : "",
      step.duration_min != null
        ? `<span class="exec-chip">${icon("clock", 14)}<span>${escapeHtml(t("durationLabel"))}: ${step.duration_min} ${escapeHtml(t("minutesUnit"))}</span></span>`
        : "",
    ]
      .filter(Boolean)
      .join("");

    const checkItems = step.check_items || [];
    const hasPhotoCheckItem = checkItems.some((ci) => ci.type === "photo");

    const checkFieldsHtml = checkItems.length
      ? checkItems
          .map((ci) => {
            const label = pickLang(ci, "label");
            const reqHtml = ci.required ? `<span class="req-badge">${escapeHtml(t("requiredMark"))}</span>` : "";
            const curVal = draft.values[ci.id] ?? "";

            if (ci.type === "number") {
              const hint = renderToleranceHint(ci);
              const oor = isOutOfRange(ci, curVal);
              return `
                <div class="check-field" data-ci-id="${ci.id}" data-ci-type="number">
                  <div class="check-field-label">
                    <span>${escapeHtml(label)}</span>
                    ${reqHtml}
                  </div>
                  ${hint ? `<div class="tolerance-hint">${escapeHtml(hint)}</div>` : ""}
                  <div class="num-input-row">
                    <input type="number" step="any" class="check-input ci-num-input${oor ? " out-of-range" : ""}"
                           data-ci-id="${ci.id}" value="${escapeHtml(curVal)}"
                           aria-label="${escapeHtml(label)}"
                           aria-invalid="${oor ? "true" : "false"}"
                           aria-describedby="ng-warn-${ci.id}"
                           placeholder="${escapeHtml(t("numberPlaceholder"))}">
                    ${ci.unit ? `<span class="unit-tag">${escapeHtml(ci.unit)}</span>` : ""}
                  </div>
                  <div id="ng-warn-${ci.id}" class="ng-inline-warn${oor ? "" : " hidden"}" data-ng-warn="${ci.id}" role="alert">${icon("alert", 14)}<span>${escapeHtml(t("outOfRangeWarn"))}</span></div>
                </div>`;
            }

            if (ci.type === "bool") {
              return `
                <div class="check-field" data-ci-id="${ci.id}" data-ci-type="bool">
                  <div class="check-field-label">
                    <span>${escapeHtml(label)}</span>
                    ${reqHtml}
                  </div>
                  <div class="bool-btn-group" role="group" aria-label="${escapeHtml(label)}">
                    <button type="button" class="bool-btn ci-bool-btn${curVal === "1" ? " ok-active" : ""}" data-ci-id="${ci.id}" data-val="1" aria-pressed="${curVal === "1" ? "true" : "false"}">${escapeHtml(t("okBtn"))}</button>
                    <button type="button" class="bool-btn ci-bool-btn${curVal === "0" ? " ng-active" : ""}" data-ci-id="${ci.id}" data-val="0" aria-pressed="${curVal === "0" ? "true" : "false"}">${escapeHtml(t("ngBtn"))}</button>
                  </div>
                </div>`;
            }

            if (ci.type === "photo") {
              const ph = draft.photos[ci.id];
              const previewSrc = ph
                ? ph.data_base64
                  ? `data:image/jpeg;base64,${ph.data_base64}`
                  : ph.existingName
                    ? `/media/${escapeHtml(ph.existingName)}`
                    : ""
                : "";
              return `
                <div class="check-field" data-ci-id="${ci.id}" data-ci-type="photo">
                  <div class="check-field-label">
                    <span>${escapeHtml(label)}</span>
                    ${reqHtml}
                  </div>
                  <div class="photo-capture-row">
                    <label class="btn-ghost">
                      ${icon("camera", 16)}<span>${escapeHtml(t("takePhotoBtn"))}</span>
                      <input type="file" accept="image/*" capture="environment" class="ci-photo-input sr-only" data-ci-id="${ci.id}" aria-label="${escapeHtml(label)} - ${escapeHtml(t("takePhotoBtn"))}">
                    </label>
                    <label class="btn-ghost">
                      ${icon("image", 16)}<span>${escapeHtml(t("pickGalleryBtn"))}</span>
                      <input type="file" accept="image/*" class="ci-photo-input sr-only" data-ci-id="${ci.id}" aria-label="${escapeHtml(label)} - ${escapeHtml(t("pickGalleryBtn"))}">
                    </label>
                    ${previewSrc ? `<img class="photo-preview-sm ci-photo-thumb" src="${previewSrc}" alt="">` : ""}
                    ${ph ? `<button type="button" class="btn-ghost ci-photo-remove" data-ci-id="${ci.id}">${escapeHtml(t("removePhoto"))}</button>` : ""}
                  </div>
                </div>`;
            }

            // text
            return `
              <div class="check-field" data-ci-id="${ci.id}" data-ci-type="text">
                <div class="check-field-label">
                  <span>${escapeHtml(label)}</span>
                  ${reqHtml}
                </div>
                <input type="text" class="check-input ci-text-input" data-ci-id="${ci.id}"
                       aria-label="${escapeHtml(label)}"
                       value="${escapeHtml(curVal)}" placeholder="${escapeHtml(t("textPlaceholder"))}">
              </div>`;
          })
          .join("")
      : `<p class="empty-tip">${escapeHtml(t("noCheckItems"))}</p>`;

    const extraPhotoHtml = !hasPhotoCheckItem
      ? `
        <div class="check-field">
          <div class="check-field-label"><span>${escapeHtml(t("extraPhotoLabel"))}</span></div>
          <div class="photo-capture-row">
            <label class="btn-ghost">
              ${icon("camera", 16)}<span>${escapeHtml(t("takePhotoBtn"))}</span>
              <input type="file" accept="image/*" capture="environment" class="step-extra-photo-input sr-only" aria-label="${escapeHtml(t("extraPhotoLabel"))} - ${escapeHtml(t("takePhotoBtn"))}">
            </label>
            <label class="btn-ghost">
              ${icon("image", 16)}<span>${escapeHtml(t("pickGalleryBtn"))}</span>
              <input type="file" accept="image/*" class="step-extra-photo-input sr-only" aria-label="${escapeHtml(t("extraPhotoLabel"))} - ${escapeHtml(t("pickGalleryBtn"))}">
            </label>
            ${draft.extraPhoto ? `<img class="photo-preview-sm" src="data:image/jpeg;base64,${draft.extraPhoto.data_base64}" alt="">` : ""}
            ${draft.extraPhoto ? `<button type="button" class="btn-ghost" id="step-extra-photo-remove">${escapeHtml(t("removePhoto"))}</button>` : ""}
          </div>
        </div>`
      : "";

    const missingCount = countMissingRequired(step, draft);
    const validNow = missingCount === 0;
    const btnText = step.status === "checked" ? t("recheckStep") : t("completeStep");
    const missingHintHtml = `<p id="step-missing-hint" class="step-missing-hint${missingCount > 0 ? "" : " hidden"}" aria-live="polite">${missingCount > 0 ? escapeHtml(t("missingCheckHint", { count: missingCount })) : ""}</p>`;

    stepCardHtml = `
      <div class="exec-step-card">
        ${heroPhoto}
        ${extraThumbs}
        <div class="exec-step-title-row">
          <span class="step-seq">${step.seq}</span>
          <h3>${escapeHtml(title)}</h3>
          ${step.status === "checked" ? `<span class="badge-ok">${icon("check", 12)}<span>${escapeHtml(t("stepCompletedTag"))}</span></span>` : ""}
        </div>
        ${content ? `<div class="exec-step-content">${escapeHtml(content)}</div>` : ""}
        ${warningHtml}
        ${chips ? `<div class="exec-chips">${chips}</div>` : ""}

        <div class="exec-check-section">
          <h4>${escapeHtml(t("checkSectionTitle"))}</h4>
          ${checkFieldsHtml}
          ${extraPhotoHtml}
          ${missingHintHtml}
          <button type="button" id="complete-step-btn" class="complete-step-btn" ${validNow ? "" : "disabled"}>${escapeHtml(btnText)}</button>
        </div>
      </div>`;
  }

  const completeBoxHtml = allChecked
    ? `
      <div class="complete-box" id="wo-complete-box">
        <h3>${escapeHtml(t("completeSectionTitle"))}</h3>
        <p class="muted complete-hint">${escapeHtml(t("completeSectionHint"))}</p>
        <label for="wo-complete-note" class="complete-note-label">${escapeHtml(t("noteLabel"))}</label>
        <textarea id="wo-complete-note" rows="3" placeholder="${escapeHtml(t("notePlaceholder"))}"></textarea>
        <div class="complete-btn-row">
          <button type="button" id="wo-pass-btn" class="btn-pass-lg">${icon("check", 18)}<span>${escapeHtml(t("passOrderBtn"))}</span></button>
          <button type="button" id="wo-fail-btn" class="btn-fail-lg">${icon("x", 18)}<span>${escapeHtml(t("failOrderBtn"))}</span></button>
        </div>
      </div>`
    : `
      <div class="early-fail-box">
        <button type="button" id="early-fail-toggle" class="btn-ghost" aria-expanded="${showEarlyFail ? "true" : "false"}">${escapeHtml(t("earlyFailToggle"))}</button>
        ${showEarlyFail ? `
          <div class="early-fail-body">
            <p class="muted early-fail-hint">${escapeHtml(t("earlyFailHint"))}</p>
            <textarea id="wo-early-fail-note" class="early-fail-textarea" rows="2" aria-label="${escapeHtml(t("noteLabel"))}" placeholder="${escapeHtml(t("notePlaceholder"))}"></textarea>
            <button type="button" id="wo-early-fail-btn" class="btn-fail-lg">${icon("x", 18)}<span>${escapeHtml(t("failOrderBtn"))}</span></button>
          </div>` : ""}
      </div>`;

  el.innerHTML = `
    <div class="exec-head">
      <button type="button" id="exec-back-btn" class="btn-ghost">${escapeHtml(t("backToList"))}</button>
      <div class="exec-meta-title">
        <h2>#${activeWo.id} ${escapeHtml(sopTitle)} <span class="muted">v${activeWo.revision}</span></h2>
        <div class="exec-meta-sub">${activeWo.unit_serial ? `${escapeHtml(t("unitSerial"))}: ${escapeHtml(activeWo.unit_serial)} ・ ` : ""}${escapeHtml(activeWo.operator_name || "")}</div>
      </div>
      <div class="detail-head-actions">
        <button type="button" id="exec-ai-btn" class="btn-ai">${icon("bot", 16)}<span>${escapeHtml(t("aiAssistant"))}</span></button>
        <button type="button" id="exec-detail-btn" class="btn-ghost">${escapeHtml(t("detailBtn"))}</button>
      </div>
    </div>

    <div class="exec-progress-box">
      <div class="exec-progress-top">
        <span>${escapeHtml(progressText)}</span>
        <span class="muted">${checkedCount}/${total} (${pct}%)</span>
      </div>
      <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
      <div class="step-pills">${pillsHtml}</div>
    </div>

    ${stepCardHtml}
    ${completeBoxHtml}
  `;

  // 返回清單 & 查看詳情
  el.querySelector("#exec-back-btn").addEventListener("click", async () => {
    mode = "list";
    activeWo = null;
    await loadListData().catch(() => {});
    renderListView();
  });
  el.querySelector("#exec-ai-btn").addEventListener("click", () => {
    if (!activeWo) return;
    openAiDrawer({
      id: activeWo.sop_id,
      title_zh: activeWo.sop_title_zh,
      title_en: activeWo.sop_title_en,
      machine_model: activeWo.machine_model,
      current_revision: activeWo.revision,
      mode: "execute",
    });
  });
  el.querySelector("#exec-detail-btn").addEventListener("click", () => {
    mode = "detail";
    renderDetailView();
  });

  // 步驟切換（門控：已解鎖才可點）
  el.querySelectorAll(".step-pill").forEach((pill) =>
    pill.addEventListener("click", () => {
      const idx = Number(pill.dataset.idx);
      if (!isStepUnlocked(steps, idx)) {
        showToast(t("stepLockedTip"), true);
        return;
      }
      activeStepIdx = idx;
      renderExecView();
    })
  );

  // 燈箱
  el.querySelectorAll("[data-media]").forEach((img) =>
    img.addEventListener("click", () => openLightbox(`/media/${img.dataset.media}`))
  );

  // 核對區表單綁定
  if (step && draft) {
    const submitBtn = el.querySelector("#complete-step-btn");
    const missingHintEl = el.querySelector("#step-missing-hint");
    const syncSubmitDisabled = () => {
      const missing = countMissingRequired(step, draft);
      if (submitBtn) submitBtn.disabled = missing > 0;
      if (missingHintEl) {
        missingHintEl.textContent = missing > 0 ? t("missingCheckHint", { count: missing }) : "";
        missingHintEl.classList.toggle("hidden", missing === 0);
      }
    };

    // number 即時容差判定（input 事件紅框警示 + aria-invalid）
    el.querySelectorAll(".ci-num-input").forEach((inp) => {
      const cid = Number(inp.dataset.ciId);
      const ci = (step.check_items || []).find((c) => c.id === cid);
      inp.addEventListener("input", () => {
        draft.values[cid] = inp.value;
        const oor = ci ? isOutOfRange(ci, inp.value.trim()) : false;
        inp.classList.toggle("out-of-range", oor);
        inp.setAttribute("aria-invalid", oor ? "true" : "false");
        const warnEl = el.querySelector(`[data-ng-warn="${cid}"]`);
        if (warnEl) warnEl.classList.toggle("hidden", !oor);
        syncSubmitDisabled();
      });
    });

    // text 輸入
    el.querySelectorAll(".ci-text-input").forEach((inp) => {
      const cid = Number(inp.dataset.ciId);
      inp.addEventListener("input", () => {
        draft.values[cid] = inp.value;
        syncSubmitDisabled();
      });
    });

    // bool OK/NG 大按鈕
    el.querySelectorAll(".ci-bool-btn").forEach((btn) => {
      const cid = Number(btn.dataset.ciId);
      const val = btn.dataset.val;
      btn.addEventListener("click", () => {
        draft.values[cid] = val;
        el.querySelectorAll(`.ci-bool-btn[data-ci-id="${cid}"]`).forEach((b) => {
          const isOk = b.dataset.val === "1" && val === "1";
          const isNg = b.dataset.val === "0" && val === "0";
          b.classList.toggle("ok-active", isOk);
          b.classList.toggle("ng-active", isNg);
          b.setAttribute("aria-pressed", isOk || isNg ? "true" : "false");
        });
        syncSubmitDisabled();
      });
    });

    // photo check item
    el.querySelectorAll(".ci-photo-input").forEach((inp) => {
      const cid = Number(inp.dataset.ciId);
      inp.addEventListener("change", async () => {
        const file = inp.files && inp.files[0];
        if (!file) return;
        try {
          const b64 = await fileToBase64(file);
          draft.photos[cid] = { name: file.name || "check.jpg", data_base64: b64 };
          draft.values[cid] = file.name || "check.jpg";
          renderExecView();
        } catch (err) {
          showToast(t("submitFailed", { msg: err.message }), true);
        }
      });
    });
    el.querySelectorAll(".ci-photo-remove").forEach((btn) => {
      const cid = Number(btn.dataset.ciId);
      btn.addEventListener("click", () => {
        delete draft.photos[cid];
        delete draft.values[cid];
        renderExecView();
      });
    });

    // extra step photo (camera or gallery)
    el.querySelectorAll(".step-extra-photo-input").forEach((extraInput) => {
      extraInput.addEventListener("change", async () => {
        const file = extraInput.files && extraInput.files[0];
        if (!file) return;
        try {
          const b64 = await fileToBase64(file);
          draft.extraPhoto = { name: file.name || "evidence.jpg", data_base64: b64 };
          renderExecView();
        } catch (err) {
          showToast(t("submitFailed", { msg: err.message }), true);
        }
      });
    });
    const extraRemove = el.querySelector("#step-extra-photo-remove");
    if (extraRemove) {
      extraRemove.addEventListener("click", () => {
        draft.extraPhoto = null;
        renderExecView();
      });
    }

    // 完成本步送出
    if (submitBtn) {
      submitBtn.addEventListener("click", async () => {
        if (!isStepFormValid(step, draft)) return;
        submitBtn.disabled = true;

        // 若該步先前已完成，重新核對時給新 client_uuid；否則重用本次 client_uuid 確保冪等
        const clientUuid = step.status === "checked" ? uuid() : draft.clientUuid;
        const valuesPayload = [];
        const photosPayload = [];

        for (const ci of step.check_items || []) {
          const v = draft.values[ci.id];
          if (ci.type === "photo") {
            const ph = draft.photos[ci.id];
            if (ph && ph.data_base64) {
              photosPayload.push({ name: ph.name, data_base64: ph.data_base64, check_item_id: ci.id });
              valuesPayload.push({ check_item_id: ci.id, value_text: ph.name });
            } else if (ph && ph.existingName) {
              valuesPayload.push({ check_item_id: ci.id, value_text: ph.existingName });
            }
          } else if (v !== undefined && String(v).trim() !== "") {
            valuesPayload.push({ check_item_id: ci.id, value_text: String(v).trim() });
          }
        }
        if (draft.extraPhoto && draft.extraPhoto.data_base64) {
          photosPayload.push({
            name: draft.extraPhoto.name,
            data_base64: draft.extraPhoto.data_base64,
          });
        }

        const payload = {
          values: valuesPayload,
          photos: photosPayload,
          client_uuid: clientUuid,
        };

        const queueOffline = async () => {
          await outboxAdd({
            id: clientUuid,
            userId: state.me ? state.me.id : null,
            kind: "workorder_check",
            workOrderId: activeWo.id,
            stepId: step.step_id,
            payload,
            createdAt: new Date().toISOString(),
          });
          step.status = "queued";
          delete stepDrafts[step.step_id];
          if (activeStepIdx < activeWo.steps.length - 1) {
            activeStepIdx += 1;
          }
          refreshOutboxBar();
          showToast(t("offlineQueuedToast"));
          renderStepView();
        };

        if (!navigator.onLine) {
          await queueOffline();
          submitBtn.disabled = false;
          return;
        }

        try {
          const res = await fetch(
            `/api/work-orders/${activeWo.id}/steps/${step.step_id}/check`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payload),
            }
          );
          if (!res.ok) {
            let msg = `HTTP ${res.status}`;
            try {
              const errData = await res.json();
              if (errData && errData.error) msg = errData.error;
            } catch { /* 非 JSON */ }
            const err = new Error(msg);
            err.status = res.status;
            throw err;
          }
          await res.json();
          stepDrafts.delete(`${activeWo.id}:${step.step_id}`);
          activeWo = await api(`/api/work-orders/${activeWo.id}`);
          showToast(t("stepSavedToast", { seq: step.seq }));
          activeStepIdx = findNextStepIndex(activeWo.steps || []);
          renderExecView();
        } catch (err) {
          // 網路中斷或伺服器未啟動（TypeError / 502 / 503 / 504）→ 寫入離線 outbox
          if (isServerUnreachableError(err)) {
            await queueOffline();
          } else {
            showToast(t("submitFailed", { msg: err.message }), true);
          }
          submitBtn.disabled = false;
        }
      });
    }
  }

  // 結案按鈕（全部完成後）
  let completeSubmitting = false;
  async function submitComplete(result, noteText) {
    if (completeSubmitting) return;
    const okMsg = result === "passed" ? t("confirmPass") : t("confirmFail");
    const confirmed = await confirmModal({
      title: t("completeSectionTitle"),
      message: okMsg,
      confirmText: result === "passed" ? t("status_passed") : t("status_failed"),
      cancelText: t("cancel"),
      danger: result !== "passed",
    });
    if (!confirmed) return;
    completeSubmitting = true;
    const pBtn = el.querySelector("#wo-pass-btn");
    const fBtn = el.querySelector("#wo-fail-btn");
    if (pBtn) pBtn.disabled = true;
    if (fBtn) fBtn.disabled = true;
    try {
      activeWo = await api(`/api/work-orders/${activeWo.id}/complete`, {
        method: "POST",
        body: { result, note: noteText || null },
      });
      clearDraftsForWo(activeWo.id);
      showToast(t("orderCompletedToast"));
      mode = "detail";
      renderDetailView();
    } catch (err) {
      showToast(t("submitFailed", { msg: err.message }), true);
      if (pBtn) pBtn.disabled = false;
      if (fBtn) fBtn.disabled = false;
    } finally {
      completeSubmitting = false;
    }
  }

  const passBtn = el.querySelector("#wo-pass-btn");
  const failBtn = el.querySelector("#wo-fail-btn");
  if (passBtn) {
    passBtn.addEventListener("click", () => {
      const note = (el.querySelector("#wo-complete-note")?.value || "").trim();
      submitComplete("passed", note);
    });
  }
  if (failBtn) {
    failBtn.addEventListener("click", () => {
      const note = (el.querySelector("#wo-complete-note")?.value || "").trim();
      submitComplete("failed", note);
    });
  }

  const earlyToggle = el.querySelector("#early-fail-toggle");
  if (earlyToggle) {
    earlyToggle.addEventListener("click", () => {
      showEarlyFail = !showEarlyFail;
      renderExecView();
    });
  }
  const earlyFailBtn = el.querySelector("#wo-early-fail-btn");
  if (earlyFailBtn) {
    earlyFailBtn.addEventListener("click", () => {
      const note = (el.querySelector("#wo-early-fail-note")?.value || "").trim();
      submitComplete("failed", note);
    });
  }
}

/* ==================== 3. 工單詳情（唯讀 + CSV 下載） ==================== */

function renderDetailView() {
  const el = viewEl();
  if (!el || !activeWo) return;

  const sopTitle = pickLang(activeWo, "sop_title");
  const statusLabel = t(`status_${activeWo.status}`);
  const canContinue =
    activeWo.status === "in_progress" &&
    state.me &&
    (state.me.role === "admin" || state.me.id === activeWo.operator_id);

  const stepsHtml = (activeWo.steps || [])
    .map((st) => {
      const title = pickLang(st, "title");
      const cvMap = new Map((st.check_values || []).map((cv) => [cv.check_item_id, cv]));

      const rowsHtml = (st.check_items || [])
        .map((ci) => {
          const cv = cvMap.get(ci.id);
          const label = pickLang(ci, "label");
          let valDisp = "—";
          if (cv) {
            if (ci.type === "bool") {
              valDisp = cv.value_text === "1" ? "OK" : cv.value_text === "0" ? "NG" : cv.value_text || "—";
            } else if (ci.type === "number") {
              valDisp = cv.value_text != null ? `${cv.value_text}${ci.unit ? " " + ci.unit : ""}` : "—";
            } else if (ci.type === "photo") {
              valDisp = cv.photo_name || cv.value_text || "—";
            } else {
              valDisp = cv.value_text || "—";
            }
          }
          let resHtml = '<span class="muted">—</span>';
          let valClass = "";
          if (cv && cv.passed === 1) {
            resHtml = '<span class="val-ok">OK</span>';
          } else if (cv && cv.passed === 0) {
            resHtml = '<span class="val-ng">NG</span>';
            valClass = "val-ng";
          }
          return `
            <tr>
              <td>${escapeHtml(label)}</td>
              <td class="${valClass}">${escapeHtml(valDisp)}</td>
              <td>${resHtml}</td>
            </tr>`;
        })
        .join("");

      const checkTable = (st.check_items || []).length
        ? `
          <div class="table-wrap">
            <table class="detail-check-table">
              <thead>
                <tr>
                  <th>${escapeHtml(t("checkItemCol"))}</th>
                  <th>${escapeHtml(t("valueCol"))}</th>
                  <th>${escapeHtml(t("resultCol"))}</th>
                </tr>
              </thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>`
        : "";

      const evPhotos = (st.photo_names || [])
        .map(
          (n) =>
            `<img class="step-thumb" src="/media/${escapeHtml(n)}" data-media="${escapeHtml(n)}" alt="">`
        )
        .join("");

      return `
        <div class="detail-step-card">
          <div class="detail-step-head">
            <div class="detail-step-left">
              <span class="step-seq">${st.seq}</span>
              <h4>${escapeHtml(title)}</h4>
            </div>
            <div>
              <span class="${st.status === "checked" ? "badge-ok" : "badge-warn"}">
                ${escapeHtml(st.status === "checked" ? t("checkedStatus") : t("pendingStatus"))}
              </span>
              ${st.checked_at ? `<span class="muted" style="font-size:12px;margin-left:6px">${escapeHtml(fmtDt(st.checked_at))}</span>` : ""}
            </div>
          </div>
          ${checkTable}
          ${evPhotos ? `<div><div class="muted" style="font-size:12px;margin-bottom:4px">${escapeHtml(t("evidencePhotos"))}</div><div class="step-photos">${evPhotos}</div></div>` : ""}
        </div>`;
    })
    .join("");

  el.innerHTML = `
    <div class="detail-head">
      <button type="button" id="detail-back-btn" class="btn-ghost">${escapeHtml(t("backToList"))}</button>
      <div class="detail-head-actions">
        <button type="button" id="detail-ai-btn" class="btn-ai">${icon("bot", 16)}<span>${escapeHtml(t("aiAssistant"))}</span></button>
        <button type="button" id="print-wo-btn" class="btn-ghost">${icon("printer", 16)}<span>${escapeHtml(t("printWorkOrder"))}</span></button>
        ${canContinue ? `<button type="button" id="detail-continue-btn" class="btn-primary">${escapeHtml(t("continueBtn"))}</button>` : ""}
        <a id="download-csv-btn" class="btn-csv" href="/api/work-orders/${activeWo.id}/export.csv" download="workorder_${activeWo.id}.csv">${icon("download", 16)}<span>${escapeHtml(t("downloadCsv"))}</span></a>
      </div>
    </div>

    <div class="detail-summary">
      <div>
        <div class="summary-item-label">${escapeHtml(t("workOrderNo"))}</div>
        <div class="summary-item-val">#${activeWo.id}</div>
      </div>
      <div>
        <div class="summary-item-label">${escapeHtml(t("statusLabel"))}</div>
        <div class="summary-item-val"><span class="wo-badge wo-badge-${escapeHtml(activeWo.status)}">${escapeHtml(statusLabel)}</span></div>
      </div>
      <div>
        <div class="summary-item-label">${escapeHtml(t("unitSerial"))}</div>
        <div class="summary-item-val">${escapeHtml(activeWo.unit_serial || "—")}</div>
      </div>
      <div>
        <div class="summary-item-label">${escapeHtml(t("sopLabel"))}</div>
        <div class="summary-item-val">${escapeHtml(sopTitle)} (v${activeWo.revision})</div>
      </div>
      <div>
        <div class="summary-item-label">${escapeHtml(t("operatorLabel"))}</div>
        <div class="summary-item-val">${escapeHtml(activeWo.operator_name || "—")}</div>
      </div>
      <div>
        <div class="summary-item-label">${escapeHtml(t("startedAtLabel"))}</div>
        <div class="summary-item-val">${escapeHtml(fmtDt(activeWo.started_at))}</div>
      </div>
      <div>
        <div class="summary-item-label">${escapeHtml(t("finishedAtLabel"))}</div>
        <div class="summary-item-val">${escapeHtml(fmtDt(activeWo.finished_at))}</div>
      </div>
      ${activeWo.note ? `
        <div style="grid-column: 1 / -1">
          <div class="summary-item-label">${escapeHtml(t("noteLabel"))}</div>
          <div class="summary-item-val" style="white-space:pre-wrap">${escapeHtml(activeWo.note)}</div>
        </div>` : ""}
    </div>

    <div class="detail-step-list">${stepsHtml}</div>
  `;

  el.querySelector("#detail-back-btn").addEventListener("click", async () => {
    mode = "list";
    activeWo = null;
    await loadListData().catch(() => {});
    renderListView();
  });

  el.querySelector("#detail-ai-btn").addEventListener("click", () => {
    if (!activeWo) return;
    openAiDrawer({
      id: activeWo.sop_id,
      title_zh: activeWo.sop_title_zh,
      title_en: activeWo.sop_title_en,
      machine_model: activeWo.machine_model,
      current_revision: activeWo.revision,
      mode: "execute",
    });
  });

  el.querySelector("#print-wo-btn").addEventListener("click", () => {
    if (!activeWo) return;
    window.open(`/print/workorder/${activeWo.id}`, "_blank");
  });

  const contBtn = el.querySelector("#detail-continue-btn");
  if (contBtn) {
    contBtn.addEventListener("click", () => {
      activeStepIdx = findNextStepIndex(activeWo.steps || []);
      showEarlyFail = false;
      mode = "exec";
      renderExecView();
    });
  }

  el.querySelectorAll("[data-media]").forEach((img) =>
    img.addEventListener("click", () => openLightbox(`/media/${img.dataset.media}`))
  );
}
