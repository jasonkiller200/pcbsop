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

## ✅ 測試資料已清理（2026-12-03 晨）
用 `cleanup_test_data.py`（腳本保留在 repo，冪等可重跑）清理：
刪除 2 支測試 SOP（M2 E2E 主測試 SOP、M2 E2E 驗收 SOP，含修訂、步驟、
2 張工單、AI 對話串）、op1 測試帳號、`sop_media/_pw.txt` 暫存檔。
DB 現況：0 SOP、0 工單、僅 ralf（admin）帳號。
`backups/` 有 2 份備份 zip（正常備份功能產出，保留）。

## Tailscale Serve + HTTP PWA（比照 moto 模式，2026-12-03 夜）
- **本機服務改回純 HTTP（waitress）**：`run.py` / `config.py` 移除 self-signed/mkcert TLS 與 Werkzeug 開發伺服器，改與 `moto` 一致統一走 `waitress` 純 HTTP（`0.0.0.0:8600`），徹底避開 Werkzeug `SSLSocket.accept()` 阻塞卡死問題。
- **Tailscale Serve 反向代理**（免裝任何自簽 CA，自動由 Tailscale 簽發受信任憑證）：
  - `moto`：`https://desktop-efqe3rp.tail9889a7.ts.net` → `http://127.0.0.1:8599`
  - `pcbsop`：`https://desktop-efqe3rp.tail9889a7.ts.net:8443` → `http://127.0.0.1:8600`
  - 指令：`tailscale serve --bg --https=8443 http://127.0.0.1:8600`（關閉：`tailscale serve --https=8443 off`）
- **PWA 可安裝**：`tools/make_pwa_icons.py` 產生 192/512/maskable/apple PNG（`app/static/icons/`），頂欄比照 `moto` 加入「安裝 App」按鈕（`beforeinstallprompt`）。
- **手機安裝步驟**（Android / iOS 皆免裝憑證）：
  1. 手機開啟 Tailscale，瀏覽器直接連 `https://desktop-efqe3rp.tail9889a7.ts.net:8443`
  2. 登入後點頂欄「安裝 App」，或從 Chrome 選單 `⋮` →「加到主畫面」→「安裝」（iOS Safari 用分享 →「加入主畫面」）

## 如何啟動
```
cd D:\ai_develop\pcbsop
.\service.ps1 restart                  # 背景純 HTTP waitress（0.0.0.0:8600）+ watchdog
# 或手動：.venv\Scripts\python.exe run.py
```
- 本機 / LAN：`http://localhost:8600` / `http://<筆電 LAN IP>:8600`
- 手機 Tailscale PWA：`https://desktop-efqe3rp.tail9889a7.ts.net:8443`（由 Tailscale Serve 代理至 `http://127.0.0.1:8600`，免裝 CA）
- 帳號：`ralf`（admin），初始密碼在 `config.py` 的 `DEFAULT_ADMIN_PASSWORD`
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