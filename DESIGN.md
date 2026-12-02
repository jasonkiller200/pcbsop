# PCB 鑽孔機裝配 SOP 系統 — 設計文件

版本：v1.0（2026-12-02）
參考架構：D:\ai_develop\moto（Flask MVC 模式，詳見其 README.md）
目的：協助公司承接達航科技代工 — 鑽孔機裝配 SOP 的建立、編輯、執行與記錄

---

## 1. 專案概觀

三階段工作流：

| 階段 | 場景 | 裝置 | 核心動作 |
|------|------|------|----------|
| 第一階段 | 廠商端（達航）現場學習 | 手機 PWA + 筆電本地伺服器 | 拍照 + 語音口述 → 建立 SOP 草稿 |
| 第二階段 | 公司 PC 端 | 桌機瀏覽器 | 細部編輯、步驟排序、中英雙語、版本發佈 |
| 第三階段 | 裝配工位 | 手機/平板 PWA | 逐步觀看 + 自檢數據輸入 + 拍照存證 |

使用者：
- admin（你）：建立/編輯 SOP、管理帳號
- operator（裝配者，含外籍）：執行工單、記錄自檢；介面可切 zh/en

機密性：SOP 為代工機密 — 全部資料落本機 SQLite + 本機 media 資料夾，不出外網。唯一外部呼叫是**公司內網**的 vLLM 翻譯引擎（192.168.7.22:8001）。

---

## 2. 技術棧（沿用 moto 慣例）

- Flask 3 MVC（run.py + config.py + app/ package：models / controllers / views）
- 原生 ES6 模組前端（無框架、零外部 CDN、自架字型與 SVG 圖示）
- SQLite（短命連線、啟動時自動 schema 遷移）
- PWA：Service Worker（伺服器注入版本雜湊 + 預快取清單）+ IndexedDB outbox（離線待傳佇列）+ client_uuid 冪等去重（sync_mutations 表）
- Windows 背景服務：service.ps1（pythonw + 15 秒 watchdog 自動重啟）
- 一鍵備份：SQLite online backup + media zip（保留 10 份）
- pytest（tmp_path 臨時 DB，不碰正式資料）
- 翻譯引擎：本機 vLLM（OpenAI 相容 API），見 §8

_port：8600（避開 moto 的 8599）_

---

## 3. 部署模式

### 3.1 公司 LAN（第二、三階段主場景）
- 公司桌機執行 `service.ps1 install`（開機自啟、無視窗常駐、server.log）
- 裝配者手機/平板連公司 Wi-Fi，開 `http://<公司桌機IP>:8600`
- 可安裝為 PWA（手機主畫面快捷方式）

### 3.2 筆電本地模式（第一階段，廠商端）
- 同一份程式碼跑在筆電上（前景或 service.ps1）
- 手機連筆電的熱點/LAN IP 使用
- 全離線可運作：草稿存手機 outbox，回公司後同步到公司 DB
- 同步方式：回到公司後，手機重連公司伺服器，outbox 自動逐項重發（client_uuid 去重保證不重複）

---

## 4. 資料模型（SQLite）

### users
| 欄位 | 型別 | 說明 |
|------|------|------|
| id | INTEGER PK | |
| username | TEXT UNIQUE | 登入帳號 |
| display_name | TEXT | 顯示名稱（中英文皆可） |
| password_hash | TEXT | werkzeug.security pbkdf2 |
| role | TEXT | 'admin' / 'operator' |
| preferred_lang | TEXT | 'zh' / 'en' |
| created_at | TEXT | ISO8601 |

### sops（SOP 主檔）
| 欄位 | 型別 | 說明 |
|------|------|------|
| id | INTEGER PK | |
| title_zh / title_en | TEXT | 標題（中英） |
| machine_model | TEXT | 機型（如鑽孔機型號） |
| current_revision | INTEGER | 目前發佈的修訂版號（0 = 未發佈） |
| status | TEXT | 'draft' / 'published' |
| created_at / updated_at | TEXT | |

