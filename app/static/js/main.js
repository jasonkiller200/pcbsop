/** 主程式入口：登入／自行註冊 + 多角色權限導覽（SOP 管理 / 裝配執行 / 管理員後台）+ 到期唯讀提示 + PWA。 */
import { api } from "./api.js";
import { state } from "./state.js";
import { hydrateIcons, icon } from "./icons.js";
import { clearApiCache, initPwa, probeServerAndSync } from "./pwa.js";
import { initTheme } from "./ui/theme.js";
import { loadSops } from "./ui/sopList.js";
import {
  confirmDiscardIfDirty,
  initOutbox,
  openSop,
  runOutboxSync,
  setOnOutboxSynced,
  setOnReturnToList,
  showList,
  showToast,
} from "./ui/fieldCapture.js";
import {
  enterChecklist,
  refreshChecklistView,
  resetChecklistState,
} from "./ui/checklist.js";
import {
  enterAdminConsole,
  refreshPendingBadgeSilently,
  updatePendingNavBadge,
} from "./ui/adminPanel.js";
import { openAccountModal } from "./ui/accountModal.js";
import { closeAiDrawer } from "./ui/aiAssistant.js";
import { applyI18nToDom, getLang, initLang, setLang, t } from "./ui/i18n.js";

const loginView = document.getElementById("login-view");
const appView = document.getElementById("app-view");
const authTabLogin = document.getElementById("auth-tab-login");
const authTabRegister = document.getElementById("auth-tab-register");
const loginForm = document.getElementById("login-form");
const registerForm = document.getElementById("register-form");
const registerSuccessBox = document.getElementById("register-success-box");
const regBackLoginBtn = document.getElementById("reg-back-login-btn");
const regSubmitBtn = document.getElementById("reg-submit-btn");
const registerError = document.getElementById("register-error");
const forgotPwLink = document.getElementById("forgot-pw-link");
const forgotBox = document.getElementById("forgot-box");
const forgotSendForm = document.getElementById("forgot-send-form");
const forgotResetForm = document.getElementById("forgot-reset-form");
const forgotSendBtn = document.getElementById("forgot-send-btn");
const forgotResetBtn = document.getElementById("forgot-reset-btn");
const forgotResendBtn = document.getElementById("forgot-resend-btn");
const forgotBackLoginBtn = document.getElementById("forgot-back-login-btn");
const forgotSentBanner = document.getElementById("forgot-sent-banner");
const forgotError = document.getElementById("forgot-error");
const accountBtn = document.getElementById("account-btn");
const loginPassword = document.getElementById("login-password");
const loginPwToggle = document.getElementById("login-pw-toggle");
const loginSubmitBtn = document.getElementById("login-submit-btn");
const loginError = document.getElementById("login-error");
const meDisplay = document.getElementById("me-display");
const logoutBtn = document.getElementById("logout-btn");
const topbarTitle = document.getElementById("topbar-title");
const navSopBtn = document.getElementById("nav-sop-btn");
const navChecklistBtn = document.getElementById("nav-checklist-btn");
const navAdminBtn = document.getElementById("nav-admin-btn");
const langSwitcher = document.getElementById("lang-switcher");
const checklistView = document.getElementById("checklist-view");
const adminView = document.getElementById("admin-view");
const licenseBanner = document.getElementById("license-banner");
const licenseBannerText = document.getElementById("license-banner-text");
const backupWrap = document.getElementById("backup-wrap");
const backupBtn = document.getElementById("backup-btn");
const backupBtnLabel = document.getElementById("backup-btn-label");
const backupLastTime = document.getElementById("backup-last-time");

let sopManagerWired = false;
let currentMode = "sop"; // 'sop' | 'checklist' | 'admin'
let lastBackupMtime = null;
let backupBusy = false;

