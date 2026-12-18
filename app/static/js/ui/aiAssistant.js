/** M4 AI 裝配與 SOP 編寫助手右側抽屜（對接本機 vLLM：/api/ai/sessions）。 */
import { api } from "../api.js";
import { icon } from "../icons.js";
import { escapeHtml } from "./sopList.js";
import { getLang, pickLang, t } from "./i18n.js";
import { showToast } from "./fieldCapture.js";
import { confirmModal } from "./modal.js";

let drawerEl = null;
let currentSopCtx = null; // { id, title_zh, title_en, machine_model, mode, current_revision, focusStep }
let currentSessionId = null;
let messages = [];
let loadingHistory = false;
let sending = false;
let wiredLang = false;
let previousFocus = null;
let winRect = null;
let mobileExpanded = false;

const WIN_RECT_KEY = "pcbsop_ai_win_rect_v1";
const MOBILE_MQ = "(max-width: 768px)";
const MIN_WIN_W = 320;
const MIN_WIN_H = 360;
const VIEWPORT_PAD = 8;

function isMobileViewport() {
  return window.matchMedia(MOBILE_MQ).matches;
}

function getDefaultWinRect() {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const width = Math.min(440, Math.max(MIN_WIN_W, vw - 32));
  const height = Math.min(680, Math.max(MIN_WIN_H, vh - 96));
  const left = Math.max(VIEWPORT_PAD, vw - width - 20);
  const top = Math.max(16, vh - height - 20);
  return { left, top, width, height };
}

function clampWinRect(rect) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const maxW = Math.max(MIN_WIN_W, vw - VIEWPORT_PAD * 2);
  const maxH = Math.max(MIN_WIN_H, vh - VIEWPORT_PAD * 2);
  const width = Math.round(Math.min(maxW, Math.max(MIN_WIN_W, Number(rect.width) || 440)));
  const height = Math.round(Math.min(maxH, Math.max(MIN_WIN_H, Number(rect.height) || 640)));
  const minLeft = Math.min(VIEWPORT_PAD, vw - 140);
  const maxLeft = Math.max(VIEWPORT_PAD, vw - Math.min(width, 160));
  const left = Math.round(Math.min(maxLeft, Math.max(minLeft, Number(rect.left) || VIEWPORT_PAD)));
  const maxTop = Math.max(VIEWPORT_PAD, vh - 56);
  const top = Math.round(Math.min(maxTop, Math.max(VIEWPORT_PAD, Number(rect.top) || VIEWPORT_PAD)));
  return { left, top, width, height };
}

