/** 主程式入口：登入態判斷 + 模式路由（M1/M2 SOP 管理、M3 模式 C 裝配執行 + 雙語切換）。 */
import { api } from "./api.js";
import { state } from "./state.js";
import { loadSops } from "./ui/sopList.js";
import {
  initOutbox,
  openSop,
  setOnOutboxSynced,
  setOnReturnToList,
  showList,
} from "./ui/fieldCapture.js";
import {
  enterChecklist,
  refreshChecklistView,
  resetChecklistState,
} from "./ui/checklist.js";
import { getLang, initLang, setLang, t } from "./ui/i18n.js";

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

const DEFAULT_TITLE = "PCB 鑽孔機裝配 SOP 系統";

let adminWired = false;
let currentMode = "sop"; // 'sop' | 'checklist'

function syncLangButtons() {
  const lang = getLang();
  langSwitcher.querySelectorAll(".lang-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.lang === lang);
  });
  if (currentMode === "checklist") {
    topbarTitle.textContent = t("modeTitle");
    logoutBtn.textContent = t("logout");
    navSopBtn.textContent = t("navSop");
    navChecklistBtn.textContent = t("navChecklist");
  } else {
    topbarTitle.textContent = DEFAULT_TITLE;
    logoutBtn.textContent = "登出";
    navSopBtn.textContent = "SOP 管理";
    navChecklistBtn.textContent = "裝配執行";
  }
}

langSwitcher.querySelectorAll(".lang-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    setLang(btn.dataset.lang);
  });
});
window.addEventListener("langchange", syncLangButtons);

function showLogin() {
  loginView.classList.remove("hidden");
  appView.classList.add("hidden");
  state.me = null;
  resetChecklistState();
}

async function switchToChecklist() {
  currentMode = "checklist";
  document.getElementById("role-gate").classList.add("hidden");
  document.getElementById("sop-list-view").classList.add("hidden");
  document.getElementById("sop-detail-view").classList.add("hidden");
  checklistView.classList.remove("hidden");
  langSwitcher.classList.remove("hidden");
  navSopBtn.classList.remove("active");
  navChecklistBtn.classList.add("active");
  syncLangButtons();
  await enterChecklist();
}

async function switchToSopManager() {
  currentMode = "sop";
  checklistView.classList.add("hidden");
  langSwitcher.classList.add("hidden");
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
    await switchToChecklist();
    return;
  }

  // admin → 頂欄提供 SOP 管理 + 裝配執行切換入口
  navSopBtn.classList.remove("hidden");
  navChecklistBtn.classList.remove("hidden");
  await switchToSopManager();
}

async function enterAdminSop() {
  const open = (id) => openSop(id).catch((e) => alert("無法開啟 SOP：" + e.message));
  if (!adminWired) {
    adminWired = true;
    setOnReturnToList(() => {
      loadSops(open).catch(() => {});
    });
    wireSopForm(open);
  }
  await loadSops(open).catch((e) => alert("載入 SOP 清單失敗：" + e.message));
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
      alert("建立失敗：" + err.message);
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
    loginError.textContent = err.message || "登入失敗";
    loginError.classList.remove("hidden");
  }
});

logoutBtn.addEventListener("click", async () => {
  try {
    await api("/api/logout", { method: "POST" });
  } catch { /* 忽略 */ }
  showLogin();
});

// 開頁時恢復登入態
api("/api/me")
  .then(showApp)
  .catch(() => showLogin());
