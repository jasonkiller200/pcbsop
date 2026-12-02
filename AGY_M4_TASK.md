# M4 任務：AI 助手、i18n、備份、列印、PWA（收口里程碑）

專案：D:\ai_develop\pcbsop（Flask MVC，port 8600，沿用 moto 慣例）
規格：DESIGN.md §6.5/6.6（前端模組 + 列印）、§7（i18n）、§9（AI 助手）、§10（離線/PWA）、§11（備份）
目前狀態：M0+M1+M2+M3 已完成並 commit（git log 可查）。pytest 應全綠（M3 完成後約 50+ 個測試）。
**DB 內有一筆已發佈測試 SOP「M2 E2E 主測試 SOP」（v1、2 步驟）與測試工單**——E2E 用它們，不要刪。

## 一、AI 助手（重要決定：用 vLLM，不用 Antigravity）
DESIGN §9 說「搬 moto Antigravity SDK」，但 §1 規定**機密資料不出外網**，Antigravity 是 Google 外網 API，會把 SOP 機密送出去 → **改用本機 vLLM**（同 translate_controller 的接法，192.168.7.22:8001，model 用 config.TRANSLATION_MODEL 全名，reasoning_effort='low'）。google-antigravity 依賴不用（留在 requirements 無妨，不要 import）。

### app/controllers/ai_controller.py（新檔）
- 對話串按 SOP 分組（ai_sessions：id, sop_id, user_id, engine='vllm', model, created_at）；ai_messages（id, session_id, role, content）
- 端點：
  - POST /api/ai/sessions {sop_id} → 取該用戶該 SOP 既有 session 或建新
  - GET /api/ai/sessions/<session_id>/messages → 對話歷史（僅 session 擁有者或 admin）
  - POST /api/ai/sessions/<session_id>/messages {content} →
    - 組 prompt：system = 「你是 <SOP 標題>（機型 <machine_model>）的裝配助手。請根據以下 SOP 內容回答問題，不確定就明說，不要杜撰：」+ 該 SOP **已發佈修訂**的完整步驟（zh+en 雙語、含警告/工具/規格/自檢項目）
    - user = 輸入內容
    - 呼叫 vLLM（60s timeout）→ 存 assistant message → 回 {role:'assistant', content}
    - vLLM 不可達 → 503 {error: 'AI 引擎暫時不可用'}（不存訊息）
- 角色：operator + admin 都可問（操作者在工位求助是 §9 的定位）

### 前端 ui/aiAssistant.js（新檔）+ ai-assistant.css
- 右側抽屜（從右滑入，覆蓋內容），模式 B 和模式 C 頂欄都有「AI 助手」按鈕
- 對話串視圖：訊息氣泡（user 右 / assistant 左）、輸入框 + 送出、載入中狀態
- 抽屜開啓時載入該 SOP 的 session（沒 session 就 POST 建一個）

## 二、i18n 全模式（M3 已建 i18n.js 基礎：I18N/t()/setLang()）
- 把 I18N 字串補齊，覆蓋模式 A/B/C 的全部 UI 字串（按鈕、標題、提示、toast 文字）
- 模式 A（fieldCapture.js）、模式 B（stepEditor.js / fieldCapture 頂欄）的字串改用 t()；SOP 內容欄取用依當前語言（zh→*_zh、en→*_en fallback zh）——模式 B 的雙 tab 維持（編輯模式就是要兩邊都看），但 UI 框架字串跟語言走
- 語言切換：三模式頂欄統一放「中/EN」切換（存 localStorage；預設 = 用戶 preferred_lang，/api/me 回傳）
- node -e 驗證：I18N.zh 與 I18N.en 的 key 集合完全一致（寫一個小腳本 tests/check_i18n_keys.js，pytest 用 subprocess node 跑）

## 三、一鍵備份（搬 moto backup_controller）
- app/controllers/backup_controller.py（新檔）：
  - POST /api/backup：sqlite3 online backup（backup API，不鎖寫入）→ backups/pcbsop_YYYYMMDD_HHMMSS.zip（含 db + sop_media/）；保留最近 10 份，超出刪最舊
  - GET /api/backup：備份清單（檔名、大小、時間）
  - admin 專用（403 operator）
- 前端：模式 B 頂欄「備份」按鈕 → POST → toast 成功/失敗 + 顯示最近備份時間（/api/backup 讀取）