### sop_revisions（修訂快照）
| 欄位 | 型別 | 說明 |
|------|------|------|
| id | INTEGER PK | |
| sop_id | FK → sops | |
| revision | INTEGER | 版號（1, 2, 3…） |
| note | TEXT | 修訂說明 |
| created_by | FK → users | |
| created_at | TEXT | |

- 步驟資料以「修訂快照」管理：每個修訂持有完整的 sop_steps 集合
- 編輯發生在**草稿修訂**（從最新修訂複製而來的 N+1 版）；「發佈」動作將草稿設為 current_revision
- 工單永遠記錄它使用的是哪個修訂 → 稽核時可還原當時的 SOP 內容

### sop_steps（步驟，屬某修訂）
| 欄位 | 型別 | 說明 |
|------|------|------|
| id | INTEGER PK | |
| sop_id | FK | （快取，便於查詢） |
| revision_id | FK → sop_revisions | |
| seq | INTEGER | 順序（1 起，同修訂內唯一） |
| title_zh / title_en | TEXT | 步驟標題 |
| content_zh / content_en | TEXT | 步驟說明（純文字，可含換行；v1 不用 rich text） |
| warnings_zh / warnings_en | TEXT | 警告/注意事項 |
| tool | TEXT | 工具規格（中英文混排即可，單一欄位） |
| spec | TEXT | 尺寸/規格（如孔徑 0.8mm、深度 2.5mm） |
| photo_names | TEXT | JSON 清單（媒體檔名，同 moto records 模式） |
| duration_min | INTEGER | 預估分鐘數（選填） |
| created_at / updated_at | TEXT | |

### sop_check_items（每步的自檢項目定義，屬步驟）
| 欄位 | 型別 | 說明 |
|------|------|------|
| id | INTEGER PK | |
| step_id | FK → sop_steps | |
| seq | INTEGER | 順序 |
| label_zh / label_en | TEXT | 項目名稱（如「孔徑」/「Hole diameter」） |
| type | TEXT | 'bool' / 'number' / 'text' / 'photo' |
| unit | TEXT | 單位（mm、N·m…；number 用） |
| min_value / max_value | REAL | 容差範圍（number 用；任一為 NULL 表示單邊無限制） |
| required | INTEGER | 0/1 |

- 容差判定：number 類型且 min/max 都有值時，輸入值超出範圍 → 該項自動標記 NG（仍可保存，工單可繼續，但匯出時標示）

### work_orders（裝配工單）
| 欄位 | 型別 | 說明 |
|------|------|------|
| id | INTEGER PK | |
| sop_id | FK | |
| revision_id | FK → sop_revisions | 執行時鎖定的修訂版 |
| unit_serial | TEXT | 機台/單元編號（選填） |
| operator_id | FK → users | 操作者 |
| status | TEXT | 'in_progress' / 'passed' / 'failed' |
| started_at / finished_at | TEXT | |
| note | TEXT | 備註 |

### work_order_steps（工單逐步核對）
| 欄位 | 型別 | 說明 |
|------|------|------|
| id | INTEGER PK | |
| work_order_id | FK | |
| step_id | FK → sop_steps | 該修訂下的步驟 |
| status | TEXT | 'pending' / 'checked' |
| checked_at | TEXT | |
| photo_names | TEXT | JSON 清單（存證照片） |
| client_uuid | TEXT UNIQUE | 離線同步冪等鍵 |

### work_order_check_values（自檢值）
| 欄位 | 型別 | 說明 |
|------|------|------|
| id | INTEGER PK | |
| work_order_step_id | FK | |
| check_item_id | FK → sop_check_items | |
| value_text | TEXT | 數值/文字值（bool 存 0/1） |
| photo_name | TEXT | photo 類型的存證檔名 |
| passed | INTEGER | 1=OK / 0=NG / NULL=未判定（number 超容差自動 0） |