function switchAuthTab(mode) {
  const isLogin = mode === "login";
  const isReg = mode === "register";
  const isForgot = mode === "forgot";
  const authTabsWrap = document.querySelector("#login-view .auth-tabs");
  if (authTabsWrap) authTabsWrap.classList.toggle("hidden", isForgot);

  if (authTabLogin) {
    authTabLogin.classList.toggle("active", isLogin);
    authTabLogin.setAttribute("aria-selected", isLogin ? "true" : "false");
  }
  if (authTabRegister) {
    authTabRegister.classList.toggle("active", isReg);
    authTabRegister.setAttribute("aria-selected", isReg ? "true" : "false");
  }
  loginForm.classList.toggle("hidden", !isLogin);
  if (registerForm) registerForm.classList.toggle("hidden", !isReg);
  if (forgotBox) forgotBox.classList.toggle("hidden", !isForgot);
  if (isForgot && forgotSendForm && forgotResetForm) {
    forgotSendForm.classList.remove("hidden");
    forgotResetForm.classList.add("hidden");
  }
  if (registerSuccessBox) registerSuccessBox.classList.add("hidden");
  loginError.classList.add("hidden");
  if (registerError) registerError.classList.add("hidden");
  if (forgotError) forgotError.classList.add("hidden");
}

if (authTabLogin) authTabLogin.addEventListener("click", () => switchAuthTab("login"));
if (authTabRegister) authTabRegister.addEventListener("click", () => switchAuthTab("register"));
if (regBackLoginBtn) regBackLoginBtn.addEventListener("click", () => switchAuthTab("login"));
if (forgotPwLink) {
  forgotPwLink.addEventListener("click", () => {
    const prefill = document.getElementById("login-username")?.value.trim() || "";
    switchAuthTab("forgot");
    const identEl = document.getElementById("forgot-identifier");
    if (identEl) {
      if (prefill) identEl.value = prefill;
      identEl.focus();
    }
  });
}
if (forgotBackLoginBtn) forgotBackLoginBtn.addEventListener("click", () => switchAuthTab("login"));

function renderBackupStatus() {
  if (!backupLastTime) return;
  if (backupBtnLabel) {
    backupBtnLabel.textContent = backupBusy ? t("backupRunning") : t("backupBtn");
  }
  backupLastTime.textContent = lastBackupMtime
    ? t("backupLastTime", { time: lastBackupMtime })
    : t("backupNone");
}

function renderLicenseBanner() {
  if (!licenseBanner || !licenseBannerText) return;
  if (state.me && state.me.is_expired) {
    licenseBannerText.textContent = t("licenseExpiredBanner", {
      date: state.me.expires_at || "",
    });
    licenseBanner.classList.remove("hidden");
  } else {
    licenseBanner.classList.add("hidden");
  }
  const newSopBtn = document.getElementById("new-sop-btn");
  if (newSopBtn && state.me) {
    newSopBtn.classList.toggle("hidden", Boolean(state.me.is_expired));
  }
}

async function loadBackupInfo() {
  if (!state.me || state.me.role !== "admin") return;
  try {
    const list = await api("/api/backup");
    lastBackupMtime = Array.isArray(list) && list.length > 0
      ? (list[0].mtime || list[0].created_at || null)
      : null;
  } catch {
    // 離線或錯誤時維持現有顯示
  }
  renderBackupStatus();
}

function syncPwToggleUi() {
  if (!loginPwToggle || !loginPassword) return;
  const shown = loginPassword.type === "text";
  const label = t(shown ? "hidePassword" : "showPassword");
  loginPwToggle.setAttribute("aria-pressed", shown ? "true" : "false");
  loginPwToggle.setAttribute("aria-label", label);
  loginPwToggle.title = label;
  loginPwToggle.innerHTML = icon(shown ? "eyeOff" : "eye", 18);
}

if (loginPwToggle && loginPassword) {
  loginPwToggle.addEventListener("click", () => {
    loginPassword.type = loginPassword.type === "password" ? "text" : "password";
    syncPwToggleUi();
  });
}

function syncNavActive() {
  const map = [
    [navSopBtn, currentMode === "sop"],
    [navChecklistBtn, currentMode === "checklist"],
    [navAdminBtn, currentMode === "admin"],
  ];
  for (const [btn, active] of map) {
    if (!btn) continue;
    btn.classList.toggle("active", active);
    if (active) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  }
}

