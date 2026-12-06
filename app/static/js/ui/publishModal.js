/**
 * Git 風格結構化 Diff 檢視器與發佈對話框（含本機 vLLM AI 自動撰寫修訂說明）。
 */
import { api } from "../api.js";
import { icon } from "../icons.js";
import { state } from "../state.js";
import { escapeHtml } from "./sopList.js";
import { getLang, t } from "./i18n.js";

function getFocusable(root) {
  return Array.from(
    root.querySelectorAll(
      'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  ).filter((el) => !el.classList.contains("hidden"));
}

function mountWideModal(innerHtml, onClose) {
  const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  backdrop.innerHTML = `<div class="modal-card modal-wide" role="dialog" aria-modal="true">${innerHtml}</div>`;
  document.body.appendChild(backdrop);

  const card = backdrop.querySelector(".modal-card");
  let closed = false;

  const close = (result) => {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKeyDown, true);
    backdrop.remove();
    if (prevFocus && typeof prevFocus.focus === "function" && document.contains(prevFocus)) {
      prevFocus.focus();
    }
    if (onClose) onClose(result);
  };

  const onKeyDown = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(null);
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
    if (e.target === backdrop) close(null);
  });

  return { backdrop, card, close };
}

function renderDiffBodyHtml(diff) {
  const sum = diff.summary || { added: 0, modified: 0, deleted: 0, unchanged: 0 };
  const pillsHtml = `
    <div class="diff-summary-bar">
      <span class="diff-pill added">${escapeHtml(t("diffAdded", { count: sum.added }))}</span>
      <span class="diff-pill modified">${escapeHtml(t("diffModified", { count: sum.modified }))}</span>
      <span class="diff-pill deleted">${escapeHtml(t("diffDeleted", { count: sum.deleted }))}</span>
      <span class="diff-pill unchanged">${escapeHtml(t("diffUnchanged", { count: sum.unchanged }))}</span>
    </div>
  `;

  const changedSteps = (diff.steps || []).filter((s) => s.status !== "unchanged");
  if (!changedSteps.length) {
    const baseRev = diff.base?.revision ?? 0;
    return `
      ${pillsHtml}
      <p class="empty-tip">${escapeHtml(t("publishNoChanges", { baseRev }))}</p>
    `;
  }

  const cardsHtml = changedSteps
    .map((st) => {
      const stCls =
        st.status === "added"
          ? "st-added"
          : st.status === "deleted"
            ? "st-deleted"
            : "st-modified";
      const tagText =
        st.status === "added"
          ? t("diffTagAdded")
          : st.status === "deleted"
            ? t("diffTagDeleted")
            : t("diffTagModified");
      const tagPillCls =
        st.status === "added"
          ? "added"
          : st.status === "deleted"
            ? "deleted"
            : "modified";
      const seqLabel = st.target_seq ?? st.base_seq ?? "?";

      const extraBadges = [];
      if (st.reordered && st.base_seq != null && st.target_seq != null) {
        extraBadges.push(
          `<span class="diff-pill unchanged">${escapeHtml(
            t("diffSeqMoved", { from: st.base_seq, to: st.target_seq })
          )}</span>`
        );
      }
      if (st.photo_changed) {
        extraBadges.push(
          `<span class="diff-pill modified">${escapeHtml(
            t("diffPhotoChanged", {
              from: st.photo_count_before ?? 0,
              to: st.photo_count_after ?? 0,
            })
          )}</span>`
        );
      }
      if (st.check_items_changed) {
        extraBadges.push(
          `<span class="diff-pill modified">${escapeHtml(
            t("diffCheckChanged", {
              from: st.check_count_before ?? 0,
              to: st.check_count_after ?? 0,
            })
          )}</span>`
        );
      }

      const fieldsHtml = (st.field_changes || [])
        .map((fc) => {
          const fname = t(`diffField_${fc.field}`);
          return `
            <div class="diff-field-item">
              <div class="diff-field-name">${escapeHtml(fname)}</div>
              ${fc.before ? `<div class="diff-line-before">− ${escapeHtml(fc.before)}</div>` : ""}
              ${fc.after ? `<div class="diff-line-after">＋ ${escapeHtml(fc.after)}</div>` : ""}
            </div>
          `;
        })
        .join("");

      const checkChanges = st.check_item_changes || [];
      const checkChangesHtml = checkChanges.length
        ? `
            <div class="diff-field-item">
              <div class="diff-field-name">${escapeHtml(t("diffField_check_items"))}</div>
              ${checkChanges
                .map((cc) => {
                  const statusTag = t(`diffCheckStatus_${cc.status || "modified"}`);
                  return `
                    ${cc.before ? `<div class="diff-line-before">− [${escapeHtml(statusTag)}] ${escapeHtml(cc.before)}</div>` : ""}
                    ${cc.after ? `<div class="diff-line-after">＋ [${escapeHtml(statusTag)}] ${escapeHtml(cc.after)}</div>` : ""}
                  `;
                })
                .join("")}
            </div>
          `
        : "";

      const allDiffDetailsHtml = fieldsHtml + checkChangesHtml;

      return `
        <div class="diff-step-card ${stCls}">
          <div class="diff-step-head">
            <span class="step-seq">${escapeHtml(String(seqLabel))}</span>
            <span>${escapeHtml(st.title_zh || "")}</span>
            <span class="diff-pill ${tagPillCls}">${escapeHtml(tagText)}</span>
            ${extraBadges.join("")}
          </div>
          ${allDiffDetailsHtml ? `<div class="diff-field-list">${allDiffDetailsHtml}</div>` : ""}
        </div>
      `;
    })
    .join("");

  return `${pillsHtml}<div class="diff-step-list">${cardsHtml}</div>`;
}