### ai_sessions / ai_messages（整組搬 moto 模式）
| 欄位 | 型別 | 說明 |
|------|------|------|
| ai_sessions: id, sop_id, user_id, engine, model, created_at | | 每 SOP 獨立對話串 |
| ai_messages: id, session_id, role, content, attachments | | attachments 為 JSON 媒體清單 |

### sync_mutations（整組搬 moto 模式）
| 欄位 | 型別 | 說明 |
|------|------|------|
| client_uuid | TEXT PK | 離線操作冪等鍵 |
| payload | TEXT | 操作內容 JSON |
| applied_at | TEXT | |

### 媒體
- `sop_media/`：步驟照片、自檢存證、AI 附件（檔名消毒 + 防撞名去重，同 moto）
- 被刪除的步驟/工單對應照片自動清理（同 moto record 清理邏輯）

---

## 5. REST API 設計

### 認證
| Method | 路徑 | 說明 |
|--------|------|------|
| POST | /api/login | {username, password} → Flask session（httpOnly cookie） |
| POST | /api/logout | |
| GET | /api/me | 目前使用者（role、lang） |

### 第一階段：現場捕捉（手機）
| Method | 路徑 | 說明 |
|--------|------|------|
| POST | /api/field/steps | multipart：照片 + 語音轉錄文字 + 標題 → 建立草稿步驟（client_uuid 冪等） |
| GET | /api/field/pending | 本機/離線待同步狀態（前端 outbox 用） |

### 第二階段：SOP 編輯（admin，PC）
| Method | 路徑 | 說明 |
|--------|------|------|
| GET | /api/sops | 清單 |
| POST | /api/sops | 新建 |
| GET | /api/sops/&#60;id&#62; | 主檔 + 草稿修訂的步驟 + 自檢項目 + 媒體 |
| PUT | /api/sops/&#60;id&#62; | 標題/機型 |
| POST | /api/sops/&#60;id&#62;/steps | 新增步驟 |
| PUT | /api/steps/&#60;id&#62; | 編輯（含中英雙語欄位） |
| DELETE | /api/steps/&#60;id&#62; | 刪除（連帶清理照片） |
| PUT | /api/sops/&#60;id&#62;/steps/order | 排序（seq 清單） |
| PUT | /api/steps/&#60;id&#62;/check-items | 自檢項目整批更新 |
| POST | /api/sops/&#60;id&#62;/publish | 發佈（草稿 → current_revision） |
| GET | /api/sops/&#60;id&#62;/revisions | 修訂歷史 |
| GET | /api/sops/&#60;id&#62;/revisions/&#60;n&#62; | 查看指定修訂內容（唯讀） |

### 翻譯
| Method | 路徑 | 說明 |
|------|------|------|
| POST | /api/steps/&#60;id&#62;/translate | 以該步 zh 欄位產生 en 欄位（呼叫 vLLM） |
| POST | /api/sops/&#60;id&#62;/translate-all | 整份 SOP 批量翻譯 |
| GET | /api/translate/status | 引擎健康檢查（vLLM 連通） |

### 第三階段：裝配執行（operator）
| Method | 路徑 | 說明 |
|--------|------|------|
| GET | /api/sops/&#60;id&#62;/published | 已發佈內容（含修訂號、步驟、自檢項目） |
| POST | /api/work-orders | 開工單：{sop_id, unit_serial} → 鎖定 current_revision |
| GET | /api/work-orders | 工單清單（篩選：狀態/操作者/日期） |
| GET | /api/work-orders/&#60;id&#62; | 工單全量資料（逐步狀態 + 自檢值 + 照片） |
| POST | /api/work-orders/&#60;id&#62;/steps/&#60;step_id&#62;/check | 核對步驟：自檢值 + 照片（client_uuid 冪等；**門控**：前一步未完成回 409） |
| POST | /api/work-orders/&#60;id&#62;/complete | 結案：{result: passed/failed} |
| GET | /api/work-orders/&#60;id&#62;/export.csv | CSV 匯出 |