function loadSavedWinRect() {
  try {
    const raw = localStorage.getItem(WIN_RECT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && Number.isFinite(parsed.width) && Number.isFinite(parsed.height)) {
      return clampWinRect(parsed);
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function saveWinRect(rect) {
  try {
    localStorage.setItem(WIN_RECT_KEY, JSON.stringify(rect));
  } catch {
    // ignore storage errors
  }
}

function applyWindowLayout() {
  if (!drawerEl) return;
  const panel = drawerEl.querySelector(".ai-drawer");
  if (!panel) return;
  if (isMobileViewport()) {
    panel.style.left = "";
    panel.style.top = "";
    panel.style.width = "";
    panel.style.height = "";
    panel.classList.toggle("is-expanded", mobileExpanded);
    syncMobileVisualViewport();
    return;
  }
  panel.classList.remove("is-expanded");
  panel.style.transform = "";
  drawerEl.style.removeProperty("--ai-vvh");
  drawerEl.style.removeProperty("--ai-vvt");
  if (!winRect) {
    winRect = loadSavedWinRect() || getDefaultWinRect();
  } else {
    winRect = clampWinRect(winRect);
  }
  panel.style.left = `${winRect.left}px`;
  panel.style.top = `${winRect.top}px`;
  panel.style.width = `${winRect.width}px`;
  panel.style.height = `${winRect.height}px`;
}

function resetDesktopWindow() {
  if (isMobileViewport()) return;
  try {
    localStorage.removeItem(WIN_RECT_KEY);
  } catch {
    // ignore
  }
  winRect = getDefaultWinRect();
  applyWindowLayout();
}

function syncMobileVisualViewport() {
  if (!drawerEl || drawerEl.classList.contains("hidden") || !isMobileViewport()) return;
  const vv = window.visualViewport;
  if (vv) {
    drawerEl.style.setProperty("--ai-vvh", `${Math.round(vv.height)}px`);
    drawerEl.style.setProperty("--ai-vvt", `${Math.round(vv.offsetTop)}px`);
  } else {
    drawerEl.style.removeProperty("--ai-vvh");
    drawerEl.style.removeProperty("--ai-vvt");
  }
}

/** 安全輕量 Markdown 渲染（先完整 escapeHtml 防 XSS，再轉換粗體、程式碼、標題、條列與簡易表格）。 */
function renderInlineMd(escapedLine) {
  return escapedLine
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
}

function stripThinking(rawText) {
  let s = String(rawText || "");
  s = s.replace(/<(?:think|thought)>[\s\S]*?<\/(?:think|thought)>/gi, "");
  const parts = s.split(/<\/(?:think|thought)>/i);
  if (parts.length > 1) s = parts[parts.length - 1];
  return s.trim();
}

function renderMarkdownSafe(rawText) {
  const escaped = escapeHtml(stripThinking(rawText));
  const lines = escaped.split(/\r?\n/);
  const out = [];
  let inCode = false;
  let codeLines = [];
  let inUl = false;
  let inOl = false;
  let tableRows = [];

  const flushLists = () => {
    if (inUl) { out.push("</ul>"); inUl = false; }
    if (inOl) { out.push("</ol>"); inOl = false; }
  };

  const flushTable = () => {
    if (!tableRows.length) return;
    const rows = tableRows;
    tableRows = [];
    const parseCells = (ln) =>
      ln
        .trim()
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((c) => c.trim());
    const isSep = (ln) => /^\|?[\s:-]+\|[\s|:-]*$/.test(ln.trim());

    let html = '<div class="ai-md-table-wrap"><table class="ai-md-table">';
    let startIdx = 0;
    if (rows.length >= 2 && isSep(rows[1])) {
      const headers = parseCells(rows[0]);
      html += `<thead><tr>${headers.map((h) => `<th>${renderInlineMd(h)}</th>`).join("")}</tr></thead>`;
      startIdx = 2;
    }
    html += "<tbody>";
    for (let i = startIdx; i < rows.length; i++) {
      if (isSep(rows[i])) continue;
      const cells = parseCells(rows[i]);
      html += `<tr>${cells.map((c) => `<td>${renderInlineMd(c)}</td>`).join("")}</tr>`;
    }
    html += "</tbody></table></div>";
    out.push(html);
  };

  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      flushLists();
      flushTable();
      if (inCode) {
        out.push(`<pre class="ai-md-pre"><code>${codeLines.join("\n")}</code></pre>`);
        codeLines = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }

    if (line.trim().startsWith("|") && line.includes("|")) {
      flushLists();
      tableRows.push(line);
      continue;
    }
    flushTable();

    const trimmed = line.trim();
    if (!trimmed) {
      flushLists();
      out.push('<div class="ai-md-gap"></div>');
      continue;
    }

    const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      flushLists();
      out.push(`<div class="ai-md-heading">${renderInlineMd(hMatch[2])}</div>`);
      continue;
    }

    const ulMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      if (inOl) { out.push("</ol>"); inOl = false; }
      if (!inUl) { out.push('<ul class="ai-md-list">'); inUl = true; }
      out.push(`<li>${renderInlineMd(ulMatch[1])}</li>`);
      continue;
    }

    const olMatch = trimmed.match(/^\d+[.)]\s+(.+)$/);
    if (olMatch) {
      if (inUl) { out.push("</ul>"); inUl = false; }
      if (!inOl) { out.push('<ol class="ai-md-list">'); inOl = true; }
      out.push(`<li>${renderInlineMd(olMatch[1])}</li>`);
      continue;
    }

    flushLists();
    out.push(`<p class="ai-md-p">${renderInlineMd(line)}</p>`);
  }

  if (inCode) {
    out.push(`<pre class="ai-md-pre"><code>${codeLines.join("\n")}</code></pre>`);
  }
  flushLists();
  flushTable();
  return out.join("");
}

function getQuickChips() {
  return [
    { key: "audit", label: t("aiChipAuditLabel"), prompt: t("aiChipAuditPrompt") },
    { key: "check", label: t("aiChipCheckLabel"), prompt: t("aiChipCheckPrompt") },
    { key: "safety", label: t("aiChipSafetyLabel"), prompt: t("aiChipSafetyPrompt") },
    { key: "logic", label: t("aiChipLogicLabel"), prompt: t("aiChipLogicPrompt") },
  ];
}

