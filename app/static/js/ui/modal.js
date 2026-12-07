/**
 * 輕量應用內 Modal（取代原生 window.confirm / window.prompt）：
 * - role="dialog" + aria-modal="true" + aria-labelledby / aria-describedby
 * - Esc 關閉、背景點擊取消、Tab 焦點限制於彈窗內、關閉後還原原本焦點
 */
import { escapeHtml } from "./sopList.js";

function getFocusable(root) {
  return Array.from(
    root.querySelectorAll(
      'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  ).filter((el) => !el.classList.contains("hidden"));
}

function openDialog({ title, message, confirmText, cancelText, danger = false, prompt = null }) {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";

    const inputHtml = prompt
      ? `<input type="text" id="app-modal-input" class="modal-input" value="${escapeHtml(prompt.defaultValue || "")}" placeholder="${escapeHtml(prompt.placeholder || "")}">`
      : "";
    const confirmCls = danger ? "btn-danger" : "btn-cta";

    backdrop.innerHTML = `
      <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="app-modal-title" aria-describedby="app-modal-desc">
        <h3 id="app-modal-title" class="modal-title">${escapeHtml(title || "")}</h3>
        <p id="app-modal-desc" class="modal-desc">${escapeHtml(message || "")}</p>
        ${inputHtml}
        <div class="modal-actions">
          <button type="button" id="app-modal-cancel" class="btn-ghost">${escapeHtml(cancelText || "取消")}</button>
          <button type="button" id="app-modal-confirm" class="${confirmCls}">${escapeHtml(confirmText || "確定")}</button>
        </div>
      </div>
    `;

    document.body.appendChild(backdrop);

    const syncModalViewport = () => {
      const vv = window.visualViewport;
      if (vv) {
        backdrop.style.setProperty("--modal-vvh", `${Math.round(vv.height)}px`);
        backdrop.style.setProperty("--modal-vvt", `${Math.round(vv.offsetTop)}px`);
      }
    };
    syncModalViewport();
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", syncModalViewport);
      window.visualViewport.addEventListener("scroll", syncModalViewport);
    }

    const card = backdrop.querySelector(".modal-card");
    const cancelBtn = backdrop.querySelector("#app-modal-cancel");
    const confirmBtn = backdrop.querySelector("#app-modal-confirm");
    const inputEl = backdrop.querySelector("#app-modal-input");

    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      document.removeEventListener("keydown", onKeyDown, true);
      if (window.visualViewport) {
        window.visualViewport.removeEventListener("resize", syncModalViewport);
        window.visualViewport.removeEventListener("scroll", syncModalViewport);
      }
      backdrop.remove();
      if (prevFocus && typeof prevFocus.focus === "function" && document.contains(prevFocus)) {
        prevFocus.focus();
      }
      resolve(value);
    };

    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        finish(prompt ? null : false);
        return;
      }
      if (e.key === "Enter" && prompt && document.activeElement === inputEl && !e.isComposing) {
        e.preventDefault();
        finish(inputEl.value);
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
      if (e.target === backdrop) finish(prompt ? null : false);
    });
    cancelBtn.addEventListener("click", () => finish(prompt ? null : false));
    confirmBtn.addEventListener("click", () => finish(prompt ? inputEl.value : true));

    if (inputEl) {
      inputEl.focus();
      inputEl.select();
    } else if (danger) {
      cancelBtn.focus();
    } else {
      confirmBtn.focus();
    }
  });
}

export function confirmModal({ title, message, confirmText, cancelText, danger = false }) {
  return openDialog({ title, message, confirmText, cancelText, danger, prompt: null });
}

export function promptModal({ title, message, placeholder = "", defaultValue = "", confirmText, cancelText }) {
  return openDialog({
    title,
    message,
    confirmText,
    cancelText,
    danger: false,
    prompt: { placeholder, defaultValue },
  });
}