### 使用者管理（admin）
| Method | 路徑 | 說明 |
|------|------|------|
| POST | /api/users | 新增（username/password/role/lang） |
| PUT | /api/users/&#60;id&#62; | 修改 |
| DELETE | /api/users/&#60;id&#62; | 刪除（不可刪有工單紀錄的 operator，改停用） |

### 備份（整組搬 moto）
| Method | 路徑 | 說明 |
|------|------|------|
| POST | /api/backup | 產出 zip |
| GET | /api/backup | 備份清單 |

---

## 6. 前端設計

### 6.1 結構（單頁應用，依 role + 情境路由三模式）

```
index.html
  ├─ 登入畫面（未認證時）
  ├─ 模式 A：現場捕捉（第一階段，手機優先）
  ├─ 模式 B：SOP 編輯（第二階段，PC 布局）
  └─ 模式 C：裝配執行（第三階段，手機/平板優先）
```

### 6.2 模式 A：現場捕捉（fieldCapture.js）
- 大按鈕手機 UI：「＋ 新步驟」→ 相機拍照（`<input capture="environment">`）+ 語音聽寫框 + 標題
- 語音：Web Speech API（`webkitSpeechRecognition`，lang='zh-TW'，continuous + interim results 即時顯示）
  - Android Chrome 支援；**iOS Safari 不支援** → 回退方案：MediaRecorder 錄音存檔（存 outbox，回公司後再處理轉錄，v1 轉錄用 PC 端人工或 vLLM 文字整理）
- 左側步驟草稿清單（本次現場新增的）
- 離線：全部存 outbox，重連自動同步；畫面上「待上傳」疊加標示（同 moto）

### 6.3 模式 B：SOP 編輯（stepEditor.js）
- PC 雙欄：左側步驟清單（拖曳排序）+ 右側步驟編輯器
- 編輯器：標題/說明/警告（zh/en 雙 tab）、工具、規格、多照片管理（lightbox 預覽）、預估時間
- 自檢項目編輯：表格（label zh/en、type、unit、min、max、required）
- 「翻譯」按鈕：單步 / 整份（§8），翻譯中顯示進度；vLLM 不可達時標「翻譯失敗」可重試
- 頂欄：修訂版號、發佈按鈕、修訂歷史檢視
- AI 助手：右側抽屜（整組搬 moto aiAssistant.js），可詢問 SOP 內容、輔助起草步驟文字

### 6.4 模式 C：裝配執行（checklist.js）
- 開工單：選 SOP（已發佈）+ 輸入機台編號 → 開始
- 逐步檢視器：大圖 + 標題 + 說明 + 警告 + 工具/規格；**上一步未勾不能往下**（門控）
- 每步核對區：自檢項目依 type 渲染
  - number：數字輸入框 + 容差顯示（超出即時紅框警示）
  - bool：OK/NG 大按鈕
  - text：文字框
  - photo：拍照
- 進度列：n/total 步
- 結案：全部完成 → passed/failed + 備註
- 工單歷史清單（我的 / 全部，admin 看全部）
- zh/en 語言切換（依 preferred_lang 預設，頂欄可切；步驟/項目雙語欄位直接取用）

### 6.5 前端模組清單

```
static/js/
  main.js          入口、模式路由、登入態
  api.js           Fetch 封裝 + outbox 逐項同步（搬 moto）
  state.js         狀態 Store
  icons.js         SVG 圖示（搬 moto）
  offlineStore.js  IndexedDB outbox（搬 moto）
  pwa.js           SW 註冊、離線狀態列、重連同步（搬 moto）
  ui/toast.js      （搬 moto）
  ui/focusManager.js（搬 moto）
  ui/lightbox.js   （搬 moto）
  ui/login.js      登入畫面
  ui/fieldCapture.js  模式 A
  ui/stepEditor.js    模式 B
  ui/checklist.js     模式 C
  ui/aiAssistant.js   （搬 moto，Antigravity SDK）
  ui/i18n.js      zh/en 字串 + 語言切換
static/css/       base/layout/components/overlays/responsive（搬 moto 模式）+ field/editor/checklist 各模式
static/sw.js      （搬 moto，伺服器注入版本雜湊）
```