function ensureDrawer() {
  if (drawerEl) return drawerEl;
  drawerEl = document.createElement("div");
  drawerEl.id = "ai-drawer-backdrop";
  drawerEl.className = "ai-drawer-backdrop hidden";
  drawerEl.innerHTML = `
    <aside class="ai-drawer" role="dialog" aria-labelledby="ai-drawer-title">
      <div class="ai-sheet-handle-bar" id="ai-sheet-handle" role="button" tabindex="0" aria-label="Toggle size">
        <span class="ai-sheet-pill"></span>
      </div>
      <div class="ai-drawer-head" id="ai-drawer-head">
        <div class="ai-drawer-title-wrap">
          <div class="ai-drawer-title-row">
            <span class="ai-drag-grip" aria-hidden="true">${icon("grip", 14)}</span>
            <h3 id="ai-drawer-title"></h3>
          </div>
          <div id="ai-drawer-sop-sub" class="ai-drawer-sop-sub"></div>
          <div id="ai-drawer-ctx-bar" class="ai-drawer-ctx-bar"></div>
        </div>
        <div class="ai-drawer-head-actions">
          <button type="button" id="ai-drawer-reset" class="ai-drawer-icon-btn ai-desktop-only" aria-label="Reset">${icon("rotateCcw", 14)}</button>
          <button type="button" id="ai-drawer-clear" class="ai-drawer-icon-btn" aria-label="Clear">${icon("trash", 15)}</button>
          <button type="button" id="ai-drawer-close" class="ai-drawer-close" aria-label="Close">${icon("x", 16)}</button>
        </div>
      </div>
      <div id="ai-chat-body" class="ai-chat-body" role="log" aria-live="polite"></div>
      <div id="ai-quick-chips" class="ai-quick-chips hidden"></div>
      <form id="ai-input-form" class="ai-input-bar">
        <textarea id="ai-input-box" class="ai-input-box" rows="2"></textarea>
        <button type="submit" id="ai-send-btn" class="ai-send-btn"></button>
      </form>
      <div class="ai-resize-handle ai-resize-n" data-resize="n"></div>
      <div class="ai-resize-handle ai-resize-s" data-resize="s"></div>
      <div class="ai-resize-handle ai-resize-e" data-resize="e"></div>
      <div class="ai-resize-handle ai-resize-w" data-resize="w"></div>
      <div class="ai-resize-handle ai-resize-ne" data-resize="ne"></div>
      <div class="ai-resize-handle ai-resize-nw" data-resize="nw"></div>
      <div class="ai-resize-handle ai-resize-se" data-resize="se"></div>
      <div class="ai-resize-handle ai-resize-sw" data-resize="sw"></div>
    </aside>
  `;
  document.body.appendChild(drawerEl);

  drawerEl.addEventListener("click", (e) => {
    if (e.target === drawerEl && isMobileViewport()) closeAiDrawer();
  });
  drawerEl.querySelector("#ai-drawer-close").addEventListener("click", closeAiDrawer);
  drawerEl.querySelector("#ai-drawer-clear").addEventListener("click", handleClearChat);
  drawerEl.querySelector("#ai-drawer-reset").addEventListener("click", resetDesktopWindow);

  wireDesktopDragAndResize(drawerEl);
  wireMobileSheetGestures(drawerEl);

  window.addEventListener("resize", () => {
    if (drawerEl && !drawerEl.classList.contains("hidden")) {
      applyWindowLayout();
    }
  });
  if (window.visualViewport) {
    const onVv = () => {
      if (!drawerEl || drawerEl.classList.contains("hidden") || !isMobileViewport()) return;
      syncMobileVisualViewport();
      const body = drawerEl.querySelector("#ai-chat-body");
      if (body) body.scrollTop = body.scrollHeight;
    };
    window.visualViewport.addEventListener("resize", onVv);
    window.visualViewport.addEventListener("scroll", onVv);
  }

  document.addEventListener("keydown", (e) => {
    if (!drawerEl || drawerEl.classList.contains("hidden")) return;
    if (document.querySelector(".modal-backdrop")) return;
    if (e.key === "Escape") {
      e.preventDefault();
      closeAiDrawer();
      return;
    }
    if (e.key === "Tab" && isMobileViewport()) {
      const focusables = Array.from(
        drawerEl.querySelectorAll('button:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
      ).filter((el) => !el.classList.contains("hidden"));
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  });

  const inputBox = drawerEl.querySelector("#ai-input-box");
  inputBox.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      drawerEl.querySelector("#ai-input-form").requestSubmit();
    }
  });

  drawerEl.querySelector("#ai-input-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    await handleSend();
  });

  if (!wiredLang) {
    wiredLang = true;
    window.addEventListener("langchange", () => {
      if (drawerEl && !drawerEl.classList.contains("hidden")) {
        renderDrawerChrome();
        renderMessages();
      }
    });
  }
  return drawerEl;
}