function syncLangButtons() {
  const lang = getLang();
  document.querySelectorAll(".lang-switcher .lang-btn, .login-lang-switcher .lang-btn").forEach((btn) => {
    const active = btn.dataset.lang === lang;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
  applyI18nToDom();
  syncPwToggleUi();
  if (state.me) {
    const roleLabel = t(`role_${state.me.role}`);
    meDisplay.textContent = lang === "en"
      ? `${state.me.display_name || state.me.username} (${roleLabel})`
      : `${state.me.display_name || state.me.username}（${roleLabel}）`;
  }
  topbarTitle.textContent =
    currentMode === "checklist"
      ? t("modeTitle")
      : currentMode === "admin"
        ? t("modeAdminTitle")
        : t("appTitle");
  renderBackupStatus();
  renderLicenseBanner();
}

document.querySelectorAll(".lang-switcher .lang-btn, .login-lang-switcher .lang-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    setLang(btn.dataset.lang);
  });
});
window.addEventListener("langchange", syncLangButtons);

backupBtn.addEventListener("click", async () => {
  if (backupBusy || !state.me || state.me.role !== "admin") return;
  backupBusy = true;
  backupBtn.disabled = true;
  renderBackupStatus();
  try {
    const res = await api("/api/backup", { method: "POST" });
    lastBackupMtime = res.mtime || res.created_at || lastBackupMtime;
    showToast(t("backupSuccessToast", { filename: res.filename || "" }));
  } catch (err) {
    showToast(t("backupFailedToast", { msg: err.message }), true);
  } finally {
    backupBusy = false;
    backupBtn.disabled = false;
    renderBackupStatus();
  }
});

function showLogin() {
  closeAiDrawer();
  if (loginPassword) loginPassword.type = "password";
  switchAuthTab("login");
  loginView.classList.remove("hidden");
  appView.classList.add("hidden");
  backupWrap.classList.add("hidden");
  if (licenseBanner) licenseBanner.classList.add("hidden");
  updatePendingNavBadge(0);
  state.me = null;
  lastBackupMtime = null;
  resetChecklistState();
  applyI18nToDom();
  syncPwToggleUi();
}

async function switchToChecklist() {
  closeAiDrawer();
  currentMode = "checklist";
  document.getElementById("role-gate").classList.add("hidden");
  document.getElementById("sop-list-view").classList.add("hidden");
  document.getElementById("sop-detail-view").classList.add("hidden");
  if (adminView) adminView.classList.add("hidden");
  checklistView.classList.remove("hidden");
  backupWrap.classList.add("hidden");
  syncNavActive();
  syncLangButtons();
  await enterChecklist();
}

async function switchToSopManager() {
  closeAiDrawer();
  currentMode = "sop";
  checklistView.classList.add("hidden");
  if (adminView) adminView.classList.add("hidden");
  if (state.me && state.me.role === "admin") {
    backupWrap.classList.remove("hidden");
    loadBackupInfo();
  } else {
    backupWrap.classList.add("hidden");
  }
  syncNavActive();
  syncLangButtons();
  await enterSopWorkspace();
}

async function switchToAdminConsole() {
  if (!state.me || state.me.role !== "admin") return;
  closeAiDrawer();
  currentMode = "admin";
  checklistView.classList.add("hidden");
  document.getElementById("sop-list-view").classList.add("hidden");
  document.getElementById("sop-detail-view").classList.add("hidden");
  if (adminView) adminView.classList.remove("hidden");
  backupWrap.classList.remove("hidden");
  loadBackupInfo();
  syncNavActive();
  syncLangButtons();
  await enterAdminConsole({
    showToast,
    onOpenSop: async (sopId) => {
      currentMode = "sop";
      if (adminView) adminView.classList.add("hidden");
      syncNavActive();
      syncLangButtons();
      ensureSopWorkspaceWired();
      await openSop(sopId).catch((e) =>
        showToast(t("openSopFailed", { msg: e.message }), true)
      );
    },
  });
}

async function showApp(me) {
  loginView.classList.add("hidden");
  appView.classList.remove("hidden");
  state.me = me;

  initLang(me.preferred_lang || "zh", me.id);
  initOutbox();
  setOnOutboxSynced(() => refreshChecklistView());
  probeServerAndSync();
  renderLicenseBanner();

  if (me.role === "operator") {
    navSopBtn.classList.add("hidden");
    navChecklistBtn.classList.add("hidden");
    if (navAdminBtn) navAdminBtn.classList.add("hidden");
    backupWrap.classList.add("hidden");
    await switchToChecklist();
    return;
  }

  // admin 與 author 皆具備 SOP 管理 + 裝配執行切換；admin 另具後台管理與備份
  navSopBtn.classList.remove("hidden");
  navChecklistBtn.classList.remove("hidden");
  if (navAdminBtn) {
    navAdminBtn.classList.toggle("hidden", me.role !== "admin");
  }
  if (me.role === "admin") {
    refreshPendingBadgeSilently();
  }
  await switchToSopManager();
}

