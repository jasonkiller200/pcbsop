# PCB 鑽孔機裝配 SOP 系統 — 最終狀態（2026-12-02 夜）

## 關機狀態
**關機未能執行**：`shutdown` 在 agent 的硬封鎖清單上（任何模式、含 cron 都無法執行，安全底線不可繞過）。機器會維持開機（AC 待機已設永不），**請你早上自己執行關機**（或直接繼續使用——server 還在 8600 跑著）。
後備 cron（01:56）已移除（其關機目的不可能由 agent 達成）。

## 里程碑
| 里程碑 | 內容 | Commit | 狀態 |
|--------|------|--------|------|
| M0+M1 | 骨架 + 現場捕捉（拍照+語音+outbox） | 5489c78 | ✅ |
| M2 | PC 編輯 + 修訂發佈 + vLLM 翻譯管線 | b516f6b | ✅ |
| M3 | 裝配執行（工單、門控、容差、CSV、角色權限、模式 C） | 470abb3 | ✅ |
| M4 | AI 助手（vLLM）、i18n 全模式、備份、列印、PWA | 4563102 | ✅ |

## 驗證結果
- **pytest 57/57 全綠**（M0 11 + M1 10 + M2 12 + M3 12 + M4 12）
- **node --check 全 15 支 JS 通過**
- **i18n key 檢查**：246 組 zh/en 完全一致；244 個前端引用 key 全部存在
- **瀏覽器 E2E 全通過**（真實操作，非 mock）：
  - 翻譯：真實 vLLM（「安裝主軸軸承」→「Install the Spindle Bearing」，含警告/自檢 label）
  - 發佈 v1、修訂歷史唯讀檢視、整份翻譯 2 成功 0 失敗
  - operator 開工單（鎖 v1）→ 門控（跳步 409）→ 容差即時紅框（0.9 超差 / 0.81 正常）→ NG 記錄 → 結案通過
  - CSV（UTF-8 BOM、動態自檢欄、NG 標記）
  - AI 助手：真實 vLLM 問答（「第一步要用什麼工具？」→ M4 內六角扳手、12 N·m）
  - i18n 中英切換（模式 B + C）、備份 ×2、列印工單單/SOP 單、PWA Service Worker 真實註冊（activated）

## 已知小項（不影響使用）
1. 工單結案確認用原生 `window.confirm()`——真人操作正常，只有自動化（CDP）會被卡
2. AI 助手回覆含模型推理過程文字（Qwen3.8 在 reasoning_effort=low 仍會把思考放進 content；答案正確）
3. **ralf 初始密碼尚未改**——首次登入後請用介面或 `PUT /api/me/password` 修改

## ⚠️ 待你早上處理：測試資料未清理
DB 刪除操作需要互動批准，你睡覺時被安全門擋下（不重試）。殘留的測試資料：
- 1 支 SOP：「M2 E2E 主測試 SOP」（v1 已發佈 + 草稿、2 步驟、2 個自檢項目）
- 1 張工單：#1（WO-001、通過、操作員 op1）
- 1 個帳號：`op1`（operator、測試操作員）
- 對應的 AI 對話串
- `sop_media/_pw.txt`（暫存檔）
- `backups/` 有 2 份備份 zip（**這是正常備份功能產出的，保留無妨**）

清理方式（你醒後跟我說一聲「清理測試資料」即可，或自己執行）：
```
cd D:\ai_develop\pcbsop
.venv\Scripts\python.exe -c "import sqlite3,config; con=sqlite3.connect(config.DB_PATH); con.execute('PRAGMA foreign_keys=ON'); con.execute(\"DELETE FROM sops WHERE title_zh LIKE 'M2 E2E%'\"); con.execute(\"DELETE FROM users WHERE username='op1'\"); con.commit(); print('done')"
```
（工單/AI 串會隨外鍵聯動刪除；op1 的工單已先被刪所以可以刪帳號）

## 如何啟動
```
cd D:\ai_develop\pcbsop
.venv\Scripts\python.exe run.py        # 本機：http://127.0.0.1:8600
# 公司桌機部屬：service.ps1 install（開機自啟、無視窗、server.log）
```
- LAN：http://192.168.50.171:8600（筆電）；公司桌機 IP 依該機設定
- 帳號：`ralf`（admin），初始密碼在 `config.py` 的 `DEFAULT_ADMIN_PASSWORD`
- 手機 PWA：連同一 Wi-Fi，瀏覽器開上述地址，加到主畫面（Android）
- 離線：模式 C 步驟核對會存手機 outbox，重連自動同步（client_uuid 去重）

## 翻譯引擎
- vLLM：192.168.7.22:8001，model 全名 `/home/jason/models/Qwen3.8-27B-AWQ-INT4`
- 筆電需連 Check Point VPN 才連得到；VPN 未連時翻譯/AI 降級（503、不擋存檔）
- 設定在 `config.py`（可覆寫：PCB_SOP_LLM_URL / PCB_SOP_LLM_MODEL）

## 下一步（v2 候選）
- 公司桌機部屬（service.ps1 + 改 config 的 vLLM 地址）
- iOS 語音回退（MediaRecorder 錄音 → 回公司人工/vLLM 轉錄）
- AI 助手回覆剝離推理過程（可用更嚴的 system prompt 或換非思考模型）
- 工單結案確認改應用內 modal（取代 window.confirm）