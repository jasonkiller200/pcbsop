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

## Tailscale + HTTPS PWA（2026-12-03 夜）
- **Tailscale**：筆電 `desktop-efqe3rp` = 100.92.1.83（MagicDNS: desktop-efqe3rp.tail9889a7.ts.net）；
  手機 `s21-ultra` = 100.77.195.101。防火牆規則：PCBSOP 8600 Tailnet（remoteip=100.64.0.0/10）+ PCBSOP 8600 LAN（private）。
- **HTTPS（mkcert）**：winget FiloSottile.mkcert；`mkcert -install` 把 Root CA 裝進 Windows trust store
  （CAROOT: C:\Users\jason\AppData\Local\mkcert）。Server 憑證 `certs/server.pem + server.key`
  （SAN: localhost、127.0.0.1、100.92.1.83、MagicDNS、192.168.50.171、172.16.10.159；2029-03-03 到期；certs/ 已入 .gitignore）。
  `run.py` 有 cert+key 時用 werkzeug ssl_context（waitress 不支援 TLS）；無 cert 退回 waitress（http，公司內網用）。
  注意：openssl 自製 CA 若缺 keyUsage，Python 3.13+ 嚴格驗證會拒——用 mkcert（agy 建議）。
- **PWA 可安裝**：`tools/make_pwa_icons.py` 產生 192/512/maskable/apple PNG（app/static/icons/），manifest 已含。
- **手機 CA 下載**：https://100.92.1.83:8600/media/rootCA.crt
- **手機安裝步驟**（Android 11+）：
  1. 下載 rootCA.crt
  2. 設定 → 安全性與隱私 → 更多安全性設定 → 加密與憑證 → 安裝憑證 →「CA 憑證」
  3. 徹底關閉 Chrome 再重開（CA 才生效）
  4. 開 https://100.92.1.83:8600 → 選單 → 安裝應用程式（內網會裝成本地獨立視窗 PWA 而非 WebAPK，功能完整）

## 如何啟動
```
cd D:\ai_develop\pcbsop
.venv\Scripts\python.exe run.py        # 本機：https://127.0.0.1:8600（mkcert TLS）
# 公司桌機部屬：service.ps1 install（開機自啟、無視窗、server.log）
```
- LAN：https://<筆電 LAN IP>:8600（目前 172.16.10.159）；公司桌機 IP 依該機設定（無 cert → http/waitress）
- Tailscale：https://100.92.1.83:8600（或 MagicDNS 網域）——任何網路皆可達
- 帳號：`ralf`（admin），初始密碼在 `config.py` 的 `DEFAULT_ADMIN_PASSWORD`
- 手機 PWA：先裝 CA（見上方「Tailscale + HTTPS PWA」）→ 開 https://100.92.1.83:8600 → 選單 → 安裝應用程式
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