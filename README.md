# PCB 鑽孔機裝配 SOP 系統

給達航科技鑽孔機代工使用的「裝配 SOP 建立、編輯、執行與記錄」Web 系統，採用 **Flask 3 MVC + 原生 HTML5 / CSS3 / 模組化 ES6 JavaScript** 架構（沿用 [moto](../moto) 家庭車保系統的模式）。桌機/筆電以區域網路啟動 Flask Server（port `8600`），工廠與現場用手機、平板、桌機瀏覽器連入即可使用。

完全零外部 CDN 依賴，所有樣式與圖示皆內建於本機；資料全部落在本機 SQLite 與本機資料夾，**SOP 為代工機密、不出外網**——唯一的外部呼叫是公司內網的 vLLM 翻譯/AI 引擎（`192.168.7.22:8001`）。

### 快速連線網址對照（`DESKTOP-EFQE3RP`）

| 連線情境 | 網址 | 轉發目標 / 備註 |
| :--- | :--- | :--- |
| **手機 / 外網 Tailscale（推薦，可裝 PWA）** | **`https://desktop-efqe3rp.tail9889a7.ts.net:8443`** | **本專案 `pcbsop`（`127.0.0.1:8600`）— 務必加上 `:8443`** |
| 本機瀏覽器 | `http://localhost:8600` | 本機直連（waitress 純 HTTP） |
| 同一 Wi-Fi / 區網裝置 | `http://<主機 LAN IP>:8600` | 區網直連（純 HTTP 無法安裝 PWA） |
| *(參考) 同主機另一系統 `moto`* | `https://desktop-efqe3rp.tail9889a7.ts.net` | *預設 `:443` 指向 `127.0.0.1:8599`（非本專案）* |

---

## 功能列表（三階段工作流）

單一頁面上依「角色 + 情境」路由三種模式：

- **模式 A：現場捕捉（第一階段，手機優先）**
  - 大按鈕手機 UI：拍照（`capture="environment"`）+ zh-TW 語音聽寫 + 標題，快速建立 SOP 草稿步驟。
  - 語音走 Web Speech API（Android Chrome 支援；iOS Safari 不支援 → MediaRecorder 錄音回退，回公司後再轉錄）。
  - 離線可操作：全部先存手機 IndexedDB outbox，重連自動同步。

- **模式 B：SOP 編輯（第二階段，PC 布局）**
  - 中英雙語步驟編輯器（雙 tab：標題/說明/警告 zh/en、工具、規格、多照片燈箱、預估時間）。
  - 自檢項目表格（label zh/en、type：bool/number/text/photo、unit、min/max 容差、required）。
  - 拖曳排序、**修訂快照版本管理**（草稿編輯 → 發佈為編號修訂；工單永遠鎖定某個修訂，稽核可還原）。
  - vLLM 即時翻譯：單步 / 整份 SOP，失敗標「待翻譯」不擋存檔。
  - 修訂歷史唯讀檢視；AI 助手（右側抽屜，限定該 SOP 內容範圍問答）。

- **模式 C：裝配執行（第三階段，手機/平板優先）**
  - 開工單：選已發佈 SOP + 機台編號 → 鎖定當前修訂版。
  - 逐步檢視器：**上一步未勾不能往下**（門控，跳步回 409）。
  - 每步自檢核對：number（容差超出即時紅框、自動 NG）/ bool（OK/NG 大按鈕）/ text / photo（拍照存證）。
  - 結案（passed/failed + 備註）、工單歷史（operator 看自己的、admin 看全部）、**CSV 匯出**（UTF-8 BOM、動態自檢欄、NG 標記）。
  - zh/en 介面切換（依帳號 `preferred_lang` 預設，頂欄可切）。