/** 桌面端拖曳標題列移動視窗，以及 8 方向邊緣／角落縮放。 */
function wireDesktopDragAndResize(rootEl) {
  const panel = rootEl.querySelector(".ai-drawer");
  const head = rootEl.querySelector("#ai-drawer-head");

  head.addEventListener("dblclick", (e) => {
    if (isMobileViewport() || e.target.closest("button, a, input, textarea")) return;
    resetDesktopWindow();
  });

  head.addEventListener("pointerdown", (e) => {
    if (isMobileViewport() || e.button !== 0) return;
    if (e.target.closest("button, a, input, textarea")) return;
    e.preventDefault();
    const rect = panel.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const baseLeft = rect.left;
    const baseTop = rect.top;
    const width = rect.width;
    const height = rect.height;

    panel.classList.add("is-interacting");
    head.setPointerCapture(e.pointerId);

    const onMove = (ev) => {
      const next = clampWinRect({
        left: baseLeft + (ev.clientX - startX),
        top: baseTop + (ev.clientY - startY),
        width,
        height,
      });
      winRect = next;
      panel.style.left = `${next.left}px`;
      panel.style.top = `${next.top}px`;
    };
    const onEnd = () => {
      panel.classList.remove("is-interacting");
      head.removeEventListener("pointermove", onMove);
      head.removeEventListener("pointerup", onEnd);
      head.removeEventListener("pointercancel", onEnd);
      if (winRect) saveWinRect(winRect);
    };
    head.addEventListener("pointermove", onMove);
    head.addEventListener("pointerup", onEnd);
    head.addEventListener("pointercancel", onEnd);
  });

  rootEl.querySelectorAll(".ai-resize-handle").forEach((handle) => {
    handle.addEventListener("pointerdown", (e) => {
      if (isMobileViewport() || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const dir = handle.dataset.resize || "";
      const rect = panel.getBoundingClientRect();
      const startX = e.clientX;
      const startY = e.clientY;
      const startLeft = rect.left;
      const startTop = rect.top;
      const startRight = rect.right;
      const startBottom = rect.bottom;
      const vw = window.innerWidth;
      const vh = window.innerHeight;

      panel.classList.add("is-interacting");
      handle.setPointerCapture(e.pointerId);

      const onMove = (ev) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        let left = startLeft;
        let top = startTop;
        let width = rect.width;
        let height = rect.height;

        if (dir.includes("e")) {
          width = Math.min(vw - startLeft - VIEWPORT_PAD, Math.max(MIN_WIN_W, rect.width + dx));
        }
        if (dir.includes("s")) {
          height = Math.min(vh - startTop - VIEWPORT_PAD, Math.max(MIN_WIN_H, rect.height + dy));
        }
        if (dir.includes("w")) {
          const maxLeft = startRight - MIN_WIN_W;
          left = Math.min(maxLeft, Math.max(VIEWPORT_PAD, startLeft + dx));
          width = startRight - left;
        }
        if (dir.includes("n")) {
          const maxTop = startBottom - MIN_WIN_H;
          top = Math.min(maxTop, Math.max(VIEWPORT_PAD, startTop + dy));
          height = startBottom - top;
        }

        winRect = {
          left: Math.round(left),
          top: Math.round(top),
          width: Math.round(width),
          height: Math.round(height),
        };
        panel.style.left = `${winRect.left}px`;
        panel.style.top = `${winRect.top}px`;
        panel.style.width = `${winRect.width}px`;
        panel.style.height = `${winRect.height}px`;
      };

      const onEnd = () => {
        panel.classList.remove("is-interacting");
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onEnd);
        handle.removeEventListener("pointercancel", onEnd);
        if (winRect) saveWinRect(winRect);
      };

      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onEnd);
      handle.addEventListener("pointercancel", onEnd);
    });
  });
}

