/** 主程式入口：登入態判斷 + 模式路由（M1：SOP 清單 / 現場捕捉）。 */
import { api } from "./api.js";
import { state } from "./state.js";
import { loadSops } from "./ui/sopList.js";
import { openSop, showList, initOutbox, setOnReturnToList } from "./ui/fieldCapture.js";

const loginView = document.getElementById("login-view");
const appView = document.getElementById("app-view");
const loginForm = document.getElementById("login-form");
const loginError = document.getElementById("login-error");
const meDisplay = document.getElementById("me-display");
const logoutBtn = document.getElementById("logout-btn");

function showLogin() {
  loginView.classList.remove("hidden");
  appView.classList.add("hidden");
}

let entered = false;

async function showApp(me) {
  loginView.classList.add("hidden");
  appView.classList.remove("hidden");
  meDisplay.textContent = `${me.display_name || me.username}（${me.role}）`;
  state.me = me;
  if (me.role !== "admin") {
    document.getElementById("role-gate").classList.remove("hidden");
    document.getElementById("sop-list-view").classList.add("hidden");
    document.getElementById("sop-detail-view").classList.add("hidden");
    return;
  }
  document.getElementById("role-gate").classList.add("hidden");
  await enterApp();
}

async function enterApp() {
  if (entered) {
    showList();
    return;
  }
  entered = true;
  const open = (id) => openSop(id).catch((e) => alert("無法開啟 SOP：" + e.message));
  setOnReturnToList(() => {
    loadSops(open).catch(() => {});
  });
  await loadSops(open).catch((e) => alert("載入 SOP 清單失敗：" + e.message));
  initOutbox();
  wireSopForm(open);
  showList();
}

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