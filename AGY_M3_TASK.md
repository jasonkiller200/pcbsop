# M3 任務：裝配執行模式（第三階段）— 工單、門控、自檢、CSV

專案：D:\ai_develop\pcbsop（Flask MVC，port 8600，沿用 moto 慣例）
規格：DESIGN.md §4（work_orders 三表）、§5（第三階段 API）、§6.4（模式 C）、§6.6、§7（角色）、§10（離線）、§11（CSV）
目前狀態：M0+M1+M2 已完成並 commit（git log 可查）。33 個 pytest 全綠。
**DB 內已有一筆已發佈測試 SOP「M2 E2E 主測試 SOP」（v1、2 步驟，步驟 1 有 2 個自檢項目）**——E2E 直接用它，不要刪除、不要動它。

## 一、後端

### 1. app/models/workorder.py（新檔）
- work_orders / work_order_steps / work_order_check_values 三表操作
- create_work_order(sop_id, operator_id, unit_serial)：
  - SOP 必須已發佈（current_revision > 0），否則 400
  - **鎖定 current_revision**（工單執行中不受後續修訂影響）
  - 開工單時把該修訂所有步驟複製到 work_order_steps（status='pending'，按 seq 順序）
  - started_at = now；operator_id = 當前登入者
- check_step(work_order_id, step_id, values, photos, client_uuid)：
  - **門控**：該步驟 seq 前若有任何 work_order_step 未 checked → 回 (None, 409, '前一步未完成')
  - 冪等：work_order_steps.client_uuid 已存在 → 回既有結果（200，不重寫）
  - 自檢值判定（work_order_check_values）：
    - 必填項目（required=1）值為空/缺失 → 400 '缺少必填自檢值'
    - type=number 且 min/max 皆有值：值超出範圍 → passed=0（NG，值仍存）；在範圍內 → passed=1
    - type=bool：value_text '1' → passed=1、'0' → passed=0
    - type=text / number 單邊無限制 / photo：passed=NULL（不判定）
  - 步驟標記 checked（checked_at=now）、存存證照片檔名（photo_names JSON）
- complete_work_order(work_order_id, result, note)：
  - result='passed' 時所有步驟必須已 checked（否則 409）；'failed' 可提前結案
  - 已結案再結案 → 409；set status + finished_at + note
- get_work_order_detail / list_work_orders（operator 只看自己的；admin 全部；可 ?status= 篩選）
- 照片檔名消毒（同 M1 sanitize：只留安全字元）；照片寫 sop_media/

### 2. app/controllers/workorder_controller.py（新檔，blueprint 掛 /api）
| Method | 路徑 | 說明 |
|--------|------|------|
| GET | /api/sops/<id>/published | 未發佈 404；回修訂號 + 步驟 + 自檢項目 + 媒體（operator 可用） |
| POST | /api/work-orders | {sop_id, unit_serial} → 開工單（operator 或 admin） |
| GET | /api/work-orders | 清單（operator 僅自己的）+ ?status= |
| GET | /api/work-orders/<id> | 全量（逐步狀態 + 自檢值 + 照片）；owner 或 admin |
| POST | /api/work-orders/<id>/steps/<step_id>/check | JSON：{values: [{check_item_id, value_text}], photos: [{name, data_base64}], client_uuid}；**multipart 不要用**（離線 outbox 重發要同一個 JSON body）；照片 base64 解碼寫磁碟；門控 409 / 必填 400 / 冪等 200 |
| POST | /api/work-orders/<id>/complete | {result: 'passed'\|'failed', note} |
| GET | /api/work-orders/<id>/export.csv | CSV 匯出（UTF-8 **帶 BOM**，Excel 中文用） |

CSV 格式（DESIGN §11）：列 = 每步一行。欄位：
工單號, 機台編號, SOP標題, 修訂版, 操作者, 步驟序, 步驟標題, 核對時間, [每個自檢項目一欄：「項目名:值」，NG 的加「(NG)」], 結論, 備註
（自檢欄是動態的：取該修訂的 sop_check_items；同一欄位值格式「孔徑: 0.8mm (NG)」）

### 3. 角色權限（重要：補 M1/M2 的洞）
- 裝飾器 admin_required（放 app/ 某處，例如 auth_controller 或新檔 app/decorators.py）：非 admin → 403
- **admin 專用**（加裝飾器）：POST /api/field/steps、POST /api/sops、PUT /api/sops/<id>、POST steps、PUT/DELETE /api/steps/<id>、order、check-items、publish、translate 兩端點、revisions
- **operator 可用**：login/logout/me、GET /api/sops（清單只回已發佈的 SOP）、GET /api/sops/<id>/published、work-orders 系列（僅自己的）、GET /media/、/api/health
- operator 打 admin 端點 → 403；operator 的 GET /api/sops/<id>（草稿詳情）→ 404

