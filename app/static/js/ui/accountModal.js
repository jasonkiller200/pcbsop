/**
 * 個人帳號與安全認證彈窗（所有已登入角色皆可使用）：
 * 1. 綁定／更換個人認證 Email（發送 6 位數驗證碼並即時驗證綁定）
 * 2. 變更登入密碼（支援「輸入原密碼變更」或「寄送 Email 6 碼驗證碼變更」雙模式）
 */
import { api } from "../api.js";
import { icon } from "../icons.js";
import { state } from "../state.js";
import { escapeHtml } from "./sopList.js";
import { t } from "./i18n.js";

function getFocusable(root) {
  return Array.from(
    root.querySelectorAll(
      'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  ).filter((el) => !el.classList.contains("hidden"));
}

export function openAccountModal({ showToast, onProfileUpdated } = {}) {
  if (!state.me) return;

  const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";

  let pwMode = "current"; // 'current' | 'otp'
  const me = state.me;

  backdrop.innerHTML = `
    <div class="modal-card modal-wide" role="dialog" aria-modal="true">
      <div class="modal-head-row">
        <h3 class="modal-title">${icon("user", 18)} <span>${escapeHtml(t("accountModalTitle"))}</span></h3>
        <button type="button" id="acc-modal-x" class="btn-ghost" aria-label="${escapeHtml(t("closeBtnLabel"))}">${icon("x", 18)}</button>
      </div>

      <div class="modal-scroll-body">
        <!-- 區塊 1：個人認證 Email -->
        <div class="account-section-box">
          <div class="account-section-title">
            ${icon("mail", 16)}
            <span>${escapeHtml(t("accEmailSection"))}</span>
            <span id="acc-email-badge" class="status-pill st-active ${me.email && me.email_verified ? "" : "hidden"}">${escapeHtml(t("accEmailVerifiedBadge"))}</span>
          </div>
          <div id="acc-current-email-text" class="muted" style="font-size:13px">
            ${me.email ? escapeHtml(me.email) : escapeHtml(t("accEmailUnbound"))}
          </div>
          <label class="admin-form-full">
            <span>${escapeHtml(t("accEmailInputLabel"))}</span>
            <div class="otp-inline-row">
              <input type="email" id="acc-email-input" value="${escapeHtml(me.email || "")}" placeholder="${escapeHtml(t("regEmailPlaceholder"))}">
              <button type="button" id="acc-send-email-code-btn" class="btn-ghost">${escapeHtml(t("accSendVerifyBtn"))}</button>
            </div>
          </label>
          <div id="acc-email-verify-row" class="otp-inline-row hidden">
            <input type="text" id="acc-email-code-input" inputmode="numeric" maxlength="6" placeholder="${escapeHtml(t("forgotCodePlaceholder"))}">
            <button type="button" id="acc-bind-email-btn" class="btn-primary">${escapeHtml(t("accVerifyBindBtn"))}</button>
          </div>
        </div>

        <!-- 區塊 2：變更登入密碼（雙模式） -->
        <div class="account-section-box" style="margin-bottom:0">
          <div class="account-section-title">
            ${icon("key", 16)}
            <span>${escapeHtml(t("accPwSection"))}</span>
          </div>
          <div class="auth-tabs" style="margin:2px 0 6px">
            <button type="button" id="acc-pw-tab-cur" class="auth-tab-btn active">${escapeHtml(t("accPwModeCurrent"))}</button>
            <button type="button" id="acc-pw-tab-otp" class="auth-tab-btn">${escapeHtml(t("accPwModeOtp"))}</button>
          </div>

          <form id="acc-pw-form" style="display:flex;flex-direction:column;gap:10px">
            <div id="acc-pw-cur-pane">
              <label class="admin-form-full">
                <span>${escapeHtml(t("accCurrentPwLabel"))}</span>
                <input type="password" id="acc-cur-pw" autocomplete="current-password">
              </label>
            </div>

            <div id="acc-pw-otp-pane" class="hidden" style="display:flex;flex-direction:column;gap:8px">
              <div class="otp-inline-row">
                <input type="text" id="acc-pw-otp-code" inputmode="numeric" maxlength="6" placeholder="${escapeHtml(t("forgotCodePlaceholder"))}">
                <button type="button" id="acc-send-pw-otp-btn" class="btn-ghost">${escapeHtml(t("accSendPwOtpBtn"))}</button>
              </div>
            </div>

            <label class="admin-form-full">
              <span>${escapeHtml(t("accNewPwLabel"))}</span>
              <input type="password" id="acc-new-pw" minlength="6" autocomplete="new-password" required>
            </label>

            <div style="display:flex;justify-content:flex-end">
              <button type="submit" id="acc-save-pw-btn" class="btn-cta">${icon("check", 15)}<span>${escapeHtml(t("accUpdatePwBtn"))}</span></button>
            </div>
          </form>
        </div>
      </div>

      <div class="modal-actions">
        <button type="button" id="acc-close-btn" class="btn-ghost">${escapeHtml(t("revisionsClose"))}</button>
      </div>
    </div>
  `;

  document.body.appendChild(backdrop);
  const card = backdrop.querySelector(".modal-card");
  let closed = false;

  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKeyDown, true);
    backdrop.remove();
    if (prevFocus && typeof prevFocus.focus === "function" && document.contains(prevFocus)) {
      prevFocus.focus();
    }
  };

  const onKeyDown = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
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
    if (e.target === backdrop) close();
  });
  card.querySelector("#acc-modal-x").addEventListener("click", close);
  card.querySelector("#acc-close-btn").addEventListener("click", close);

  // 1. 個人信箱發送驗證碼與綁定
  const emailInput = card.querySelector("#acc-email-input");
  const sendEmailCodeBtn = card.querySelector("#acc-send-email-code-btn");
  const emailVerifyRow = card.querySelector("#acc-email-verify-row");
  const emailCodeInput = card.querySelector("#acc-email-code-input");
  const bindEmailBtn = card.querySelector("#acc-bind-email-btn");

  sendEmailCodeBtn.addEventListener("click", async () => {
    const email = emailInput.value.trim();
    if (!email) {
      emailInput.focus();
      return;
    }
    sendEmailCodeBtn.disabled = true;
    try {
      const res = await api("/api/me/email/send-code", {
        method: "POST",
        body: { purpose: "verify_email", email },
      });
      emailVerifyRow.classList.remove("hidden");
      emailCodeInput.focus();
      if (showToast) showToast(res.message || t("forgotSendingCode"));
    } catch (err) {
      if (showToast) showToast(err.message, true);
    } finally {
      sendEmailCodeBtn.disabled = false;
    }
  });

  bindEmailBtn.addEventListener("click", async () => {
    const email = emailInput.value.trim();
    const code = emailCodeInput.value.trim();
    if (!email || !code) return;
    bindEmailBtn.disabled = true;
    try {
      const updated = await api("/api/me/email", {
        method: "PUT",
        body: { email, code },
      });
      state.me = updated;
      card.querySelector("#acc-current-email-text").textContent = updated.email || "";
      card.querySelector("#acc-email-badge").classList.remove("hidden");
      emailVerifyRow.classList.add("hidden");
      emailCodeInput.value = "";
      if (onProfileUpdated) onProfileUpdated(updated);
      if (showToast) showToast(t("accEmailBoundToast"));
    } catch (err) {
      if (showToast) showToast(err.message, true);
    } finally {
      bindEmailBtn.disabled = false;
    }
  });

  // 2. 密碼變更雙模式切換
  const tabCur = card.querySelector("#acc-pw-tab-cur");
  const tabOtp = card.querySelector("#acc-pw-tab-otp");
  const curPane = card.querySelector("#acc-pw-cur-pane");
  const otpPane = card.querySelector("#acc-pw-otp-pane");
  const sendPwOtpBtn = card.querySelector("#acc-send-pw-otp-btn");

  function syncPwMode(nextMode) {
    pwMode = nextMode;
    const isCur = pwMode === "current";
    tabCur.classList.toggle("active", isCur);
    tabOtp.classList.toggle("active", !isCur);
    curPane.classList.toggle("hidden", !isCur);
    otpPane.classList.toggle("hidden", isCur);
  }
  tabCur.addEventListener("click", () => syncPwMode("current"));
  tabOtp.addEventListener("click", () => syncPwMode("otp"));

  sendPwOtpBtn.addEventListener("click", async () => {
    sendPwOtpBtn.disabled = true;
    try {
      const res = await api("/api/me/email/send-code", {
        method: "POST",
        body: { purpose: "reset_password" },
      });
      card.querySelector("#acc-pw-otp-code").focus();
      if (showToast) showToast(res.message);
    } catch (err) {
      if (showToast) showToast(err.message, true);
    } finally {
      sendPwOtpBtn.disabled = false;
    }
  });

  card.querySelector("#acc-pw-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const newPw = card.querySelector("#acc-new-pw").value;
    const savePwBtn = card.querySelector("#acc-save-pw-btn");
    const body = { new: newPw };
    if (pwMode === "otp") {
      body.otp_code = card.querySelector("#acc-pw-otp-code").value.trim();
    } else {
      body.current = card.querySelector("#acc-cur-pw").value;
    }

    savePwBtn.disabled = true;
    try {
      await api("/api/me/password", { method: "PUT", body });
      card.querySelector("#acc-pw-form").reset();
      if (showToast) showToast(t("accPwUpdatedToast"));
      close();
    } catch (err) {
      if (showToast) showToast(err.message, true);
    } finally {
      savePwBtn.disabled = false;
    }
  });
}
