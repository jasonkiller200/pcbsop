/** 主程式入口：登入態判斷 + 模式路由（M1/M2 SOP 管理、M3 模式 C 裝配執行、M4 AI/備份/全模式 i18n/PWA）。 */
import { api } from "./api.js";
import { state } from "./state.js";
import { hydrateIcons } from "./icons.js";
import { initPwa } from "./pwa.js";
import { loadSops } from "./ui/sopList.js";
import {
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
import { closeAiDrawer } from "./ui/aiAssistant.js";
import { applyI18nToDom, getLang, initLang, setLang, t } from "./ui/i18n.js";

const loginView = document.getElementById("login-view");
const appView = document.getElementById("app-view");
const loginForm = document.getElementById("login-form");
const loginError = document.getElementById("login-error");
const meDisplay = document.getElementById("me-display");
const logoutBtn = document.getElementById("logout-btn");
const topbarTitle = document.getElementById("topbar-title");
const navSopBtn = document.getElementById("nav-sop-btn");
const navChecklistBtn = document.getElementById("nav-checklist-btn");
const langSwitcher = document.getElementById("lang-switcher");
const checklistView = document.getElementById("checklist-view");
const backupWrap = document.getElementById("backup-wrap");
const backupBtn = document.getElementById("backup-btn");
const backupBtnLabel = document.getElementById("backup-btn-label");
const backupLastTime = document.getElementById("backup-last-time");

let adminWired = false;
let currentMode = "sop"; // 'sop' | 'checklist'
let lastBackupMtime = null;
let backupBusy = false;

function renderBackupStatus() {
  if (!backupLastTime) return;
  if (backupBtnLabel) {
    backupBtnLabel.textContent = backupBusy ? t("backupRunning") : t("backupBtn");
  }
  backupLastTime.textContent = lastBackupMtime
    ? t("backupLastTime", { time: lastBackupMtime })
    : t("backupNone");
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

function syncLangButtons() {
  const lang = getLang();
  langSwitcher.querySelectorAll(".lang-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.lang === lang);
  });
  applyI18nToDom();
  topbarTitle.textContent = currentMode === "checklist" ? t("modeTitle") : t("appTitle");
  renderBackupStatus();
}

langSwitcher.querySelectorAll(".lang-btn").forEach((btn) => {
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
  loginView.classList.remove("hidden");
  appView.classList.add("hidden");
  backupWrap.classList.add("hidden");
  state.me = null;
  lastBackupMtime = null;
  resetChecklistState();
  applyI18nToDom();
}

async function switchToChecklist() {
  closeAiDrawer();
  currentMode = "checklist";
  document.getElementById("role-gate").classList.add("hidden");
  document.getElementById("sop-list-view").classList.add("hidden");
  document.getElementById("sop-detail-view").classList.add("hidden");
  checklistView.classList.remove("hidden");
  backupWrap.classList.add("hidden");
  navSopBtn.classList.remove("active");
  navChecklistBtn.classList.add("active");
  syncLangButtons();
  await enterChecklist();
}

async function switchToSopManager() {
  closeAiDrawer();
  currentMode = "sop";
  checklistView.classList.add("hidden");
  if (state.me && state.me.role === "admin") {
    backupWrap.classList.remove("hidden");
    loadBackupInfo();
  }
  navSopBtn.classList.add("active");
  navChecklistBtn.classList.remove("active");
  syncLangButtons();
  await enterAdminSop();
}

async function showApp(me) {
  loginView.classList.add("hidden");
  appView.classList.remove("hidden");
  meDisplay.textContent = `${me.display_name || me.username}（${me.role}）`;
  state.me = me;

  initLang(me.preferred_lang || "zh", me.id);
  initOutbox();
  setOnOutboxSynced(() => refreshChecklistView());

  if (me.role !== "admin") {
    // operator 登入 → 直接進入模式 C（裝配執行）
    navSopBtn.classList.add("hidden");
    navChecklistBtn.classList.add("hidden");
    backupWrap.classList.add("hidden");
    await switchToChecklist();
    return;
  }

  // admin → 頂欄提供 SOP 管理 + 裝配執行切換入口與備份按鈕
  navSopBtn.classList.remove("hidden");
  navChecklistBtn.classList.remove("hidden");
  await switchToSopManager();
}

async function enterAdminSop() {
  const open = (id) =>
    openSop(id).catch((e) => showToast(t("openSopFailed", { msg: e.message }), true));
  if (!adminWired) {
    adminWired = true;
    setOnReturnToList(() => {
      loadSops(open).catch(() => {});
    });
    wireSopForm(open);
  }
  await loadSops(open).catch((e) => showToast(t("loadSopListFailed", { msg: e.message }), true));
  showList();
}

navSopBtn.addEventListener("click", () => {
  if (state.me && state.me.role === "admin") {
    switchToSopManager();
  }
});

navChecklistBtn.addEventListener("click", () => {
  if (state.me) {
    switchToChecklist();
  }
});

function wireSopForm(open) {
  const form = document.getElementById("new-sop-form");
  document.getElementById("new-sop-btn").addEventListener("click", () =>
    form.classList.toggle("hidden")
  );
  document.getElementById("new-sop-cancel").addEventListener("click", () =>
    form.classList.add("hidden")
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const title = document.getElementById("new-sop-title").value.trim();
    const machine_model = document.getElementById("new-sop-model").value.trim();
    if (!title) return;
    try {
      const created = await api("/api/sops", { method: "POST", body: { title_zh: title, machine_model } });
      form.reset();
      form.classList.add("hidden");
      open(created.id);
    } catch (err) {
      showToast(t("createSopFailed", { msg: err.message }), true);
    }
  });
}

loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  loginError.classList.add("hidden");
  const username = document.getElementById("login-username").value.trim();
  const password = document.getElementById("login-password").value;
  try {
    const me = await api("/api/login", { method: "POST", body: { username, password } });
    loginForm.reset();
    await showApp(me);
  } catch (err) {
    loginError.textContent = err.message || t("loginFailed");
    loginError.classList.remove("hidden");
  }
});

logoutBtn.addEventListener("click", async () => {
  try {
    await api("/api/logout", { method: "POST" });
  } catch { /* 忽略 */ }
  showLogin();
});

// 渲染靜態 HTML SVG 圖示
hydrateIcons();

// 初始化 PWA（SW 註冊、離線狀態 badge、重連自動同步 outbox）
initPwa({
  onReconnect: () => runOutboxSync(),
});

// 開頁時恢復登入態（v1 不做離線登入）
api("/api/me")
  .then(showApp)
  .catch(() => showLogin());