function ensureSopWorkspaceWired() {
  const open = (id, sopSummary = null) =>
    openSop(id, { sopSummary }).catch((e) =>
      showToast(t("openSopFailed", { msg: e.message }), true)
    );
  if (!sopManagerWired) {
    sopManagerWired = true;
    setOnReturnToList(() => {
      loadSops(open).catch(() => {});
    });
    wireSopForm(open);
  }
  return open;
}

async function enterSopWorkspace() {
  const open = ensureSopWorkspaceWired();
  await loadSops(open).catch((e) => showToast(t("loadSopListFailed", { msg: e.message }), true));
  showList();
}

navSopBtn.addEventListener("click", async () => {
  if (state.me && (state.me.role === "admin" || state.me.role === "author")) {
    if (currentMode === "sop") {
      const ok = await confirmDiscardIfDirty();
      if (!ok) return;
    }
    switchToSopManager();
  }
});

navChecklistBtn.addEventListener("click", async () => {
  if (state.me) {
    if (currentMode === "sop") {
      const ok = await confirmDiscardIfDirty();
      if (!ok) return;
    }
    switchToChecklist();
  }
});

if (navAdminBtn) {
  navAdminBtn.addEventListener("click", async () => {
    if (state.me && state.me.role === "admin") {
      if (currentMode === "sop") {
        const ok = await confirmDiscardIfDirty();
        if (!ok) return;
      }
      switchToAdminConsole();
    }
  });
}

function wireSopForm(open) {
  const form = document.getElementById("new-sop-form");
  const newSopBtn = document.getElementById("new-sop-btn");
  const submitBtn = document.getElementById("new-sop-submit");
  const setOpen = (opening) => {
    form.classList.toggle("hidden", !opening);
    if (newSopBtn) newSopBtn.setAttribute("aria-expanded", opening ? "true" : "false");
    if (opening) document.getElementById("new-sop-title")?.focus();
  };
  newSopBtn.addEventListener("click", () => setOpen(form.classList.contains("hidden")));
  document.getElementById("new-sop-cancel").addEventListener("click", () => setOpen(false));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const title = document.getElementById("new-sop-title").value.trim();
    const machine_model = document.getElementById("new-sop-model").value.trim();
    if (!title) return;
    if (submitBtn) submitBtn.disabled = true;
    try {
      const body =
        getLang() === "en"
          ? { title_en: title, machine_model }
          : { title_zh: title, machine_model };
      const created = await api("/api/sops", { method: "POST", body });
      form.reset();
      setOpen(false);
      open(created.id, created);
    } catch (err) {
      showToast(t("createSopFailed", { msg: err.message }), true);
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });
}

loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  loginError.classList.add("hidden");
  const username = document.getElementById("login-username").value.trim();
  const password = loginPassword.value;
  if (loginSubmitBtn) {
    loginSubmitBtn.disabled = true;
    loginSubmitBtn.textContent = t("loginSigningIn");
  }
  try {
    const me = await api("/api/login", { method: "POST", body: { username, password } });
    loginForm.reset();
    loginPassword.type = "password";
    syncPwToggleUi();
    await showApp(me);
  } catch (err) {
    loginError.textContent = err.message || t("loginFailed");
    loginError.classList.remove("hidden");
  } finally {
    if (loginSubmitBtn) {
      loginSubmitBtn.disabled = false;
      loginSubmitBtn.textContent = t("loginBtn");
    }
  }
});