/**
 * 開啟「發佈正式版」視窗（自動計算 current_revision → draft 結構化差異 + 支援一鍵 AI 產生修訂說明）。
 * 回傳使用者確認的 note 字串；若取消則回傳 null。
 */
export function openPublishModal(sop, { showToast } = {}) {
  return new Promise((resolve) => {
    const curRev = Number(sop.current_revision || 0);
    const nextRev = curRev + 1;
    const aiAllowed = !state.me || state.me.ai_enabled !== false;

    const headingText =
      curRev > 0
        ? t("publishDiffHeading", { baseRev: curRev })
        : t("publishInitialHeading");

    const aiBtnHtml = aiAllowed
      ? `<button type="button" id="pub-ai-note-btn" class="btn-ai">${icon("sparkles", 14)}<span id="pub-ai-note-label">${escapeHtml(t("aiReleaseNoteBtn"))}</span></button>`
      : `<span class="muted" style="font-size:12px">${escapeHtml(t("aiDisabledHint"))}</span>`;

    const html = `
      <div class="modal-head-row">
        <h3 class="modal-title">${escapeHtml(t("publishModalTitle", { nextRev }))}</h3>
        <button type="button" id="pub-modal-x" class="btn-ghost" aria-label="${escapeHtml(t("closeBtnLabel"))}">${icon("x", 18)}</button>
      </div>
      <div class="modal-scroll-body">
        <div style="font-size:13px;font-weight:700;color:var(--color-muted);margin-bottom:8px">${escapeHtml(headingText)}</div>
        <div id="pub-diff-container">
          <p class="muted" style="font-size:13px">${escapeHtml(t("revisionsLoading"))}</p>
        </div>
        <div class="publish-note-section">
          <div class="publish-note-head">
            <label for="pub-note-input" style="font-size:13.5px;font-weight:700">${escapeHtml(t("publishNoteLabel"))}</label>
            ${aiBtnHtml}
          </div>
          <textarea id="pub-note-input" class="publish-note-textarea" placeholder="${escapeHtml(t("publishNotePlaceholder"))}"></textarea>
        </div>
      </div>
      <div class="modal-actions">
        <button type="button" id="pub-cancel-btn" class="btn-ghost">${escapeHtml(t("cancel"))}</button>
        <button type="button" id="pub-confirm-btn" class="btn-cta">${icon("upload", 15)}<span>${escapeHtml(t("confirmPublishBtn", { nextRev }))}</span></button>
      </div>
    `;

    const { card, close } = mountWideModal(html, resolve);
    const diffContainer = card.querySelector("#pub-diff-container");
    const noteInput = card.querySelector("#pub-note-input");
    const aiBtn = card.querySelector("#pub-ai-note-btn");
    const aiLabel = card.querySelector("#pub-ai-note-label");

    card.querySelector("#pub-modal-x").addEventListener("click", () => close(null));
    card.querySelector("#pub-cancel-btn").addEventListener("click", () => close(null));
    card.querySelector("#pub-confirm-btn").addEventListener("click", () => {
      close(noteInput.value.trim());
    });

    noteInput.focus();

    // 載入結構化 Diff
    api(`/api/sops/${sop.id}/diff`)
      .then((diff) => {
        diffContainer.innerHTML = renderDiffBodyHtml(diff);
      })
      .catch((err) => {
        diffContainer.innerHTML = `<p class="empty-tip">${escapeHtml(err.message)}</p>`;
      });

    if (aiBtn) {
      aiBtn.addEventListener("click", async () => {
        aiBtn.disabled = true;
        if (aiLabel) aiLabel.textContent = t("aiGeneratingNote");
        try {
          const res = await api(`/api/sops/${sop.id}/ai-release-note`, {
            method: "POST",
            body: { lang: getLang() },
          });
          if (res && res.note) {
            noteInput.value = res.note;
            noteInput.focus();
            if (showToast) showToast(t("aiNoteGeneratedToast"));
          }
          if (res && res.diff) {
            diffContainer.innerHTML = renderDiffBodyHtml(res.diff);
          }
        } catch (err) {
          if (showToast) showToast(err.message, true);
        } finally {
          aiBtn.disabled = false;
          if (aiLabel) aiLabel.textContent = t("aiReleaseNoteBtn");
        }
      });
    }
  });
}

