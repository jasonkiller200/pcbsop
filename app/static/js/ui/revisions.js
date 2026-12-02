/** M2 修訂歷史面板與已發佈版本唯讀檢視。 */
import { api } from "../api.js";
import { escapeHtml } from "./sopList.js";

const TYPE_LABEL = {
  bool: "合格/不合格",
  number: "數值",
  text: "文字",
  photo: "拍照",
};

export function closeRevisionPanel() {
  const panel = document.getElementById("revision-panel");
  if (panel) panel.classList.add("hidden");
}

export async function toggleRevisionPanel(sopId, { onSelectRevision, showToast } = {}) {
  const panel = document.getElementById("revision-panel");
  if (!panel) return;
  if (!panel.classList.contains("hidden")) {
    panel.classList.add("hidden");
    return;
  }
  panel.innerHTML = '<p class="muted" style="font-size:13px">載入修訂歷史中…</p>';
  panel.classList.remove("hidden");
  try {
    const revs = await api(`/api/sops/${sopId}/revisions`);
    if (!revs.length) {
      panel.innerHTML = `
        <div class="revision-panel-head">
          <h3>修訂歷史</h3>
          <button type="button" id="rev-panel-close" class="btn-ghost">關閉</button>
        </div>
        <p class="empty-tip">尚未發佈任何修訂版本。</p>`;
    } else {
      const rows = revs.map((r) => {
        const dt = (r.created_at || "").slice(0, 16).replace("T", " ");
        return `
          <div class="revision-row" data-rev="${r.revision}">
            <span class="revision-tag">v${r.revision}</span>
            <span class="revision-note">${escapeHtml(r.note || "（無修訂說明）")}</span>
            <span class="revision-meta">${escapeHtml(r.created_by_name || "")} ・ ${escapeHtml(dt)}</span>
          </div>`;
      }).join("");
      panel.innerHTML = `
        <div class="revision-panel-head">
          <h3>修訂歷史（點選版本唯讀檢視）</h3>
          <button type="button" id="rev-panel-close" class="btn-ghost">關閉</button>
        </div>
        <div class="revision-list">${rows}</div>`;
    }
    const closeBtn = panel.querySelector("#rev-panel-close");
    if (closeBtn) closeBtn.addEventListener("click", closeRevisionPanel);
    panel.querySelectorAll(".revision-row").forEach((row) =>
      row.addEventListener("click", () => {
        const rev = Number(row.dataset.rev);
        if (onSelectRevision) onSelectRevision(rev);
      })
    );
  } catch (err) {
    panel.classList.add("hidden");
    if (showToast) showToast("載入修訂歷史失敗：" + err.message, true);
  }
}

export function exitRevisionReadonly() {
  const ro = document.getElementById("revision-readonly-view");
  const layout = document.getElementById("editor-layout");
  if (ro) ro.classList.add("hidden");
  if (layout) layout.classList.remove("hidden");
}

export async function openRevisionReadonly(sopId, revision, { onBackToDraft, onOpenLightbox, showToast } = {}) {
  const ro = document.getElementById("revision-readonly-view");
  const layout = document.getElementById("editor-layout");
  if (!ro || !layout) return;

  try {
    const data = await api(`/api/sops/${sopId}/revisions/${revision}`);
    closeRevisionPanel();
    layout.classList.add("hidden");
    ro.classList.remove("hidden");

    const dt = (data.created_at || "").slice(0, 16).replace("T", " ");
    const stepsHtml = (data.steps || []).map((st) => {
      const photos = (st.photo_names || [])
        .map((n) => `<img class="step-thumb" src="/media/${escapeHtml(n)}" data-media="${escapeHtml(n)}" alt="">`)
        .join("");

      const chips = [
        st.tool ? `<span class="ro-chip">🔧 工具：${escapeHtml(st.tool)}</span>` : "",
        st.spec ? `<span class="ro-chip">📏 規格：${escapeHtml(st.spec)}</span>` : "",
        st.duration_min != null ? `<span class="ro-chip">⏱ 預估：${st.duration_min} 分鐘</span>` : "",
      ].filter(Boolean).join("");

      const warningsHtml = (st.warnings_zh || st.warnings_en) ? `
        <div class="ro-bilingual">
          <div class="ro-box ro-warn"><div class="ro-box-label">⚠ 注意事項（中文）</div>${escapeHtml(st.warnings_zh || "—")}</div>
          <div class="ro-box ro-warn"><div class="ro-box-label">⚠ Warnings (EN)</div>${escapeHtml(st.warnings_en || "—")}</div>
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
            <td>${escapeHtml(TYPE_LABEL[ci.type] || ci.type)}</td>
            <td>${escapeHtml(ci.unit || "—")}</td>
            <td>${escapeHtml(range)}</td>
            <td>${ci.required ? "是" : "否"}</td>
          </tr>`;
      }).join("");

      const ciTable = (st.check_items || []).length ? `
        <div class="table-wrap">
          <table class="check-table">
            <thead>
              <tr><th>#</th><th>自檢項目（中文）</th><th>English</th><th>類型</th><th>單位</th><th>容差</th><th>必填</th></tr>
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
            <div class="ro-box"><div class="ro-box-label">說明（中文）</div>${escapeHtml(st.content_zh || "—")}</div>
            <div class="ro-box"><div class="ro-box-label">Instructions (EN)</div>${escapeHtml(st.content_en || "—")}</div>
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
          <div class="revision-banner-title">🔒 唯讀檢視：修訂版本 v${data.revision}</div>
          <div class="revision-banner-sub">${escapeHtml(data.note || "（無修訂說明）")}${dt ? " ・ " + escapeHtml(dt) : ""}</div>
        </div>
        <button type="button" id="back-to-draft-btn" class="btn-primary">← 返回草稿</button>
      </div>
      <div class="ro-step-list">${stepsHtml || '<p class="empty-tip">此修訂版本沒有步驟。</p>'}</div>
    `;

    ro.querySelector("#back-to-draft-btn").addEventListener("click", () => {
      exitRevisionReadonly();
      if (onBackToDraft) onBackToDraft();
    });
    ro.querySelectorAll(".step-thumb").forEach((img) =>
      img.addEventListener("click", () => {
        if (onOpenLightbox) onOpenLightbox(`/media/${img.dataset.media}`);
      })
    );
  } catch (err) {
    if (showToast) showToast("無法載入修訂內容：" + err.message, true);
  }
}
