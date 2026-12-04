/** M4 AI 裝配助手右側抽屜（對接本機 vLLM：/api/ai/sessions）。 */
import { api } from "../api.js";
import { icon } from "../icons.js";
import { escapeHtml } from "./sopList.js";
import { pickLang, t } from "./i18n.js";
import { showToast } from "./fieldCapture.js";

let drawerEl = null;
let currentSopCtx = null; // { id, title_zh, title_en, machine_model }
let currentSessionId = null;
let messages = [];
let loadingHistory = false;
let sending = false;
let wiredLang = false;
let previousFocus = null;

function ensureDrawer() {
  if (drawerEl) return drawerEl;
  drawerEl = document.createElement("div");
  drawerEl.id = "ai-drawer-backdrop";
  drawerEl.className = "ai-drawer-backdrop hidden";
  drawerEl.innerHTML = `
    <aside class="ai-drawer" role="dialog" aria-modal="true" aria-labelledby="ai-drawer-title">
      <div class="ai-drawer-head">
        <div class="ai-drawer-title-wrap">
          <h3 id="ai-drawer-title"></h3>
          <div id="ai-drawer-sop-sub" class="ai-drawer-sop-sub"></div>
        </div>
        <button type="button" id="ai-drawer-close" class="ai-drawer-close" aria-label="Close">${icon("x", 16)}</button>
      </div>
      <div id="ai-chat-body" class="ai-chat-body"></div>
      <form id="ai-input-form" class="ai-input-bar">
        <textarea id="ai-input-box" class="ai-input-box" rows="2"></textarea>
        <button type="submit" id="ai-send-btn" class="ai-send-btn"></button>
      </form>
    </aside>
  `;
  document.body.appendChild(drawerEl);

  drawerEl.addEventListener("click", (e) => {
    if (e.target === drawerEl) closeAiDrawer();
  });
  drawerEl.querySelector("#ai-drawer-close").addEventListener("click", closeAiDrawer);
  document.addEventListener("keydown", (e) => {
    if (!drawerEl || drawerEl.classList.contains("hidden")) return;
    if (e.key === "Escape") {
      e.preventDefault();
      closeAiDrawer();
      return;
    }
    if (e.key === "Tab") {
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

function renderDrawerChrome() {
  if (!drawerEl) return;
  drawerEl.querySelector("#ai-drawer-title").innerHTML = `${icon("bot", 18)}<span>${escapeHtml(t("aiAssistant"))}</span>`;
  const closeBtn = drawerEl.querySelector("#ai-drawer-close");
  closeBtn.title = t("aiClose");
  closeBtn.setAttribute("aria-label", t("aiClose"));
  const subEl = drawerEl.querySelector("#ai-drawer-sop-sub");
  if (currentSopCtx) {
    const title = pickLang(currentSopCtx, "title");
    const model = currentSopCtx.machine_model ? ` (${currentSopCtx.machine_model})` : "";
    subEl.textContent = `${title}${model}`;
  } else {
    subEl.textContent = "";
  }
  const inputBox = drawerEl.querySelector("#ai-input-box");
  inputBox.placeholder = t("aiInputPlaceholder");
  inputBox.setAttribute("aria-label", t("aiInputLabel"));
  const sendBtn = drawerEl.querySelector("#ai-send-btn");
  sendBtn.textContent = sending ? t("aiThinking") : t("aiSend");
  sendBtn.disabled = sending || loadingHistory || !currentSessionId;
  inputBox.disabled = sending || loadingHistory || !currentSessionId;
}

function renderMessages() {
  if (!drawerEl) return;
  const body = drawerEl.querySelector("#ai-chat-body");
  if (loadingHistory) {
    body.innerHTML = `<div class="ai-empty-tip">${escapeHtml(t("aiLoadingHistory"))}</div>`;
    return;
  }
  const parts = [];
  if (!messages.length) {
    parts.push(`<div class="ai-empty-tip">${escapeHtml(t("aiEmptyTip"))}</div>`);
  } else {
    for (const m of messages) {
      const roleCls = m.role === "user" ? "user" : "assistant";
      parts.push(`
        <div class="ai-msg-row ${roleCls}">
          <div class="ai-msg-bubble">${escapeHtml(m.content || "")}</div>
        </div>`);
    }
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
  body.scrollTop = body.scrollHeight;
}

async function handleSend() {
  if (sending || loadingHistory || !currentSessionId || !drawerEl) return;
  if (!navigator.onLine) {
    showToast(t("aiOfflineTip"), true);
    return;
  }
  const inputBox = drawerEl.querySelector("#ai-input-box");
  const text = inputBox.value.trim();
  if (!text) return;

  inputBox.value = "";
  const optimistic = { role: "user", content: text };
  messages.push(optimistic);
  sending = true;
  renderDrawerChrome();
  renderMessages();

  try {
    const reply = await api(`/api/ai/sessions/${currentSessionId}/messages`, {
      method: "POST",
      body: { content: text },
    });
    messages.push({ role: reply.role || "assistant", content: reply.content || "" });
  } catch (err) {
    // 失敗時後端不存訊息，撤回前端暫顯示的 user 氣泡並恢復輸入框方便重試
    const idx = messages.indexOf(optimistic);
    if (idx >= 0) messages.splice(idx, 1);
    inputBox.value = text;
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
  };
  currentSessionId = null;
  messages = [];
  loadingHistory = true;
  sending = false;

  el.classList.remove("hidden");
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
  if (previousFocus && document.contains(previousFocus)) {
    previousFocus.focus();
  }
  previousFocus = null;
}