- **中英雙語與 vLLM 翻譯**：所有 SOP 文字欄位 zh/en 雙欄，存檔後一鍵產生英文（Qwen3.8-27B-AWQ-INT4，`reasoning_effort=low`）。
- **AI 助手（本機 vLLM）**：按 SOP + 用戶分組對話串，system prompt 含完整雙語 SOP 內容；20 則歷史追問；VPN 斷線 503 降級。機密不出外網（不接外部 SDK）。
- **PWA（手機可安裝為獨立 App）+ 離線優先 + 深淺雙主題**：Service Worker 快取 App Shell、IndexedDB outbox 離線佇列、`client_uuid` 冪等去重；頂欄「安裝 App」按鈕（`beforeinstallprompt`）與**深色／淺色模式切換**；離線 badge、重連自動同步。
- **一鍵備份與還原**：頂欄「備份」按鈕，SQLite online backup + 照片 zip，保留最近 10 份（`backups/`）。
- **可列印**：工單單（自檢值、OK/NG、照片清單、結論）+ SOP 工作指示單（依修訂印完整步驟），交機/稽核用。
- **角色權限**：admin（全部）/ operator（模式 C + 已發佈 SOP 唯讀）；帳號由 admin 手動建立。

---

## 執行方式（含開機自動啟動背景服務）

需求：Windows、Python 3.11+（`.venv`）。

### 方式一：Windows 開機自動啟動背景服務（推薦，無視窗常駐）

專案內建 `service.ps1`（pythonw 背景執行 + 15 秒 watchdog 自動重啟 + `server.log`）：

```powershell
cd D:\ai_develop\pcbsop

# 註冊登入自動啟動，並立即在背景啟動
powershell -ExecutionPolicy Bypass -File .\service.ps1 install

# 查看狀態、PID 與最新日誌
powershell -ExecutionPolicy Bypass -File .\service.ps1 status

# 重新啟動 / 停止 / 取消自啟
powershell -ExecutionPolicy Bypass -File .\service.ps1 restart
powershell -ExecutionPolicy Bypass -File .\service.ps1 stop
powershell -ExecutionPolicy Bypass -File .\service.ps1 uninstall
```

- **啟動排序**：`service.ps1` 預設先等待 `8599`（moto）listen 之後再啟動 8600（`$WaitForPort = 8599`，逾時 120 秒後照啟動）。公司桌機若無 moto，把該值改為 `0` 即可。
- 注意：含中文的 `.ps1` 必須存成 **UTF-8 with BOM**（PowerShell 5.1 會把無 BOM 的 UTF-8 當成 CP950 誤讀，曾導致 Run key 值變空、watchdog 起不來）。

### 方式二：手動前景啟動（開發除錯用）

```powershell
cd D:\ai_develop\pcbsop
uv pip install -r requirements.txt        # 或 .venv\Scripts\pip install -r requirements.txt
.venv\Scripts\python.exe run.py           # 綁定 0.0.0.0:8600（waitress 純 HTTP）
```

- 本機瀏覽器：`http://localhost:8600`
- 同一 Wi-Fi/LAN 的手機/平板：`http://<桌機或筆電 IP>:8600`

### 手機遠端存取（Tailscale Serve，免裝憑證）

手機不在同一 LAN（例如 4G/5G 或別家 Wi-Fi）時，用 **Tailscale Serve** 反向代理——Tailscale 自動簽發受信任憑證，手機完全不用裝任何 CA：

```powershell
# 主機 DESKTOP-EFQE3RP（Tailscale 已登入）：
tailscale serve --bg --https=8443 http://127.0.0.1:8600
# 檢查目前轉發狀態：tailscale serve status
# 關閉：tailscale serve --https=8443 off
```

> **注意 Port 區分**：同主機預設 `:443`（不帶 Port 的 `https://desktop-efqe3rp.tail9889a7.ts.net`）是給 `moto`（`8599`）使用；連入本系統請務必加 **`:8443`**：
> **`https://desktop-efqe3rp.tail9889a7.ts.net:8443`**

- **安裝 PWA**：手機開啟 Tailscale 並以瀏覽器連入上述 `:8443` 網址（無 SSL 警告），登入後點頂欄「安裝 App」，或 Chrome `⋮` →「加到主畫面」→「安裝」（iOS Safari：分享 →「加入主畫面」）。
- 純 LAN 的 `http://` 可用但不能安裝 PWA（Service Worker 需要安全上下文）；要安裝就走 Tailscale Serve。

