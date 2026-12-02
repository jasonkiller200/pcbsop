# M2 任務規格：SOP 編輯模式（第二階段）+ 翻譯管線

你負責實作本專案（D:\ai_develop\pcbsop）的 M2 里程碑。
先讀 DESIGN.md（特別 §4 資料模型、§5 REST API、§6.3 模式 B、§8 翻譯管線），再照本文件實作。

## 範圍（只做這些，不要做 M3/M4）
- API：第二階段 SOP 編輯端點 + 修訂發佈 + 翻譯（以下清單）
- 前端：把現有的 SOP 詳情視圖升級為 PC 編輯器
- 翻譯管線：vLLM（設定在 config.py 的 TRANSLATION_*）
- pytest 覆蓋所有新端點

不要做：使用者管理、備份、AI 助手、工單（模式 C）、PWA/sw.js、列印模板、zh/en 語言切換（i18n）。

## 環境
- Windows；git-bash 下測試指令：`.venv/Scripts/python.exe -m pytest -q`（專案根目錄有 venv）
- node 可用（JS 語法檢查：`node --check <file>`）
- 8600 端口有一個跑著的伺服器是父代理管的——**不要啟動/停止/重啟它**；測試全部用 tmp_path 的 DB
- 現行 21 個測試必須全部繼續通過（`tests/` 下 test_db.py / test_auth.py / test_sop.py）

## API（全部 admin-only，照現有 `_require_admin()` 模式；JSON 回應；錯誤回 `{error: ...}`）

1. `PUT /api/sops/<id>`
   body：`{title_zh?, title_en?, machine_model?}`（至少一個）→ 回更新後的 sop
2. `PUT /api/steps/<id>`（M1 已有，目前只收 title_zh/content_zh——擴充）
   body：title_zh, title_en, content_zh, content_en, warnings_zh, warnings_en, tool, spec, duration_min 任意子集 → 回更新後的 step
3. `PUT /api/sops/<id>/steps/order`
   body：`{order: [step_id, ...]}`（目前草稿修訂的全部步驟）→ 依序改 seq 1..n → `{ok: true}`
   驗證：清單必須與草稿步驟 id 集合完全一致（不多不少），否則 400
4. `PUT /api/steps/<id>/check-items`
   body：`{items: [{label_zh, label_en?, type, unit?, min_value?, max_value?, required?}, ...]}`
   整批取代該步驟的自檢項目（刪舊建新，seq 重排 1..n）→ `{items: [...]}`
   type 必須是 ('bool','number','text','photo') 之一，否則 400
5. `POST /api/sops/<id>/publish`
   body：`{note?}` → 發佈（語意見下節）→ `{sop: <更新後>, published_revision: <n>}`
   草稿 0 步驟 → 400（「不能發佈空草稿」）
6. `GET /api/sops/<id>/revisions`
   → `[{revision, note, created_at, created_by_name}]`（只列已發佈，revision 降序；created_by_name 為 users.display_name）
7. `GET /api/sops/<id>/revisions/<n>`
   → `{sop, revision: n, steps: [...]}`（唯讀；每個 step 含其 check_items 清單）
8. `POST /api/steps/<id>/translate`
   以該步 zh 欄位呼叫 vLLM 產生 en 欄位並寫回 → 回更新後的 step
   引擎失敗（不可達/逾時/輸出解析失敗）→ 503 `{error: "...", status: "pending"}`（en 欄位保持原樣）
9. `POST /api/sops/<id>/translate-all`
   草稿每步逐一翻譯（順序執行）→ 一律 200 `{translated: n, failed: n, errors: [{step_id, error}]}`
10. `GET /api/translate/status`
    → `{ok: bool, url, model, detail?}`：以 3 秒 timeout GET `<TRANSLATION_API_URL>` 同源的 `/v1/models` 判斷連通

## 發佈語意（重要，照此實作）
- 目前草稿 = sop_revisions 中 revision=0 的列（sops.draft_revision_id 指向）
- 發佈流程（同一個 DB transaction 內）：
  1. n = sops.current_revision + 1
  2. 將草稿修訂列 UPDATE 為 revision=n、note、created_by（created_at 保留）
  3. UPDATE sops SET current_revision=n, status='published', updated_at=now
  4. 新建一個草稿修訂（revision=0, note='初始草稿'），把剛發佈 n 的全部步驟**複製**進去（新列，含 check items 一併複製）
  5. sops.draft_revision_id = 新草稿修訂 id
- 發佈後前端編輯新草稿；已發佈的 n 永遠唯讀

## 翻譯管線
- 引擎：config.TRANSLATION_API_URL（預設 `http://192.168.7.22:8001/v1/chat/completions`），OpenAI 相容
- 請求 body：`{model: config.TRANSLATION_MODEL, reasoning_effort: "low", messages: [...]}`
  **reasoning_effort 必傳且必須是 "low"**（該伺服器只接受 xhigh/medium/low；傳 "high" 會 400）