/** 手機端底部抽屜手勢：點把手切換全螢幕，下拉關閉、上拉展開。 */
function wireMobileSheetGestures(rootEl) {
  const panel = rootEl.querySelector(".ai-drawer");
  const handleBar = rootEl.querySelector("#ai-sheet-handle");
  const head = rootEl.querySelector("#ai-drawer-head");

  const toggleExpand = () => {
    if (!isMobileViewport()) return;
    mobileExpanded = !mobileExpanded;
    panel.classList.toggle("is-expanded", mobileExpanded);
  };

  handleBar.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      toggleExpand();
    }
  });

  const bindSwipe = (targetEl, allowTapToggle) => {
    targetEl.addEventListener("pointerdown", (e) => {
      if (!isMobileViewport() || e.button !== 0) return;
      if (e.target.closest("button, a, input, textarea")) return;
      const startY = e.clientY;
      const startTime = Date.now();
      let dy = 0;
      let moved = false;

      targetEl.setPointerCapture(e.pointerId);
      panel.classList.add("is-interacting");

      const onMove = (ev) => {
        dy = ev.clientY - startY;
        if (Math.abs(dy) > 6) moved = true;
        if (dy > 0) {
          panel.style.transform = `translateY(${Math.round(dy)}px)`;
        } else {
          panel.style.transform = "";
        }
      };

      const onEnd = () => {
        panel.classList.remove("is-interacting");
        panel.style.transform = "";
        targetEl.removeEventListener("pointermove", onMove);
        targetEl.removeEventListener("pointerup", onEnd);
        targetEl.removeEventListener("pointercancel", onEnd);

        const elapsed = Math.max(1, Date.now() - startTime);
        const velocity = dy / elapsed;
        if (!moved && allowTapToggle) {
          toggleExpand();
        } else if (dy > 100 || (dy > 45 && velocity > 0.5)) {
          closeAiDrawer();
        } else if (dy < -48 && !mobileExpanded) {
          mobileExpanded = true;
          panel.classList.add("is-expanded");
        } else if (dy > 48 && mobileExpanded) {
          mobileExpanded = false;
          panel.classList.remove("is-expanded");
        }
      };

      targetEl.addEventListener("pointermove", onMove);
      targetEl.addEventListener("pointerup", onEnd);
      targetEl.addEventListener("pointercancel", onEnd);
    });
  };

  bindSwipe(handleBar, true);
  bindSwipe(head, false);
}

function renderQuickChips() {
  if (!drawerEl) return;
  const chipsEl = drawerEl.querySelector("#ai-quick-chips");
  if (!chipsEl) return;
  const isEditor = currentSopCtx && currentSopCtx.mode === "editor";
  if (!isEditor) {
    chipsEl.classList.add("hidden");
    chipsEl.innerHTML = "";
    return;
  }
  chipsEl.classList.remove("hidden");
  const disabled = sending || loadingHistory || !currentSessionId;
  chipsEl.innerHTML = getQuickChips()
    .map(
      (c) =>
        `<button type="button" class="ai-quick-chip" data-chip-key="${c.key}" ${disabled ? "disabled" : ""}><span>${escapeHtml(c.label)}</span></button>`
    )
    .join("");
  chipsEl.querySelectorAll(".ai-quick-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      const found = getQuickChips().find((c) => c.key === btn.dataset.chipKey);
      if (found) handleSend(found.prompt);
    });
  });
}