### 4. 使用者管理（admin）
| Method | 路徑 | 說明 |
|--------|------|------|
| POST | /api/users | {username, password, display_name, role, preferred_lang}；admin 專用；username 重複 409；密碼 pbkdf2 |
| PUT | /api/users/<id> | 改 display_name/role/preferred_lang/密碼（可選） |
| DELETE | /api/users/<id> | 該用戶有工單紀錄 → 409（回 409 訊息「有工單紀錄，不可刪除」） |
（user_controller.py 新檔；models/user.py 補 create/update/list）

## 二、前端模式 C（app/static/js/ui/checklist.js 新檔 + app/static/css/checklist.css 新檔）

### 路由（main.js）
- operator 登入後 → 模式 C（裝配執行）畫面
- admin → 頂欄多一個「裝配執行」入口（切到模式 C）；模式 A/B 維持
- 模式 C 畫面結構：
  - 頂欄：標題「裝配執行」+ 語言切換（中/EN 兩按鈕）+ 使用者
  - 主區：「我的工單」清單（狀態 badge：進行中/通過/不合格）+「開工單」按鈕
  - 開工單：選已發佈 SOP（下拉）+ 機台編號輸入 → 開始 → 進步驟執行視圖
  - 步驟執行視圖：
    - 進度列：第 n/total 步 + 進度條
    - 步驟卡：第一張照片（大圖，可點燈箱）、標題、說明、⚠警告（醒目色塊）、工具/規格 chip
    - 核對區：自檢項目依 type 渲染——
      - number：數字輸入 + 容差提示（min–max unit），**超出即時紅框**（input 事件即時判定）
      - bool：「OK」/「NG」兩顆大按鈕
      - text：文字框
      - photo：「拍照存證」（input capture=environment，base64 送 check）
    - 「完成本步」按鈕（必填未完成時禁用）→ POST check → 下一步解鎖（上一步未完成不能進：UI 鎖定 + API 409 雙重）
    - 最後一步完成 → 結案區：「通過」/「不合格」大按鈕 + 備註框 → POST complete
  - 工單清單點「進行中/已結案」→ 工單詳情（唯讀：逐步自檢值、NG 紅字、照片、結論、機台編號、操作者、時間）+ 頂部「下載 CSV」按鈕（GET export.csv）
- 語言切換：
  - static/js/ui/i18n.js（新檔）：`I18N = { zh: {...}, en: {...} }`、`t(key)`、`setLang(lang)`（存 localStorage + dispatch 事件）
  - 模式 C 的 UI 字串全走 t()；**SOP 內容取欄**：lang=zh 用 *_zh、lang=en 用 *_en（en 空時 fallback zh）
  - 預設語言 = 用戶 preferred_lang（/api/me 回傳）
  - 模式 A/B 這輪不用改（M4 再打磨）
- 離線：模式 C 的 check 失敗（fetch 掛）→ 存 outbox（client_uuid），重連自動重發（沿用 offlineStore.js + api.js 既有機制；check 是純 JSON 所以好重發）

## 三、測試（tests/test_workorder.py 新檔，tmp_path 臨時 DB）
1. published：未發佈 404；已發佈回正確修訂/步驟/自檢項目
2. 開工單：鎖定修訂（開工單後再發佈 v2，工單仍用 v1 的步驟）；未發佈 SOP 400
3. 門控：跳過步驟 1 直接核對步驟 2 → 409；順序核對 200
4. 必填缺失 → 400
5. 容差：number 超上/下限 → passed=0、在範圍 → passed=1
6. bool：'1'→OK / '0'→NG
7. 照片：base64 → 磁碟存在、檔名消毒、photo_names 記錄
8. client_uuid 冪等：同 check 重發 → 不重複寫、回 200
9. 結案：未全核對就 passed → 409；failed 可提前；已結案再結案 409
10. CSV：row 數 = 步驟數、含 BOM、NG 標記、動態自檢欄
11. 角色：operator 看不到別人的工單；operator 打 POST /api/sops → 403；admin 看全部
12. 使用者管理：建 operator（含重複 409）、有工單的 operator 不可刪 409
13. 既有 33 測試全數維持通過

## 四、驗收（我來做，你先別管）
- 建 operator 帳號（API）→ 瀏覽器登入 operator → 模式 C
- 開工單（用已發佈的「M2 E2E 主測試 SOP」+ 機台「WO-001」）→ 逐步核對（bool + number 容差）→ 結案 passed
- CSV 下載檢查內容
- admin 登入 → 工單清單/詳情/CSV
- 語言切換 zh→en：步驟內容切英文（v1 步驟 1 有 en、步驟 2 無 en → fallback zh）

## 五、約束
- 不要 git commit（我來提交）
- 不要啟動/停止 8600 server
- 不要改 DESIGN.md
- 保持既有程式風格（urllib、無 requests 依賴、中文註解、短命 DB 連線）
- 完成後回報：新增/修改檔案、pytest 結果（全數，不只新測試）、node --check 結果、偏離設計之處