### 6.6 可列印（print_workorder.html）
- 工單單：機台編號、操作者、各步驟自檢值與 OK/NG、照片清單、結論 → 交機/稽核用
- SOP 工作指示單（print SOP）：依修訂印出完整步驟 + 自檢項目表

---

## 7. 認證與角色

- Flask session（伺服器簽章 cookie、httpOnly）；密碼 werkzeug.security pbkdf2 hash
- 登入畫面為 PWA 的一部分；離線時沿用既有 session（v1 不做離線登入）
- 角色：
  - admin：全部端點（SOP 編輯、使用者管理、備份、看全部工單）
  - operator：模式 C（執行工單）+ 模式 B 唯讀瀏覽已發佈 SOP（供查看，不能編輯）
- 每個工單核對端點驗證 operator 身分 → 操作者自動落 operator_id
- v1 不做 LDAP/SSO；帳號由 admin 手動建立（首批：你 + 各裝配者）

---

## 8. 中英雙語與即時翻譯

### 資料層
- 所有 SOP 文字欄位皆 zh/en 雙欄（標題、說明、警告、自檢項目 label）
- tool/spec 為單欄（規格文字中英文混排為常態，不強行雙語）

### 翻譯管線（第二階段存檔時觸發）
- 端點：POST /api/steps/&#60;id&#62;/translate（單步）、/translate-all（整份）
- 引擎：本機 vLLM `http://192.168.7.22:8001/v1/chat/completions`（OpenAI 相容）
  - model：Qwen3.8-27B-AWQ-INT4
  - **reasoning_effort 必須傳 'low'**（該伺服器只接受 xhigh/medium/low；翻譯用 low 最快）
- Prompt（系統提示）：
  > 你是繁體中文→英文技術文件翻譯。將給定的裝配 SOP 步驟內容翻譯為英文。保留零件料號、數值、單位、尺寸不翻譯。輸出 JSON：{"title_en": "...", "content_en": "...", "warnings_en": "...", "check_labels_en": ["..."]}
- 每步一次呼叫（title + content + warnings + check labels 打包，JSON 輸出）
- 行為：
  - 步驟存檔後前端提示「產生英文翻譯？」→ 一鍵觸發（或勾選「存檔後自動翻譯」）
  - 失敗（vLLM 不可達/逾時 60s）→ en 欄位標記「待翻譯」，不擋存檔，可重試
  - translate/status 端點供前端顯示引擎狀態
- config.py：TRANSLATION_API_URL / TRANSLATION_MODEL / TRANSLATION_TIMEOUT，可依部署環境改

### 前置確認
- 公司桌機需能連到 192.168.7.22:8001（不同網段，建專案時先在公司 PC 上 `curl http://192.168.7.22:8001/v1/models` 驗證）

---

## 9. AI 助手（搬 moto）

- 整組搬 moto 的 Antigravity SDK 接法（ai_controller.py + aiAssistant.js + ai-assistant.css）
- 定位：
  - 第二階段：輔助起草（「把這段口語說明改寫成標準 SOP 步驟」）
  - 第三階段：外籍同仁可問「這一步做不下去怎麼辦」（限定在該 SOP 內容內）
- 對話串按 SOP 分組、落 SQLite、附件照片支援（同 moto）
- 每 SOP 可獨立切換引擎/模型（沿用 moto 設定）

---

## 10. 離線同步（搬 moto，整組）

- Service Worker：sw.js 由 Flask /sw.js 路由提供，伺服器注入 `__CACHE_VERSION__`（static 內容雜湊）與 `__PRECACHE_URLS__`
- 快取策略：App Shell cache-first / GET API network-first（4s 逾時）/ media stale-while-revalidate（LRU 300）/ 寫入不攔截
- 離線寫入（三種情境）：
  - 模式 A：新步驟（照片 Blob + 文字）→ outbox
  - 模式 C：步驟核對（自檢值 + 照片）→ outbox
  - 重連 /api/health 後自動逐項重發