/**
 * 開啟互動式 Git 風格版本差異比對器（可自由切換任意已發佈版號與目前草稿）。
 */
export async function openDiffModal(
  sop,
  { initialBase = null, initialTarget = "draft", showToast } = {}
) {
  let revs = [];
  try {
    revs = (await api(`/api/sops/${sop.id}/revisions`)) || [];
  } catch (err) {
    if (showToast) showToast(err.message, true);
    return;
  }

  const curRev = Number(sop.current_revision || 0);
  const defaultBase = initialBase != null ? String(initialBase) : String(curRev);
  const defaultTarget = String(initialTarget || "draft");

  const buildOptions = (selectedVal, includeZero = false) => {
    const opts = [];
    opts.push(
      `<option value="draft" ${selectedVal === "draft" ? "selected" : ""}>${escapeHtml(
        t("diffDraftOption")
      )}</option>`
    );
    for (const r of revs) {
      const val = String(r.revision);
      const noteShort = r.note ? ` · ${r.note.slice(0, 24)}` : "";
      opts.push(
        `<option value="${val}" ${selectedVal === val ? "selected" : ""}>v${r.revision}${escapeHtml(
          noteShort
        )}</option>`
      );
    }
    if (includeZero) {
      opts.push(
        `<option value="0" ${selectedVal === "0" ? "selected" : ""}>${escapeHtml(
          t("diffInitialEmptyOption")
        )}</option>`
      );
    }
    return opts.join("");
  };

  const html = `
    <div class="modal-head-row">
      <h3 class="modal-title">${icon("gitCompare", 18)} <span>${escapeHtml(t("diffModalTitle"))}</span></h3>
      <button type="button" id="diff-modal-x" class="btn-ghost" aria-label="${escapeHtml(t("closeBtnLabel"))}">${icon("x", 18)}</button>
    </div>
    <div class="diff-selector-bar">
      <label>
        <span>${escapeHtml(t("diffBaseLabel"))}</span>
        <select id="diff-base-select">${buildOptions(defaultBase, true)}</select>
      </label>
      <span>→</span>
      <label>
        <span>${escapeHtml(t("diffTargetLabel"))}</span>
        <select id="diff-target-select">${buildOptions(defaultTarget, false)}</select>
      </label>
    </div>
    <div id="diff-viewer-body" class="modal-scroll-body">
      <p class="muted" style="font-size:13px">${escapeHtml(t("revisionsLoading"))}</p>
    </div>
    <div class="modal-actions">
      <button type="button" id="diff-close-btn" class="btn-primary">${escapeHtml(t("revisionsClose"))}</button>
    </div>
  `;

  const { card, close } = mountWideModal(html);
  const baseSel = card.querySelector("#diff-base-select");
  const targetSel = card.querySelector("#diff-target-select");
  const bodyEl = card.querySelector("#diff-viewer-body");

  card.querySelector("#diff-modal-x").addEventListener("click", () => close());
  card.querySelector("#diff-close-btn").addEventListener("click", () => close());
  card.querySelector("#diff-close-btn").focus();

  async function refreshDiff() {
    bodyEl.innerHTML = `<p class="muted" style="font-size:13px">${escapeHtml(t("revisionsLoading"))}</p>`;
    try {
      const qs = new URLSearchParams({
        base: baseSel.value,
        target: targetSel.value,
      });
      const diff = await api(`/api/sops/${sop.id}/diff?${qs.toString()}`);
      bodyEl.innerHTML = renderDiffBodyHtml(diff);
    } catch (err) {
      bodyEl.innerHTML = `<p class="empty-tip">${escapeHtml(err.message)}</p>`;
    }
  }

  baseSel.addEventListener("change", refreshDiff);
  targetSel.addEventListener("change", refreshDiff);
  refreshDiff();
}