if (registerForm) {
  registerForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (registerError) registerError.classList.add("hidden");
    const username = document.getElementById("reg-username").value.trim();
    const display_name = document.getElementById("reg-display-name").value.trim();
    const email = document.getElementById("reg-email").value.trim();
    const org_name = document.getElementById("reg-org-name").value.trim();
    const contact_info = document.getElementById("reg-contact").value.trim();
    const password = document.getElementById("reg-password").value;

    if (regSubmitBtn) {
      regSubmitBtn.disabled = true;
      regSubmitBtn.textContent = t("regSubmitting");
    }
    try {
      await api("/api/register", {
        method: "POST",
        body: {
          username,
          display_name,
          email,
          org_name,
          contact_info,
          password,
          preferred_lang: getLang(),
        },
      });
      registerForm.reset();
      registerForm.classList.add("hidden");
      if (registerSuccessBox) registerSuccessBox.classList.remove("hidden");
    } catch (err) {
      if (registerError) {
        registerError.textContent = err.message;
        registerError.classList.remove("hidden");
      }
    } finally {
      if (regSubmitBtn) {
        regSubmitBtn.disabled = false;
        regSubmitBtn.textContent = t("regSubmitBtn");
      }
    }
  });
}

// 忘記密碼：第 1 步寄送 6 碼 OTP，第 2 步驗證並設定新密碼
async function sendForgotCode() {
  if (forgotError) forgotError.classList.add("hidden");
  const identifier = document.getElementById("forgot-identifier").value.trim();
  if (!identifier) return;
  if (forgotSendBtn) {
    forgotSendBtn.disabled = true;
    forgotSendBtn.textContent = t("forgotSendingCode");
  }
  if (forgotResendBtn) forgotResendBtn.disabled = true;
  try {
    const res = await api("/api/auth/forgot-password", {
      method: "POST",
      body: { identifier },
    });
    if (forgotSendForm) forgotSendForm.classList.add("hidden");
    if (forgotResetForm) forgotResetForm.classList.remove("hidden");
    if (forgotSentBanner) {
      forgotSentBanner.textContent = res.message || t("forgotCodeSentHint");
    }
    document.getElementById("forgot-code")?.focus();
  } catch (err) {
    if (forgotError) {
      forgotError.textContent = err.message;
      forgotError.classList.remove("hidden");
    }
  } finally {
    if (forgotSendBtn) {
      forgotSendBtn.disabled = false;
      forgotSendBtn.textContent = t("forgotSendCodeBtn");
    }
    if (forgotResendBtn) forgotResendBtn.disabled = false;
  }
}

if (forgotSendForm) {
  forgotSendForm.addEventListener("submit", (e) => {
    e.preventDefault();
    sendForgotCode();
  });
}
if (forgotResendBtn) {
  forgotResendBtn.addEventListener("click", () => sendForgotCode());
}
if (forgotResetForm) {
  forgotResetForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (forgotError) forgotError.classList.add("hidden");
    const identifier = document.getElementById("forgot-identifier").value.trim();
    const code = document.getElementById("forgot-code").value.trim();
    const new_password = document.getElementById("forgot-new-password").value;
    if (forgotResetBtn) {
      forgotResetBtn.disabled = true;
      forgotResetBtn.textContent = t("forgotResetting");
    }
    try {
      await api("/api/auth/reset-password", {
        method: "POST",
        body: { identifier, code, new_password },
      });
      forgotResetForm.reset();
      switchAuthTab("login");
      const loginUserEl = document.getElementById("login-username");
      if (loginUserEl) loginUserEl.value = identifier;
      loginPassword.focus();
      showToast(t("forgotSuccessToast"));
    } catch (err) {
      if (forgotError) {
        forgotError.textContent = err.message;
        forgotError.classList.remove("hidden");
      }
    } finally {
      if (forgotResetBtn) {
        forgotResetBtn.disabled = false;
        forgotResetBtn.textContent = t("forgotResetBtn");
      }
    }
  });
}

if (accountBtn) {
  accountBtn.addEventListener("click", () => {
    openAccountModal({
      showToast,
      onProfileUpdated: (updated) => {
        state.me = updated;
        syncLangButtons();
      },
    });
  });
}

logoutBtn.addEventListener("click", async () => {
  const ok = await confirmDiscardIfDirty();
  if (!ok) return;
  try {
    await api("/api/logout", { method: "POST" });
  } catch { /* 忽略 */ }
  await clearApiCache();
  showLogin();
});

// 渲染靜態 HTML SVG 圖示與深淺主題切換器
hydrateIcons();
initTheme();

// 初始化 PWA（SW 註冊、離線狀態 badge、重連自動同步 outbox）
initPwa({
  onReconnect: () => runOutboxSync(),
});

// 開頁時恢復登入態
api("/api/me")
  .then(showApp)
  .catch(() => showLogin());