function renderDrawerChrome() {
  if (!drawerEl) return;
  drawerEl.querySelector("#ai-drawer-title").innerHTML = `${icon("bot", 18)}<span>${escapeHtml(t("aiAssistant"))}</span>`;
  const closeBtn = drawerEl.querySelector("#ai-drawer-close");
  closeBtn.title = t("aiClose");
  closeBtn.setAttribute("aria-label", t("aiClose"));

  const resetBtn = drawerEl.querySelector("#ai-drawer-reset");
  if (resetBtn) {
    resetBtn.title = t("aiResetPos");
    resetBtn.setAttribute("aria-label", t("aiResetPos"));
  }
  const headEl = drawerEl.querySelector("#ai-drawer-head");
  if (headEl) {
    headEl.title = isMobileViewport() ? "" : t("aiDragHint");
  }
  const sheetHandle = drawerEl.querySelector("#ai-sheet-handle");
  if (sheetHandle) {
    sheetHandle.title = t("aiExpandSheet");
    sheetHandle.setAttribute("aria-label", t("aiExpandSheet"));
  }

  const clearBtn = drawerEl.querySelector("#ai-drawer-clear");
  if (clearBtn) {
    clearBtn.title = t("aiClearChat");
    clearBtn.setAttribute("aria-label", t("aiClearChat"));
    clearBtn.disabled = sending || loadingHistory || !currentSessionId || messages.length === 0;
  }

  const subEl = drawerEl.querySelector("#ai-drawer-sop-sub");
  const ctxBar = drawerEl.querySelector("#ai-drawer-ctx-bar");
  if (currentSopCtx) {
    const title = pickLang(currentSopCtx, "title");
    const model = currentSopCtx.machine_model ? ` (${currentSopCtx.machine_model})` : "";
    subEl.textContent = `${title}${model}`;

    const pills = [];
    const isEditor = currentSopCtx.mode === "editor";
    const rev = Number(currentSopCtx.current_revision || 0);
    if (isEditor || rev <= 0) {
      pills.push(`<span class="ai-ctx-pill is-draft">${escapeHtml(t("aiRefDraft"))}</span>`);
    } else {
      pills.push(`<span class="ai-ctx-pill">${escapeHtml(t("aiRefPublished", { rev }))}</span>`);
    }
    if (isEditor && currentSopCtx.focusStep && currentSopCtx.focusStep.seq != null) {
      const fTitle = pickLang(currentSopCtx.focusStep, "title");
      const label = fTitle
        ? `${t("aiFocusStep", { seq: currentSopCtx.focusStep.seq })} · ${fTitle}`
        : t("aiFocusStep", { seq: currentSopCtx.focusStep.seq });
      pills.push(`<span class="ai-ctx-pill is-focus" title="${escapeHtml(label)}">${escapeHtml(label)}</span>`);
    }
    if (ctxBar) ctxBar.innerHTML = pills.join("");
  } else {
    subEl.textContent = "";
    if (ctxBar) ctxBar.innerHTML = "";
  }

  const inputBox = drawerEl.querySelector("#ai-input-box");
  inputBox.placeholder = t("aiInputPlaceholder");
  inputBox.setAttribute("aria-label", t("aiInputLabel"));
  const sendBtn = drawerEl.querySelector("#ai-send-btn");
  sendBtn.textContent = sending ? t("aiThinking") : t("aiSend");
  sendBtn.disabled = sending || loadingHistory || !currentSessionId;
  inputBox.disabled = sending || loadingHistory || !currentSessionId;
  renderQuickChips();
}

function renderMessages() {
  if (!drawerEl) return;
  const body = drawerEl.querySelector("#ai-chat-body");
  if (loadingHistory) {
    body.innerHTML = `<div class="ai-empty-tip">${escapeHtml(t("aiLoadingHistory"))}</div>`;
    return;
  }
  const parts = [];
  const isEditor = currentSopCtx && currentSopCtx.mode === "editor";
  if (!messages.length) {
    parts.push(`<div class="ai-empty-tip">${escapeHtml(t(isEditor ? "aiEditorEmptyTip" : "aiEmptyTip"))}</div>`);
  } else {
    messages.forEach((m, idx) => {
      const roleCls = m.role === "user" ? "user" : "assistant";
      if (roleCls === "assistant") {
        parts.push(`
          <div class="ai-msg-row assistant">
            <div class="ai-msg-bubble ai-md">${renderMarkdownSafe(m.content || "")}</div>
            <div class="ai-msg-tools">
              <button type="button" class="ai-copy-btn" data-msg-idx="${idx}">${icon("copy", 12)}<span>${escapeHtml(t("aiCopyBtn"))}</span></button>
            </div>
          </div>`);
      } else {
        parts.push(`
          <div class="ai-msg-row user">
            <div class="ai-msg-bubble">${escapeHtml(m.content || "")}</div>
          </div>`);
      }
    });
  }
  if (sending) {
    parts.push(`
      <div class="ai-thinking">
        <span class="ai-dot"></span>
        <span class="ai-dot"></span>
        <span class="ai-dot"></span>
        <span>${escapeHtml(t("aiThinking"))}</span>
      </div>`);
  }
  body.innerHTML = parts.join("");
  body.querySelectorAll(".ai-copy-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const msg = messages[Number(btn.dataset.msgIdx)];
      if (!msg || !msg.content) return;
      try {
        await navigator.clipboard.writeText(msg.content);
        showToast(t("aiCopiedToast"));
      } catch {
        const ta = document.createElement("textarea");
        ta.value = msg.content;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
        showToast(t("aiCopiedToast"));
      }
    });
  });
  body.scrollTop = body.scrollHeight;
}

