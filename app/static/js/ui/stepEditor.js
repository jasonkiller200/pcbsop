/** M2 步驟編輯器（右側欄：中英雙 tab、工具/規格/時間、照片預覽、單步翻譯、自檢項目表）。 */
import { api } from "../api.js";
import { escapeHtml } from "./sopList.js";

const CHECK_TYPES = [
  { value: "bool", label: "合格/不合格 (bool)" },
  { value: "number", label: "數值 (number)" },
  { value: "text", label: "文字 (text)" },
  { value: "photo", label: "拍照 (photo)" },
];

function buildCheckRowHtml(item = {}) {
  const opts = CHECK_TYPES.map((t) =>
    `<option value="${t.value}"${(item.type || "bool") === t.value ? " selected" : ""}>${t.label}</option>`
  ).join("");
  const reqChecked = item.required === undefined || item.required === null ? true : Boolean(item.required);
  return `
    <tr class="check-item-row">
      <td><input type="text" class="ci-label-zh" value="${escapeHtml(item.label_zh || "")}" placeholder="例：孔徑"></td>
      <td><input type="text" class="ci-label-en" value="${escapeHtml(item.label_en || "")}" placeholder="Hole diameter"></td>
      <td class="col-type"><select class="ci-type">${opts}</select></td>
      <td class="col-unit"><input type="text" class="ci-unit" value="${escapeHtml(item.unit || "")}" placeholder="mm"></td>
      <td class="col-num"><input type="number" step="any" class="ci-min" value="${item.min_value ?? ""}"></td>
      <td class="col-num"><input type="number" step="any" class="ci-max" value="${item.max_value ?? ""}"></td>
      <td class="col-req"><input type="checkbox" class="ci-req"${reqChecked ? " checked" : ""}></td>
      <td class="col-del"><button type="button" class="row-del-btn" title="刪除此項">✕</button></td>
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
    pane.innerHTML = '<div class="editor-empty">請從左側點選步驟開始編輯，或使用左側「新步驟」快速新增。</div>';
    return;
  }

  const translated = Boolean((step.title_en || "").trim());
  const statusBadge = translated
    ? '<span id="ed-trans-badge" class="badge-ok">已翻譯</span>'
    : '<span id="ed-trans-badge" class="badge-warn">未翻譯</span>';

  const photosHtml = (step.photo_names || []).length
    ? (step.photo_names || [])
        .map((n) => `<img class="step-thumb" src="/media/${escapeHtml(n)}" data-media="${escapeHtml(n)}" alt="">`)
        .join("")
    : '<span class="muted" style="font-size:13px">尚無照片</span>';

  const rowsHtml = (step.check_items || []).map((ci) => buildCheckRowHtml(ci)).join("");

  pane.innerHTML = `
    <div class="editor-step-head">
      <h3><span class="step-seq">${step.seq}</span> 步驟編輯</h3>
      <div style="display:flex;align-items:center;gap:8px">
        ${statusBadge}
      </div>
    </div>

    <form id="step-edit-form" class="editor-form">
      <div class="field-group">
        <div class="field-header">
          <span class="field-label">步驟標題</span>
          <div class="lang-tabs" data-group="title">
            <button type="button" class="lang-tab active" data-lang="zh">中文</button>
            <button type="button" class="lang-tab" data-lang="en">English</button>
          </div>
        </div>
        <input id="ed-title-zh" class="editor-input" data-lang-pane="title" data-lang="zh"
               value="${escapeHtml(step.title_zh || "")}" placeholder="中文步驟標題" required>
        <input id="ed-title-en" class="editor-input hidden" data-lang-pane="title" data-lang="en"
               value="${escapeHtml(step.title_en || "")}" placeholder="English step title">
      </div>

      <div class="field-group">
        <div class="field-header">
          <span class="field-label">步驟說明</span>
          <div class="lang-tabs" data-group="content">
            <button type="button" class="lang-tab active" data-lang="zh">中文</button>
            <button type="button" class="lang-tab" data-lang="en">English</button>
          </div>
        </div>
        <textarea id="ed-content-zh" class="editor-textarea" rows="5" data-lang-pane="content" data-lang="zh"
                  placeholder="中文操作說明">${escapeHtml(step.content_zh || "")}</textarea>
        <textarea id="ed-content-en" class="editor-textarea hidden" rows="5" data-lang-pane="content" data-lang="en"
                  placeholder="English instructions">${escapeHtml(step.content_en || "")}</textarea>
      </div>

      <div class="field-group">
        <div class="field-header">
          <span class="field-label">警告 / 注意事項</span>
          <div class="lang-tabs" data-group="warnings">
            <button type="button" class="lang-tab active" data-lang="zh">中文</button>
            <button type="button" class="lang-tab" data-lang="en">English</button>
          </div>
        </div>
        <textarea id="ed-warnings-zh" class="editor-textarea" rows="2" data-lang-pane="warnings" data-lang="zh"
                  placeholder="中文注意事項（選填）">${escapeHtml(step.warnings_zh || "")}</textarea>
        <textarea id="ed-warnings-en" class="editor-textarea hidden" rows="2" data-lang-pane="warnings" data-lang="en"
                  placeholder="English warnings (optional)">${escapeHtml(step.warnings_en || "")}</textarea>
      </div>

      <div class="field-grid-3">
        <div class="field-group">
          <label class="field-label" for="ed-tool">工具</label>
          <input id="ed-tool" class="editor-input" value="${escapeHtml(step.tool || "")}" placeholder="例：M4 內六角扳手 / Torque wrench">
        </div>
        <div class="field-group">
          <label class="field-label" for="ed-spec">尺寸 / 規格</label>
          <input id="ed-spec" class="editor-input" value="${escapeHtml(step.spec || "")}" placeholder="例：扭力 12 N·m / 孔徑 0.8mm">
        </div>
        <div class="field-group">
          <label class="field-label" for="ed-duration">預估時間（分）</label>
          <input id="ed-duration" type="number" min="0" class="editor-input" value="${step.duration_min ?? ""}" placeholder="分鐘">
        </div>
      </div>

      <div class="field-group">
        <span class="field-label">照片</span>
        <div class="step-photos">${photosHtml}</div>
      </div>

      <div class="editor-action-bar">
        <button type="submit" id="ed-save-btn" class="btn-primary">儲存步驟</button>
        <button type="button" id="ed-translate-btn" class="btn-accent-soft hidden">產生英文翻譯？</button>
        <button type="button" id="ed-translate-direct-btn" class="btn-ghost">翻譯此步驟</button>
        <span id="ed-translate-status" class="translate-status-msg"></span>
      </div>
    </form>

    <div class="check-items-section">
      <div class="check-items-head">
        <h4>自檢項目</h4>
        <span class="muted" style="font-size:12px">操作者核對此步驟時需填寫的檢驗項</span>
      </div>
      <div class="table-wrap">
        <table class="check-table">
          <thead>
            <tr>
              <th>項目名稱（中文）</th>
              <th>項目名稱（英文）</th>
              <th class="col-type">類型</th>
              <th class="col-unit">單位</th>
              <th class="col-num">最小值</th>
              <th class="col-num">最大值</th>
              <th class="col-req">必填</th>
              <th class="col-del"></th>
            </tr>
          </thead>
          <tbody id="ci-tbody">${rowsHtml}</tbody>
        </table>
      </div>
      <div class="check-items-foot">
        <button type="button" id="ci-add-btn" class="btn-ghost">＋ 新增項目</button>
        <button type="button" id="ci-save-btn" class="btn-primary">儲存自檢項目</button>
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
      if (showToast) showToast("請輸入中文步驟標題", true);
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
      promptTransBtn.textContent = "產生英文翻譯？";
      transStatus.textContent = "已儲存，可點選「產生英文翻譯？」更新英文欄位";
      transStatus.classList.remove("err");
      if (showToast) showToast("已儲存步驟");
    } catch (err) {
      if (showToast) showToast("儲存失敗：" + err.message, true);
    } finally {
      saveBtn.disabled = false;
    }
  });

  // 單步翻譯
  async function runTranslate() {
    promptTransBtn.disabled = true;
    directTransBtn.disabled = true;
    transStatus.textContent = "翻譯中…";
    transStatus.classList.remove("err");
    try {
      const updated = await api(`/api/steps/${step.id}/translate`, { method: "POST" });
      Object.assign(step, updated);
      if (onStepUpdated) onStepUpdated(updated);
      renderStepEditor(updated, { onStepUpdated, onOpenLightbox, showToast });
      if (showToast) showToast("英文翻譯已更新");
    } catch (err) {
      transBadge.className = "badge-pending";
      transBadge.textContent = "待翻譯";
      transStatus.textContent = `待翻譯（${err.message}），可重試`;
      transStatus.classList.add("err");
      promptTransBtn.classList.remove("hidden");
      promptTransBtn.textContent = "重試翻譯";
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
        if (showToast) showToast(`第 ${i + 1} 列自檢項目的中文名稱不可為空`, true);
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
      if (showToast) showToast(`已儲存 ${step.check_items.length} 項自檢項目`);
    } catch (err) {
      if (showToast) showToast("儲存自檢項目失敗：" + err.message, true);
    } finally {
      ciSaveBtn.disabled = false;
    }
  });
}
