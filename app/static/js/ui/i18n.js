/** 雙語 i18n（模式 C 裝配執行用：zh / en 切換 + SOP 雙語欄位取用）。 */

export const I18N = {
  zh: {
    modeTitle: "裝配執行",
    navSop: "SOP 管理",
    navChecklist: "裝配執行",
    logout: "登出",
    myWorkOrders: "我的工單",
    allWorkOrders: "工單清單",
    newWorkOrder: "＋ 開工單",
    selectSop: "選擇已發佈 SOP",
    noPublishedSops: "尚無已發佈的 SOP",
    unitSerial: "機台編號",
    unitSerialPlaceholder: "例：WO-001 / SN-202601（選填）",
    startWorkOrder: "開始執行",
    cancel: "取消",
    filterAll: "全部",
    status_in_progress: "進行中",
    status_passed: "通過",
    status_failed: "不合格",
    emptyWorkOrders: "目前沒有工單。按「＋ 開工單」開始裝配。",
    continueBtn: "繼續執行",
    detailBtn: "詳情",
    backToList: "← 返回工單清單",
    downloadCsv: "⬇ 下載 CSV",
    stepProgress: "第 {n}/{total} 步",
    allStepsChecked: "全部 {total} 步已完成核對",
    stepLockedTip: "前一步尚未完成，無法跳步",
    warningLabel: "⚠ 注意事項",
    toolLabel: "工具",
    specLabel: "規格",
    durationLabel: "預估",
    minutesUnit: "分鐘",
    checkSectionTitle: "自檢核對",
    noCheckItems: "此步驟無自檢項目，確認操作完成後按「完成本步」。",
    requiredMark: "必填",
    toleranceRange: "容差：{min} – {max} {unit}",
    toleranceMin: "下限：≥ {min} {unit}",
    toleranceMax: "上限：≤ {max} {unit}",
    outOfRangeWarn: "超出容差（將標記 NG）",
    okBtn: "OK",
    ngBtn: "NG",
    textPlaceholder: "請輸入紀錄內容",
    numberPlaceholder: "請輸入數值",
    takePhotoBtn: "📷 拍照存證",
    extraPhotoLabel: "補充存證照片（選填）",
    removePhoto: "移除",
    completeStep: "完成本步",
    stepCompletedTag: "已完成核對",
    recheckStep: "重新核對本步",
    stepSavedToast: "步驟 {seq} 核對完成",
    offlineQueuedToast: "離線中：本步核對已暫存待上傳佇列，重連將自動同步",
    completeSectionTitle: "工單結案",
    completeSectionHint: "所有步驟皆已完成核對，請選擇本工單最終結論：",
    earlyFailToggle: "提前以「不合格」結案…",
    earlyFailHint: "若裝配中途發現異常，可直接填寫備註並標記不合格結案。",
    noteLabel: "備註",
    notePlaceholder: "輸入結案備註或異常說明（選填）",
    passOrderBtn: "✔ 通過",
    failOrderBtn: "✖ 不合格",
    orderCompletedToast: "工單已結案",
    workOrderNo: "工單號",
    sopLabel: "SOP",
    revisionLabel: "修訂版",
    operatorLabel: "操作者",
    startedAtLabel: "開始時間",
    finishedAtLabel: "結案時間",
    checkedAtLabel: "核對時間",
    statusLabel: "狀態",
    checkItemCol: "自檢項目",
    valueCol: "輸入值",
    resultCol: "判定",
    evidencePhotos: "存證照片",
    pendingStatus: "未核對",
    checkedStatus: "已核對",
    stepsCount: "{checked}/{total} 步",
    loadFailed: "載入失敗：{msg}",
    submitFailed: "送出失敗：{msg}",
    selectSopRequired: "請先選擇已發佈的 SOP",
    confirmPass: "確定將此工單結案為「通過」？",
    confirmFail: "確定將此工單結案為「不合格」？",
    syncDoneToast: "離線佇列已同步完成",
  },
  en: {
    modeTitle: "Assembly Execution",
    navSop: "SOP Manager",
    navChecklist: "Assembly",
    logout: "Log out",
    myWorkOrders: "My Work Orders",
    allWorkOrders: "Work Orders",
    newWorkOrder: "+ New Work Order",
    selectSop: "Select Published SOP",
    noPublishedSops: "No published SOPs available",
    unitSerial: "Unit Serial",
    unitSerialPlaceholder: "e.g. WO-001 / SN-202601 (optional)",
    startWorkOrder: "Start",
    cancel: "Cancel",
    filterAll: "All",
    status_in_progress: "In Progress",
    status_passed: "Passed",
    status_failed: "Failed",
    emptyWorkOrders: 'No work orders yet. Click "+ New Work Order" to begin.',
    continueBtn: "Continue",
    detailBtn: "Details",
    backToList: "← Back to List",
    downloadCsv: "⬇ Download CSV",
    stepProgress: "Step {n}/{total}",
    allStepsChecked: "All {total} steps checked",
    stepLockedTip: "Complete the previous step first",
    warningLabel: "⚠ Warning",
    toolLabel: "Tool",
    specLabel: "Spec",
    durationLabel: "Est.",
    minutesUnit: "min",
    checkSectionTitle: "Self-Check",
    noCheckItems: 'No check items for this step. Click "Complete Step" when done.',
    requiredMark: "Required",
    toleranceRange: "Tolerance: {min} – {max} {unit}",
    toleranceMin: "Min: ≥ {min} {unit}",
    toleranceMax: "Max: ≤ {max} {unit}",
    outOfRangeWarn: "Out of tolerance (marked NG)",
    okBtn: "OK",
    ngBtn: "NG",
    textPlaceholder: "Enter value",
    numberPlaceholder: "Enter number",
    takePhotoBtn: "📷 Take Photo",
    extraPhotoLabel: "Evidence Photo (optional)",
    removePhoto: "Remove",
    completeStep: "Complete Step",
    stepCompletedTag: "Checked",
    recheckStep: "Update Check",
    stepSavedToast: "Step {seq} completed",
    offlineQueuedToast: "Offline: step check queued and will auto-sync on reconnect",
    completeSectionTitle: "Complete Work Order",
    completeSectionHint: "All steps are checked. Choose the final result:",
    earlyFailToggle: "Close early as Failed…",
    earlyFailHint: "If an issue prevents finishing assembly, add a note and close as Failed.",
    noteLabel: "Note",
    notePlaceholder: "Enter closing note or issue details (optional)",
    passOrderBtn: "✔ Passed",
    failOrderBtn: "✖ Failed",
    orderCompletedToast: "Work order completed",
    workOrderNo: "Work Order",
    sopLabel: "SOP",
    revisionLabel: "Revision",
    operatorLabel: "Operator",
    startedAtLabel: "Started",
    finishedAtLabel: "Finished",
    checkedAtLabel: "Checked",
    statusLabel: "Status",
    checkItemCol: "Check Item",
    valueCol: "Value",
    resultCol: "Result",
    evidencePhotos: "Evidence Photos",
    pendingStatus: "Pending",
    checkedStatus: "Checked",
    stepsCount: "{checked}/{total} steps",
    loadFailed: "Load failed: {msg}",
    submitFailed: "Submit failed: {msg}",
    selectSopRequired: "Please select a published SOP",
    confirmPass: "Mark this work order as Passed?",
    confirmFail: "Mark this work order as Failed?",
    syncDoneToast: "Offline queue synced",
  },
};