> 備註：`run.py` 是 **waitress 純 HTTP**。手機 HTTPS 由 Tailscale Serve 終端 TLS，Flask 端不需要憑證。若日後要讓「非 Tailscale 的裝置」也能 https 安裝 PWA，可用 mkcert 自簽（CA 需裝進各裝置信任根；`openssl req -x509` 裸 CA 缺 keyUsage 會被嚴格驗證器拒掉）。

---

## 帳號

- 首次啟動自動 seed：`ralf`（admin），初始密碼在 `config.py` 的 `DEFAULT_ADMIN_PASSWORD`（可用環境變數 `PCB_SOP_ADMIN_PASSWORD` 覆蓋）。**登入後請立即改密碼**（介面或 `PUT /api/me/password`）。
- operator 帳號由 admin 在系統內建立（username/password/role/語言偏好）。

---

## 資料存放與備份

| 位置 | 內容 |
|------|------|
| `sop.db` | SQLite（users / sops / sop_revisions / sop_steps / sop_check_items / work_orders / work_order_steps / work_order_check_values / ai_sessions / ai_messages / sync_mutations / meta，共 12 表；啟動自動遷移） |
| `sop_media/` | 步驟照片、自檢存證、AI 附件（檔名消毒 + 防撞名去重；刪除步驟/工單連帶清檔） |
| `backups/` | 一鍵備份 zip（自動保留最近 10 份） |
| `certs/` | （選用）mkcert 憑證，已 gitignore |

備份：頂欄「備份」按鈕產出 zip。還原：以備份包內的 `sop.db` 與 `sop_media/` 覆蓋專案根目錄同名檔案後重啟服務。

---

## 翻譯 / AI 引擎（本機 vLLM）

- 引擎：`http://192.168.7.22:8001/v1/chat/completions`（OpenAI 相容），model `/home/jason/models/Qwen3.8-27B-AWQ-INT4`，`reasoning_effort=low`（該伺服器只接受 xhigh/medium/low）。
- **筆電端需連 Check Point VPN 才連得到**；VPN 未連時翻譯/AI 端點回 503 降級（不擋存檔、不擋工單）。回公司主機部屬後為 LAN 直連。
- 可覆寫 env：`PCB_SOP_LLM_URL` / `PCB_SOP_LLM_MODEL`。
- 注意：該模型會把推理過程混進回覆、且 JSON 輸出可能帶围栏/推理文字——翻譯/AI 端點已內建容錯提取（fence → 直接 parse → 掃 `{`），改動 prompt 時保留這層。

---

## 測試

內建 pytest（`tmp_path` 臨時 DB 與 media，不碰正式資料），目前 **57 支全綠**：

```powershell
.venv\Scripts\python.exe -m pytest
```

| 檔案 | 涵蓋 |
|------|------|
| `test_auth.py` | 登入/登出/角色/改密碼/防自刪 |
| `test_db.py` | schema 遷移、連線 |
| `test_sop.py` / `test_sop_edit.py` | 草稿修訂、修訂快照、發佈、工單鎖版、排序、自檢項目、vLLM 翻譯（JSON 容錯提取、503 降級） |
| `test_workorder.py` | 門控（409）、容差自動 NG、結案規則、CSV、角色權限 |
| `test_ai.py` | AI 對話串（vLLM mock） |
| `test_backup.py` | 備份 zip、保留 10 份 |
| `test_i18n.py` | 276 組 zh/en key 一致性 |
| `test_pwa.py` | manifest（192/512/maskable PNG）、sw.js、health |
| `test_print_routes.py` | 工單單/SOP 單列印路由 |

---

## 文件

- [`DESIGN.md`](DESIGN.md) — 完整設計文件：三階段工作流、資料模型（12 表）、REST API、前端設計、離線同步、里程碑
- [`FINAL_STATUS.md`](FINAL_STATUS.md) — v1 完成狀態、E2E 驗證結果、Tailscale Serve + PWA 安裝說明、已知小項
- `AGY_M2_TASK.md` / `AGY_M3_TASK.md` / `AGY_M4_TASK.md` — 里程碑任務檔（背景 coding agent 委派用）
- `tools/make_pwa_icons.py` — PWA 圖示產生腳本（PIL 繪製 192/512/maskable/apple-touch，改畫布即可換圖）