async function handleClearChat() {
  if (sending || loadingHistory || !currentSessionId || !messages.length) return;
  const ok = await confirmModal({
    title: t("aiClearConfirmTitle"),
    message: t("aiClearConfirmMsg"),
    confirmText: t("aiClearChat"),
    cancelText: t("cancel"),
    danger: true,
  });
  if (!ok) return;
  try {
    await api(`/api/ai/sessions/${currentSessionId}/messages`, { method: "DELETE" });
    messages = [];
    renderDrawerChrome();
    renderMessages();
    showToast(t("aiClearDoneToast"));
  } catch (err) {
    showToast(t("aiSendFailed", { msg: err.message }), true);
  }
}

async function handleSend(overrideText = null) {
  if (sending || loadingHistory || !currentSessionId || !drawerEl) return;
  if (!navigator.onLine) {
    showToast(t("aiOfflineTip"), true);
    return;
  }
  const inputBox = drawerEl.querySelector("#ai-input-box");
  const text = (overrideText !== null ? String(overrideText) : inputBox.value).trim();
  if (!text) return;

  if (overrideText === null) inputBox.value = "";
  const optimistic = { role: "user", content: text };
  messages.push(optimistic);
  sending = true;
  renderDrawerChrome();
  renderMessages();

  try {
    const reply = await api(`/api/ai/sessions/${currentSessionId}/messages`, {
      method: "POST",
      body: {
        content: text,
        lang: getLang(),
        mode: currentSopCtx?.mode || "execute",
        step_id: currentSopCtx?.focusStep?.id ?? null,
      },
    });
    messages.push({ role: reply.role || "assistant", content: reply.content || "" });
  } catch (err) {
    const idx = messages.indexOf(optimistic);
    if (idx >= 0) messages.splice(idx, 1);
    if (overrideText === null) inputBox.value = text;
    showToast(t("aiSendFailed", { msg: err.message }), true);
  } finally {
    sending = false;
    renderDrawerChrome();
    renderMessages();
    inputBox.focus();
  }
}

export async function openAiDrawer(sopCtx) {
  if (!sopCtx || !sopCtx.id) return;
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const el = ensureDrawer();
  currentSopCtx = {
    id: sopCtx.id,
    title_zh: sopCtx.title_zh || "",
    title_en: sopCtx.title_en || "",
    machine_model: sopCtx.machine_model || "",
    mode: sopCtx.mode === "editor" ? "editor" : "execute",
    current_revision: sopCtx.current_revision ?? 0,
    focusStep: sopCtx.focusStep || null,
  };
  currentSessionId = null;
  messages = [];
  loadingHistory = true;
  sending = false;

  el.classList.remove("hidden");
  applyWindowLayout();
  renderDrawerChrome();
  renderMessages();

  try {
    const sess = await api("/api/ai/sessions", {
      method: "POST",
      body: { sop_id: currentSopCtx.id },
    });
    currentSessionId = sess.id;
    const hist = await api(`/api/ai/sessions/${currentSessionId}/messages`);
    messages = Array.isArray(hist) ? hist : [];
  } catch (err) {
    showToast(t("aiLoadFailed", { msg: err.message }), true);
  } finally {
    loadingHistory = false;
    renderDrawerChrome();
    renderMessages();
    const box = el.querySelector("#ai-input-box");
    if (box && !box.disabled) box.focus();
  }
}

export function closeAiDrawer() {
  if (!drawerEl || drawerEl.classList.contains("hidden")) return;
  drawerEl.classList.add("hidden");
  mobileExpanded = false;
  const panel = drawerEl.querySelector(".ai-drawer");
  if (panel) {
    panel.classList.remove("is-expanded", "is-interacting");
    panel.style.transform = "";
  }
  drawerEl.style.removeProperty("--ai-vvh");
  drawerEl.style.removeProperty("--ai-vvt");
  if (previousFocus && document.contains(previousFocus)) {
    previousFocus.focus();
  }
  previousFocus = null;
}
