/** 全模式雙語 i18n（模式 A 現場捕捉、模式 B SOP 編輯、模式 C 裝配執行、AI 助手、備份、列印、PWA）。 */

export const I18N = {
  zh: {
    // 系統標題與頂欄
    appTitle: "PCB 鑽孔機裝配 SOP 系統",
    appSubtitle: "PCB Drill Assembly SOP System",
    modeTitle: "裝配執行",
    navSop: "SOP 管理",
    navChecklist: "裝配執行",
    logout: "登出",
    offlineBadge: "離線",
    installAppBtn: "安裝 App",
    roleGateTip: "目前版本只開放管理員使用。",

    // 登入畫面
    loginUsername: "帳號",
    loginPassword: "密碼",
    loginBtn: "登入",
    loginFailed: "登入失敗",

    // 一鍵備份
    backupBtn: "備份",
    backupRunning: "備份中…",
    backupSuccessToast: "備份完成：{filename}",
    backupFailedToast: "備份失敗：{msg}",
    backupLastTime: "最近備份：{time}",
    backupNone: "尚無備份",

    // 離線佇列
    outboxPending: "{count} 筆待上傳（離線存於本機，重連自動同步）",
    outboxSyncNow: "立即同步",
    syncDoneToast: "離線佇列已同步完成",

    // SOP 清單（模式 A/B 入口）
    sopListTitle: "SOP 清單",
    newSopBtn: "＋ 新建 SOP",
    newSopTitlePlaceholder: "SOP 標題（例：鑽孔機主軸裝配）",
    newSopModelPlaceholder: "機型（選填，例：PD-200）",
    createBtn: "建立",
    cancel: "取消",
    emptySopList: "還沒有 SOP。按「＋ 新建 SOP」開始。",
    sopStepsCount: "{count} 個步驟",
    sopStatusPublished: "v{rev} 已發佈",
    sopStatusDraft: "草稿",
    openSopFailed: "無法開啟 SOP：{msg}",
    loadSopListFailed: "載入 SOP 清單失敗：{msg}",
    createSopFailed: "建立失敗：{msg}",

    // SOP 詳情頂欄與主檔編輯（模式 B）
    backBtn: "← 返回",
    sopBadgePublished: "v{rev}（已發佈）＋ 草稿編輯中",
    sopBadgeDraft: "草稿（未發佈）",
    engineChecking: "檢測翻譯引擎…",
    engineOnline: "翻譯引擎連線中",
    engineOffline: "未連線",
    editSopMetaBtn: "編輯標題/機型",
    translateAllBtn: "全部翻譯",
    translatingBtn: "翻譯中…",
    revisionsBtn: "修訂歷史",
    publishBtn: "發佈",
    printSop: "列印工作指示單",
    printSopUnpublished: "此 SOP 尚未發佈，無法列印工作指示單",
    sopTitleZhLabel: "SOP 標題（中文）",
    sopTitleEnLabel: "SOP 標題（英文）",
    sopTitleEnPlaceholder: "English title",
    machineModelLabel: "機型",
    machineModelPlaceholder: "例：PD-200",
    saveSopMetaBtn: "儲存主檔",
    sopMetaUpdatedToast: "SOP 主檔已更新",
    updateFailedToast: "更新失敗：{msg}",
    publishPrompt: "請輸入本次修訂說明（可留空）：",
    publishNotePlaceholder: "例：更新扭力規格（可留空）",
    publishSuccessToast: "發佈成功：v{rev}（已自動建立新草稿）",
    publishFailedToast: "發佈失敗：{msg}",
    translateAllDoneToast: "翻譯完成：{translated} 成功、{failed} 失敗",
    translateAllFailedToast: "全部翻譯失敗：{msg}",

    // 步驟清單與現場捕捉（模式 A）
    stepListHeading: "步驟清單（拖曳排序・點選編輯）",
    stepListCount: "{count} 步",
    stepListEmpty: "還沒有步驟。用下面的「新步驟」拍照 + 語音開始記錄。",
    dragToReorder: "拖曳排序",
    moveStepUp: "上移步驟",
    moveStepDown: "下移步驟",
    deleteStepTitle: "刪除此步驟",
    confirmDeleteBtn: "刪除",
    confirmDeleteStep: "刪除此步驟？（未被引用的照片一併刪除）",
    stepDeletedToast: "已刪除步驟",
    deleteFailedToast: "刪除失敗：{msg}",
    reorderSavedToast: "步驟順序已更新",
    reorderFailedToast: "排序儲存失敗：{msg}",
    captureCardTitle: "＋ 快速加步驟",
    capturePhotoBtn: "拍照",
    capturePhotoAlt: "預覽",
    capturePhotoRemove: "移除照片",
    captureTitlePlaceholder: "步驟標題（例：安裝主軸軸承）",
    voiceStartBtn: "開始語音輸入",
    voiceStopBtn: "停止語音",
    voiceTitleStart: "語音輸入步驟標題",
    voiceTitleStop: "停止標題語音",
    voiceListening: "聆聽中…（再按停止）",
    voiceUnsupported: "此瀏覽器不支援語音輸入（請用 Android Chrome）",
    captureContentPlaceholder: "步驟說明（語音輸入或手動輸入）",
    saveStepBtn: "儲存步驟",
    captureOfflineQueuedToast: "離線中：已暫存待上傳佇列",
    addStepFailedToast: "新增步驟失敗：{msg}",

    // 步驟編輯器（模式 B 右側）
    editorEmptyTip: "請從左側點選步驟開始編輯，或使用左側「新步驟」快速新增。",
    editorStepHeading: "步驟編輯",
    badgeTranslated: "已翻譯",
    badgeUntranslated: "未翻譯",
    badgePendingTranslate: "待翻譯",
    noPhotosTip: "尚無照片",
    stepTitleLabel: "步驟標題",
    stepTitleZhPlaceholder: "中文步驟標題",
    stepTitleEnPlaceholder: "English step title",
    stepContentLabel: "步驟說明",
    stepContentZhPlaceholder: "中文操作說明",
    stepContentEnPlaceholder: "English instructions",
    stepWarningsLabel: "警告 / 注意事項",
    stepWarningsZhPlaceholder: "中文注意事項（選填）",
    stepWarningsEnPlaceholder: "English warnings (optional)",
    langTabZh: "中文",
    langTabEn: "English",
    toolFieldLabel: "工具",
    toolFieldPlaceholder: "例：M4 內六角扳手 / Torque wrench",
    specFieldLabel: "尺寸 / 規格",
    specFieldPlaceholder: "例：扭力 12 N·m / 孔徑 0.8mm",
    durationFieldLabel: "預估時間（分）",
    durationFieldPlaceholder: "分鐘",
    photosFieldLabel: "照片",
    promptTranslateBtn: "產生英文翻譯？",
    retryTranslateBtn: "重試翻譯",
    translateStepBtn: "翻譯此步驟",
    stepTitleZhRequired: "請輸入中文步驟標題",
    stepSavedHint: "已儲存，可點選「產生英文翻譯？」更新英文欄位",
    stepSavedEditorToast: "已儲存步驟",
    saveFailedToast: "儲存失敗：{msg}",
    translatingStatus: "翻譯中…",
    translationUpdatedToast: "英文翻譯已更新",
    translationPendingStatus: "待翻譯（{msg}），可重試",
    checkItemsHeading: "自檢項目",
    checkItemsSub: "操作者核對此步驟時需填寫的檢驗項",
    checkColLabelZh: "項目名稱（中文）",
    checkColLabelEn: "項目名稱（英文）",
    checkColType: "類型",
    checkColUnit: "單位",
    checkColMin: "最小值",
    checkColMax: "最大值",
    checkColReq: "必填",
    checkLabelZhPlaceholder: "例：孔徑",
    checkLabelEnPlaceholder: "Hole diameter",
    checkTypeBool: "合格/不合格 (bool)",
    checkTypeNumber: "數值 (number)",
    checkTypeText: "文字 (text)",
    checkTypePhoto: "拍照 (photo)",
    checkDeleteRowTitle: "刪除此項",
    addCheckItemBtn: "＋ 新增項目",
    saveCheckItemsBtn: "儲存自檢項目",
    checkItemLabelRequired: "第 {row} 列自檢項目的中文名稱不可為空",
    checkItemsSavedToast: "已儲存 {count} 項自檢項目",
    checkItemsSaveFailedToast: "儲存自檢項目失敗：{msg}",

    // 修訂歷史與唯讀檢視（模式 B）
    revisionsLoading: "載入修訂歷史中…",
    revisionsTitle: "修訂歷史",
    revisionsTitleHint: "修訂歷史（點選版本唯讀檢視）",
    revisionsClose: "關閉",
    revisionsEmpty: "尚未發佈任何修訂版本。",
    revisionNoNote: "（無修訂說明）",
    revisionsLoadFailed: "載入修訂歷史失敗：{msg}",
    revisionReadonlyBanner: "唯讀檢視：修訂版本 v{rev}",
    backToDraftBtn: "← 返回草稿",
    revisionNoSteps: "此修訂版本沒有步驟。",
    revisionLoadFailed: "無法載入修訂內容：{msg}",
    roContentZh: "說明（中文）",
    roContentEn: "Instructions (EN)",
    roWarnZh: "注意事項（中文）",
    roWarnEn: "Warnings (EN)",
    roCheckItemZh: "自檢項目（中文）",
    roCheckItemEn: "English",
    roToleranceCol: "容差",
    yesLabel: "是",
    noLabel: "否",
    typeShortBool: "合格/不合格",
    typeShortNumber: "數值",
    typeShortText: "文字",
    typeShortPhoto: "拍照",

    // AI 助手
    aiAssistant: "AI 助手",
    aiClose: "關閉",
    aiEmptyTip: "有關這份 SOP 的步驟、工具、規格或注意事項都可以問我。",
    aiInputPlaceholder: "輸入問題，按 Enter 送出（Shift+Enter 換行）…",
    aiSend: "送出",
    aiThinking: "思考中…",
    aiLoadingHistory: "載入對話紀錄中…",
    aiLoadFailed: "無法載入 AI 助手：{msg}",
    aiSendFailed: "回覆失敗：{msg}",
    aiOfflineTip: "離線中，AI 助手需要連線至本機伺服器。",

    // 模式 C：裝配執行
    myWorkOrders: "我的工單",
    allWorkOrders: "工單清單",
    newWorkOrder: "＋ 開工單",
    selectSop: "選擇已發佈 SOP",
    noPublishedSops: "尚無已發佈的 SOP",
    unitSerial: "機台編號",
    unitSerialPlaceholder: "例：WO-001 / SN-202601（選填）",
    startWorkOrder: "開始執行",
    filterAll: "全部",
    status_in_progress: "進行中",
    status_passed: "通過",
    status_failed: "不合格",
    emptyWorkOrders: "目前沒有工單。按「＋ 開工單」開始裝配。",
    continueBtn: "繼續執行",
    detailBtn: "詳情",
    backToList: "← 返回工單清單",
    downloadCsv: "下載 CSV",
    printWorkOrder: "列印工單單",
    stepProgress: "第 {n}/{total} 步",
    allStepsChecked: "全部 {total} 步已完成核對",
    stepLockedTip: "前一步尚未完成，無法跳步",
    warningLabel: "注意事項",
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
    takePhotoBtn: "拍照存證",
    extraPhotoLabel: "補充存證照片（選填）",
    removePhoto: "移除",
    completeStep: "完成本步",
    missingCheckHint: "尚有 {count} 項必填自檢未完成",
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
  },
  en: {
    // App Title & Topbar
    appTitle: "PCB Drill Assembly SOP System",
    appSubtitle: "PCB Drill Assembly SOP System",
    modeTitle: "Assembly Execution",
    navSop: "SOP Manager",
    navChecklist: "Assembly",
    logout: "Log out",
    offlineBadge: "Offline",
    installAppBtn: "Install App",
    roleGateTip: "This section is restricted to administrators.",

    // Login
    loginUsername: "Username",
    loginPassword: "Password",
    loginBtn: "Sign In",
    loginFailed: "Sign in failed",

    // Backup
    backupBtn: "Backup",
    backupRunning: "Backing up…",
    backupSuccessToast: "Backup created: {filename}",
    backupFailedToast: "Backup failed: {msg}",
    backupLastTime: "Last backup: {time}",
    backupNone: "No backups yet",

    // Outbox
    outboxPending: "{count} item(s) queued offline (auto-syncs on reconnect)",
    outboxSyncNow: "Sync Now",
    syncDoneToast: "Offline queue synced",

    // SOP List
    sopListTitle: "SOP List",
    newSopBtn: "+ New SOP",
    newSopTitlePlaceholder: "SOP title (e.g. Spindle Assembly)",
    newSopModelPlaceholder: "Machine model (optional, e.g. PD-200)",
    createBtn: "Create",
    cancel: "Cancel",
    emptySopList: 'No SOPs yet. Click "+ New SOP" to begin.',
    sopStepsCount: "{count} steps",
    sopStatusPublished: "v{rev} Published",
    sopStatusDraft: "Draft",
    openSopFailed: "Unable to open SOP: {msg}",
    loadSopListFailed: "Failed to load SOP list: {msg}",
    createSopFailed: "Create failed: {msg}",

    // SOP Detail Header & Meta (Mode B)
    backBtn: "← Back",
    sopBadgePublished: "v{rev} (Published) + Editing Draft",
    sopBadgeDraft: "Draft (Unpublished)",
    engineChecking: "Checking translation engine…",
    engineOnline: "Translation Online",
    engineOffline: "Offline",
    editSopMetaBtn: "Edit Title/Model",
    translateAllBtn: "Translate All",
    translatingBtn: "Translating…",
    revisionsBtn: "Revisions",
    publishBtn: "Publish",
    printSop: "Print Work Instruction",
    printSopUnpublished: "Publish this SOP before printing a work instruction",
    sopTitleZhLabel: "SOP Title (Chinese)",
    sopTitleEnLabel: "SOP Title (English)",
    sopTitleEnPlaceholder: "English title",
    machineModelLabel: "Machine Model",
    machineModelPlaceholder: "e.g. PD-200",
    saveSopMetaBtn: "Save Details",
    sopMetaUpdatedToast: "SOP details updated",
    updateFailedToast: "Update failed: {msg}",
    publishPrompt: "Enter revision note (optional):",
    publishNotePlaceholder: "e.g. Updated torque spec (optional)",
    publishSuccessToast: "Published v{rev} (new draft created)",
    publishFailedToast: "Publish failed: {msg}",
    translateAllDoneToast: "Translation done: {translated} succeeded, {failed} failed",
    translateAllFailedToast: "Translate all failed: {msg}",

    // Step List & Field Capture (Mode A)
    stepListHeading: "Steps (drag to reorder · click to edit)",
    stepListCount: "{count} steps",
    stepListEmpty: 'No steps yet. Use "Quick Add Step" below with photo + voice.',
    dragToReorder: "Drag to reorder",
    moveStepUp: "Move step up",
    moveStepDown: "Move step down",
    deleteStepTitle: "Delete step",
    confirmDeleteBtn: "Delete",
    confirmDeleteStep: "Delete this step? (Unreferenced photos will also be removed.)",
    stepDeletedToast: "Step deleted",
    deleteFailedToast: "Delete failed: {msg}",
    reorderSavedToast: "Step order updated",
    reorderFailedToast: "Failed to save order: {msg}",
    captureCardTitle: "+ Quick Add Step",
    capturePhotoBtn: "Photo",
    capturePhotoAlt: "Preview",
    capturePhotoRemove: "Remove Photo",
    captureTitlePlaceholder: "Step title (e.g. Install spindle bearing)",
    voiceStartBtn: "Start Voice Input",
    voiceStopBtn: "Stop Voice",
    voiceTitleStart: "Voice input step title",
    voiceTitleStop: "Stop title voice",
    voiceListening: "Listening… (tap to stop)",
    voiceUnsupported: "Voice input not supported in this browser (use Android Chrome)",
    captureContentPlaceholder: "Step instructions (dictate or type)",
    saveStepBtn: "Save Step",
    captureOfflineQueuedToast: "Offline: step queued for upload",
    addStepFailedToast: "Failed to add step: {msg}",

    // Step Editor (Mode B Right Pane)
    editorEmptyTip: 'Select a step on the left to edit, or use "Quick Add Step".',
    editorStepHeading: "Edit Step",
    badgeTranslated: "Translated",
    badgeUntranslated: "Untranslated",
    badgePendingTranslate: "Pending",
    noPhotosTip: "No photos",
    stepTitleLabel: "Step Title",
    stepTitleZhPlaceholder: "Chinese step title",
    stepTitleEnPlaceholder: "English step title",
    stepContentLabel: "Instructions",
    stepContentZhPlaceholder: "Chinese instructions",
    stepContentEnPlaceholder: "English instructions",
    stepWarningsLabel: "Warnings / Notes",
    stepWarningsZhPlaceholder: "Chinese warnings (optional)",
    stepWarningsEnPlaceholder: "English warnings (optional)",
    langTabZh: "中文",
    langTabEn: "English",
    toolFieldLabel: "Tool",
    toolFieldPlaceholder: "e.g. M4 hex key / Torque wrench",
    specFieldLabel: "Dimension / Spec",
    specFieldPlaceholder: "e.g. Torque 12 N·m / Hole 0.8mm",
    durationFieldLabel: "Est. Time (min)",
    durationFieldPlaceholder: "min",
    photosFieldLabel: "Photos",
    promptTranslateBtn: "Generate English translation?",
    retryTranslateBtn: "Retry Translation",
    translateStepBtn: "Translate Step",
    stepTitleZhRequired: "Please enter a Chinese step title",
    stepSavedHint: 'Saved. Click "Generate English translation?" to update English fields.',
    stepSavedEditorToast: "Step saved",
    saveFailedToast: "Save failed: {msg}",
    translatingStatus: "Translating…",
    translationUpdatedToast: "English translation updated",
    translationPendingStatus: "Pending ({msg}), tap to retry",
    checkItemsHeading: "Self-Check Items",
    checkItemsSub: "Inspection items filled by the operator during execution",
    checkColLabelZh: "Label (ZH)",
    checkColLabelEn: "Label (EN)",
    checkColType: "Type",
    checkColUnit: "Unit",
    checkColMin: "Min",
    checkColMax: "Max",
    checkColReq: "Req.",
    checkLabelZhPlaceholder: "e.g. 孔徑",
    checkLabelEnPlaceholder: "Hole diameter",
    checkTypeBool: "Pass/Fail (bool)",
    checkTypeNumber: "Number (number)",
    checkTypeText: "Text (text)",
    checkTypePhoto: "Photo (photo)",
    checkDeleteRowTitle: "Delete item",
    addCheckItemBtn: "+ Add Item",
    saveCheckItemsBtn: "Save Check Items",
    checkItemLabelRequired: "Row {row}: Chinese label is required",
    checkItemsSavedToast: "Saved {count} check item(s)",
    checkItemsSaveFailedToast: "Failed to save check items: {msg}",

    // Revisions & Readonly View (Mode B)
    revisionsLoading: "Loading revision history…",
    revisionsTitle: "Revision History",
    revisionsTitleHint: "Revision History (click a version to view read-only)",
    revisionsClose: "Close",
    revisionsEmpty: "No published revisions yet.",
    revisionNoNote: "(No revision note)",
    revisionsLoadFailed: "Failed to load revisions: {msg}",
    revisionReadonlyBanner: "Read-Only View: Revision v{rev}",
    backToDraftBtn: "← Back to Draft",
    revisionNoSteps: "This revision has no steps.",
    revisionLoadFailed: "Failed to load revision: {msg}",
    roContentZh: "Instructions (ZH)",
    roContentEn: "Instructions (EN)",
    roWarnZh: "Warnings (ZH)",
    roWarnEn: "Warnings (EN)",
    roCheckItemZh: "Check Item (ZH)",
    roCheckItemEn: "English",
    roToleranceCol: "Tolerance",
    yesLabel: "Yes",
    noLabel: "No",
    typeShortBool: "Pass/Fail",
    typeShortNumber: "Number",
    typeShortText: "Text",
    typeShortPhoto: "Photo",

    // AI Assistant
    aiAssistant: "AI Assistant",
    aiClose: "Close",
    aiEmptyTip: "Ask anything about steps, tools, specs, or warnings in this SOP.",
    aiInputPlaceholder: "Ask a question… (Enter to send, Shift+Enter for newline)",
    aiSend: "Send",
    aiThinking: "Thinking…",
    aiLoadingHistory: "Loading chat history…",
    aiLoadFailed: "Failed to load AI assistant: {msg}",
    aiSendFailed: "Reply failed: {msg}",
    aiOfflineTip: "Offline: AI assistant requires a server connection.",

    // Mode C: Assembly Execution
    myWorkOrders: "My Work Orders",
    allWorkOrders: "Work Orders",
    newWorkOrder: "+ New Work Order",
    selectSop: "Select Published SOP",
    noPublishedSops: "No published SOPs available",
    unitSerial: "Unit Serial",
    unitSerialPlaceholder: "e.g. WO-001 / SN-202601 (optional)",
    startWorkOrder: "Start",
    filterAll: "All",
    status_in_progress: "In Progress",
    status_passed: "Passed",
    status_failed: "Failed",
    emptyWorkOrders: 'No work orders yet. Click "+ New Work Order" to begin.',
    continueBtn: "Continue",
    detailBtn: "Details",
    backToList: "← Back to List",
    downloadCsv: "Download CSV",
    printWorkOrder: "Print Work Order",
    stepProgress: "Step {n}/{total}",
    allStepsChecked: "All {total} steps checked",
    stepLockedTip: "Complete the previous step first",
    warningLabel: "Warning",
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
    takePhotoBtn: "Take Photo",
    extraPhotoLabel: "Evidence Photo (optional)",
    removePhoto: "Remove",
    completeStep: "Complete Step",
    missingCheckHint: "{count} required check item(s) remaining",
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

/** 將宣告於靜態 HTML 的 data-i18n / data-i18n-placeholder / data-i18n-alt 依目前語言更新。 */
export function applyI18nToDom(root = typeof document !== "undefined" ? document : null) {
  if (!root) return;
  root.querySelectorAll("[data-i18n]").forEach((el) => {
    const key = el.dataset.i18n;
    if (key) el.textContent = t(key);
  });
  root.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
    const key = el.dataset.i18nPlaceholder;
    if (key) el.placeholder = t(key);
  });
  root.querySelectorAll("[data-i18n-alt]").forEach((el) => {
    const key = el.dataset.i18nAlt;
    if (key) el.alt = t(key);
  });
  if (typeof document !== "undefined" && root === document) {
    document.documentElement.lang = currentLang === "en" ? "en" : "zh-Hant";
    document.title = t("appTitle");
  }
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