## 四、列印（print_workorder.html 新檔 + print 路由）
- app/templates/print_workorder.html：工單單——標題「裝配工單」+ 工單號、機台編號、SOP 標題+修訂、操作者、開始/結束時間、結論、備註；表格每步一行：序、步驟標題（雙語）、核對時間、各自檢值（NG 紅字標記）、存證照片（img 縮圖）
- 路由（page_routes.py）：
  - GET /print/workorder/<id> → 工單單（owner 或 admin）
  - GET /print/sop/<sop_id>?revision=<n>（預設 current_revision，未發佈 404）→ SOP 工作指示單：SOP 標題（雙語）、機型、修訂號、完整步驟表（序、雙語標題/說明/警告、工具、規格、預估時間、自檢項目表）
- 列印 CSS：@media print（隱藏頂欄/按鈕、A4 版面、表格不跨頁切割、照片限高）
- 前端：工單詳情（模式 C）頂部「列印工單單」按鈕 → window.open('/print/workorder/<id>')；SOP 詳情（模式 B）「列印工作指示單」

## 五、PWA（搬 moto sw 模式）
- static/sw.js（新檔）：Flask 路由 /sw.js 提供，伺服器端替換佔位符 `__CACHE_VERSION__`（static 目錄內容雜湊）與 `__PRECACHE_URLS__`（app shell：index.html、main.js、各 css、各 js 模組）
  - 策略：App Shell cache-first；GET API network-first（4s 逾時）；/media/ stale-while-revalidate（LRU 上限 300）；寫入（POST/PUT/DELETE）不攔截；install 時預快取
- static/js/pwa.js（新檔）：SW 註冊（production 才註冊：location.hostname !== 'localhost' 時；本地測試可用 ?pwa=1 query 強制開啟）、離線狀態列（navigator.onLine + online/offline 事件 → 頂欄「離線」badge）、重連後觸發 outbox 重發（已有機制接上）
- static/manifest.webmanifest（新檔）：name「PCB 裝配 SOP」、start_url /、display standalone、theme_color；icon 用 simple SVG 轉 data 或一個 192 PNG（沒設計圖就用 SVG 圖示檔 static/icon.svg + manifest 指向它，purpose any maskable）
- index.html：加 `<link rel="manifest" href="/manifest.webmanifest">`、meta theme-color、apple-mobile-web-app-capable
- 離線時前端：模式 C 可用（已發佈 SOP 若已快取 + outbox 重發）；顯示離線 badge；不要假裝能離線登入（v1 不做離線登入，DESIGN §7）

## 六、測試（tests/ 補齊）
1. test_ai.py：mock vLLM HTTP（monkeypatch urllib）→ 建 session、round-trip（user 存 + assistant 存 + engine='vllm'）、歷史讀取、權限（別人的 session 403/404）、vLLM 503 不存訊息
2. test_backup.py：POST 產生 zip（tmp backups 目錄）、含 db+media、保留 10 份輪替、operator 403
3. test_print_routes.py：工單單/SOP 單 200、含關鍵欄位（機台編號、修訂號）、未發佈 SOP 404、權限
4. test_pwa.py：/sw.js 回 200 且含實際注入雜湊（不是佔位符）、manifest 200、index.html 含 manifest link
5. check_i18n_keys.js + pytest 包裝：zh/en key 一致
6. **既有全部測試維持通過**

## 七、驗收（我來做）
- AI 助手：模式 C 開抽屜問「第一步要用什麼工具？」→ 真實 vLLM 回覆（引用 SOP 內容）
- i18n：模式 B 切 EN → UI 字串變英文；切回 zh
- 備份：點備份 → toast 成功、清單多一筆
- 列印：工單單 + SOP 單頁面內容正確
- PWA：?pwa=1 開啟 → SW 註冊成功（console / navigator.serviceWorker）、離線 badge 出現（可模擬 offline）

## 八、約束
- 不要 git commit（我來提交）
- 不要啟動/停止 8600 server
- 不要改 DESIGN.md（除了我在 §9 的 AI 引擎決定——如你要在設計文件註記，**不要**，我來改）
- 保持既有程式風格（urllib、無 requests、中文註解、短命 DB 連線）
- 完成後回報：新增/修改檔案、完整 pytest 結果、node --check 結果、i18n key 檢查結果、偏離設計之處