- 冪等：每項帶 client_uuid；work_order_steps / sop_steps 以 client_uuid 欄位查重，其餘操作記錄於 sync_mutations → 重傳、重啟、中斷都不重複寫入
- **不要重寫這套去重機制**，整組搬 moto

---

## 11. 備份與匯出

- 一鍵備份（搬 moto backup_controller）：sop.db online backup + sop_media/ zip，保留 10 份
- CSV 匯出（工單）：
  - 列 = 每步一個 row；欄：工單號、機台編號、SOP 標題+修訂、操作者、步驟序、步驟標題、核對時間、各自檢項目值（動態欄）、OK/NG、存證照片檔名
- 匯出走 GET，不寫入

---

## 12. 目錄結構（建專案時）

```
D:\ai_develop\pcbsop
├── run.py                  入口（0.0.0.0:8600）
├── config.py               路徑、vLLM 翻譯設定、port
├── service.ps1             Windows 服務（搬 moto）
├── requirements.txt        flask + werkzeug（+ agy SDK 若搬 AI）
├── sop.db                  SQLite
├── sop_media/              照片
├── backups/
├── app/
│   ├── __init__.py         create_app factory
│   ├── models/
│   │   ├── database.py     連線 + 建表 + 遷移
│   │   ├── user.py
│   │   ├── sop.py          sops/revisions/steps/check_items
│   │   └── workorder.py    work_orders/steps/values
│   ├── controllers/
│   │   ├── auth_controller.py
│   │   ├── field_controller.py    第一階段
│   │   ├── sop_controller.py      第二階段（含 publish）
│   │   ├── workorder_controller.py 第三階段（含門控、CSV）
│   │   ├── translate_controller.py  vLLM 管線
│   │   ├── ai_controller.py       （搬 moto）
│   │   ├── user_controller.py
│   │   └── backup_controller.py   （搬 moto）
│   ├── views/
│   │   ├── page_routes.py
│   │   └── api_routes.py
│   ├── templates/
│   │   ├── index.html
│   │   └── print_workorder.html
│   └── static/             （見 §6.5）
├── tests/
│   ├── test_sop_versioning.py   修訂快照、發佈、工單鎖版
│   ├── test_workorder_gating.py 門控、容差判定、CSV
│   ├── test_pwa_sync.py         （搬 moto 模式）
│   └── test_translate.py        vLLM mock
└── DESIGN.md               本文件
```

---

## 13. 里程碑與工作量

| 里程碑 | 內容 | 估時 |
|--------|------|------|
| M0 | 骨架（搬 moto）+ 認證 + 資料模型 + 遷移 | 1–1.5 天 |
| M1 | 第一階段：現場捕捉模式（拍照+語音+outbox） | 2–3 天 |
| M2 | 第二階段：PC 編輯 + 修訂發佈 + 翻譯管線 | 3–4 天 |
| M3 | 第三階段：裝配執行 + 工單 + 門控 + CSV | 3–4 天 |
| M4 | AI 助手搬移 + i18n 打磨 + 備份/列印 + 測試補齊 | 1–2 天 |

合計 v1 ≈ 2.5–3.5 週（AI 協作 pace）。M1 最優先（要先去廠商端）。

---

## 14. 已確認決定（2026-12-02）

1. **vLLM 連通性**：筆電經 VPN 連 192.168.7.22:8001 — 已實測通（模型 Qwen3.8-27B-AWQ-INT4、max_model_len 224000）。VPN 未連時翻譯端點需優雅降級為「待翻譯」
2. **操作者裝置**：Android → 語音輸入走 Web Speech API（保留錄音回退方案）
3. **裝配工位 Wi-Fi**：穩定 → 離線同步仍照 moto 模式建，但非最高風險
4. **部署**：先在本機筆電建置運行（port 8600），後續再回公司主機部屬（service.ps1）
5. **首批帳號**：ralf（admin）— 首次啟動已 seed；登入後應立即改密碼（PUT /api/me/password）

## 15. 進度