const STORAGE_LANG_KEY = "pcbsop_lang";
const STORAGE_USER_KEY = "pcbsop_lang_user";

let currentLang = "zh";

export function getLang() {
  return currentLang;
}

export function initLang(preferredLang = "zh", userId = null) {
  const savedUser = typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_USER_KEY) : null;
  const savedLang = typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_LANG_KEY) : null;
  let target = preferredLang === "en" ? "en" : "zh";
  if (userId != null && savedUser === String(userId) && (savedLang === "zh" || savedLang === "en")) {
    target = savedLang;
  }
  currentLang = target;
  if (typeof localStorage !== "undefined" && userId != null) {
    localStorage.setItem(STORAGE_USER_KEY, String(userId));
    localStorage.setItem(STORAGE_LANG_KEY, currentLang);
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("langchange", { detail: { lang: currentLang } }));
  }
  return currentLang;
}

export function setLang(lang) {
  const next = lang === "en" ? "en" : "zh";
  currentLang = next;
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(STORAGE_LANG_KEY, next);
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("langchange", { detail: { lang: next } }));
  }
  return currentLang;
}

export function t(key, params = null) {
  const dict = I18N[currentLang] || I18N.zh;
  let str = dict[key] ?? I18N.zh[key] ?? key;
  if (params && typeof params === "object") {
    for (const [k, v] of Object.entries(params)) {
      str = str.replaceAll(`{${k}}`, String(v ?? ""));
    }
  }
  return str;
}

/** SOP 雙語欄位取用：lang=zh 取 *_zh；lang=en 取 *_en（空時 fallback *_zh）。 */
export function pickLang(obj, field) {
  if (!obj) return "";
  const zh = obj[`${field}_zh`] ?? "";
  if (currentLang === "en") {
    const en = obj[`${field}_en`];
    if (typeof en === "string" && en.trim()) {
      return en;
    }
  }
  return zh;
}