- system prompt（照抄）：
  > 你是繁體中文→英文技術文件翻譯。將給定的裝配 SOP 步驟內容翻譯為英文。保留零件料號、數值、單位、尺寸不翻譯。輸出 JSON：{"title_en": "...", "content_en": "...", "warnings_en": "...", "check_labels_en": ["..."]}
- user message：JSON 字串 `{title_zh, content_zh, warnings_zh, check_labels_zh: [...]}`（warnings 空傳 ""）
- 每步一次呼叫；timeout = config.TRANSLATION_TIMEOUT（60）
- 模型輸出可能包 ```json ... ``` 圍欄——解析前必須先剝除圍欄再 json.loads
- check_labels_en 為與該步 check items 位置對應的清單；長度一致才回寫各 item.label_en，不一致該步算 failed
- warnings_zh 為空 → 不呼叫相關欄位、不改 warnings_en
- 筆電沒連 VPN 時 vLLM 不可達——代碼要优雅失敗（503 / failed 計數），不能崩潰
- HTTP 客戶端：stdlib urllib 或加 requests 到 requirements.txt（你選一個，保持簡單）

## 前端（模式 B：把現有 SOP 詳情視圖升級為編輯器）
- **M1 現場捕捉流程（capture 卡）必須繼續可用**——它成為「快速加步驟」入口
- PC 雙欄（寬螢幕 ≥900px）：左 = 步驟清單、右 = 步驟編輯器；窄螢幕（手機）上下堆疊
- 步驟清單：每項顯示 seq / title_zh /（title_en 或「未翻譯」badge）/ 照片縮圖；
  HTML5 drag-and-drop 拖曳排序（**不許用外部庫**）→ 放下後 PUT steps/order；刪除按鈕（M1 已有）
- 步驟編輯器（右側，點選左側步驟載入）：
  - 標題 / 說明 / 警告：各 zh/en 雙 tab（兩組 input，切 tab 切換）
  - tool、spec（單欄）、duration_min（number）
  - 照片：既有縮圖 + lightbox 預覽（M1 的 lightbox）
  - 自檢項目表格：每行 = label_zh、label_en、type（select）、unit、min、max、required（checkbox）；加行 / 刪行；「儲存」→ PUT check-items
  - 「儲存步驟」→ PUT /api/steps/<id>；存檔成功後顯示「產生英文翻譯？」按鈕 → POST /api/steps/<id>/translate（翻譯中 disable + 狀態文字；失敗顯示「待翻譯」可重試）
- 頂欄（SOP 詳情視圖內）：
  - 目前狀態：「草稿（未發佈）」或「v<n>（已發佈）＋ 草稿編輯中」
  - 「發佈」按鈕 → prompt 輸入修訂說明 → POST publish → 刷新頂欄與步驟清單
  - 「修訂歷史」→ 列出 revisions；點某一版進入唯讀檢視（該修訂的步驟 + 自檢項目，無編輯控件）＋「返回草稿」
  - 「全部翻譯」按鈕 → POST translate-all → toast/列顯示「n 成功、n 失敗」
  - 引擎狀態 badge：開啟 SOP 時 GET /api/translate/status（「🟢 翻譯引擎連線中」/「🔴 未連線」）
- 新檔案：`static/js/ui/stepEditor.js`、`static/js/ui/revisions.js`、`static/css/editor.css`；視需要改 main.js / index.html / fieldCapture.js
- 零外部 CDN、ES6 模組、UI 文字 zh-TW、風格照 base.css / field.css（先讀）

## 測試（pytest，沿用現有 tmp_path + monkeypatch config 模式）
新增 `tests/test_sop_edit.py`：
- PUT sops 標題/機型
- PUT steps 全欄位
- steps/order：正常重排；清單不符 → 400
- check-items：整批更新、seq 重排；非法 type → 400
- publish：第一次 → current_revision=1、status=published、新草稿建立且步驟已複製；第二次 → revision=2
- 空草稿 publish → 400
- revisions 列表 + 唯讀內容
- translate（**monkeypatch 掉 HTTP 呼叫函式**，不真的連 vLLM）：
  (a) 正常：回應含 ```json 圍欄 → en 欄位正確寫入（含 check_labels_en 回寫）
  (b) 不可達：raise 例外 → 503、en 欄位不變
  (c) translate-all：2 步成功 1 步失敗 → 200 `{translated: 2, failed: 1}`

## 約束
- 跟現有代碼一致：短命 SQLite（get_db context manager）、中文 docstring、_require_admin
- 不要 git commit（父代理驗收後會提交）
- 不要改 DESIGN.md
- 不要動 M1 端點行為：POST /api/sops、POST /api/sops/<id>/steps（multipart）、PUT/DELETE /api/steps/<id> 現有欄位、/media/
- 完成前必跑：`.venv/Scripts/python.exe -m pytest -q` 全綠 ＋ 對所有新增/修改的 .js 跑 `node --check`

## 完成報告（最終輸出）
1. 新增/修改檔案清單
2. pytest 完整結果（幾過幾敗）
3. node --check 結果
4. 任何你偏離本規格的決定與理由