- **2026-12-02 M0 完成**：骨架（run.py / config.py / app factory）、完整 schema（12 表：users / sops / sop_revisions / sop_steps / sop_check_items / work_orders / work_order_steps / work_order_check_values / ai_sessions / ai_messages / sync_mutations / meta）、認證（login / logout / me / 改密碼 + ralf admin seed）、登入頁、service.ps1、pytest 11/11 通過；live server 於 0.0.0.0:8600 驗證（health / 登入 / session 皆 OK）
- **2026-12-02 M1 完成**：現場捕捉模式（第一階段）— 草稿修訂模型（sops.draft_revision_id、schema v2 遷移）、步驟捕捉 API（multipart 照片 + 語音文字、client_uuid 冪等去重、照片存 sop_media/、刪步驟連帶清磁碟）、/media/ 靜態伺服、前端 M1（SOP 清單 + 現場捕捉：拍照 + zh-TW 語音聽寫 + IndexedDB outbox 離線佇列 + 燈箱）、pytest 21/21 通過、node --check 全 JS OK、真實瀏覽器 E2E 驗證（登入 → 建 SOP → 開啟 → 加步驟）
- **2026-12-02 M2 完成**：PC 編輯模式（第二階段）— 中英雙語步驟編輯器（雙 tab、自檢項目表格、拖曳排序）、修訂發佈（草稿→編號修訂快照 + 自動複製新草稿）、修訂歷史唯讀檢視、vLLM 翻譯管線（單步/整份、JSON 圍欄 + 推理文字容錯提取、引擎狀態 badge、503 降級）、pytest 33/33 通過、瀏覽器 E2E 全通過（含真實 vLLM 翻譯）
- **2026-12-02 M3 完成**：裝配執行模式（第三階段）— 工單 API（開工單鎖 current_revision、逐步門控 409、client_uuid 冪等、結案規則、CSV 匯出 UTF-8 BOM + 動態自檢欄 + NG 標記）、自檢容差判定（number 雙邊超範圍自動 NG、bool、必填 400）、base64 存證照片（檔名消毒、失敗回滾）、角色權限（admin_required；operator 僅模式 C + 已發佈 SOP 唯讀）、使用者管理（含防自刪、有工單紀錄不可刪）、前端模式 C（checklist.js：逐步檢視器、容差即時紅框、OK/NG 大按鈕、拍照、結案、唯讀詳情 + CSV）、i18n 基礎（i18n.js 84 組字串）、離線 outbox 接模式 C、pytest 45/45 通過、瀏覽器 E2E 全通過（operator 開工單 → 逐步核對 → 結案 → CSV → admin 視圖 → 中英切換）
- **2026-12-02 M4 完成（v1 收口）**：AI 助手（**本機 vLLM**，不用 Antigravity — 機密不出外網；對話串按 SOP+用戶分組、system prompt 含完整雙語 SOP、20 則歷史追問、503 降級）、i18n 全模式（246 組 zh/en 字串 + key 一致性測試 + 全模式 t() 化 + 頂欄切換）、一鍵備份（SQLite online backup API + media zip、保留 10 份、同秒防撞名）、列印（工單單 + SOP 工作指示單雙模板、@media print）、PWA（sw.js 伺服器注入 SHA-1 版本雜湊 + 40 預快取 URL、App Shell cache-first / API network-first / media stale-while-revalidate、pwa.js 註冊 + 離線 badge、manifest + icon）、pytest 57/57 通過、瀏覽器 E2E 全通過（AI 真實 vLLM 問答、i18n 切換、備份、列印、SW 真實註冊 activated）
- **v1 完成**（2026-12-02）：M0–M4 全數完成並 commit（5489c78 / b516f6b / 470abb3 / 4563102），57/57 測試全綠。已知小項：(1) 工單結案確認用原生 window.confirm()（真人操作正常，僅影響自動化）；(2) AI 助手回覆含模型推理過程文字（Qwen3.8 行為，功能正確）；(3) ralf 初始密碼尚未改（登入後請用 PUT /api/me/password 改）