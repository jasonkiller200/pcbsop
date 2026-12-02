# -*- coding: utf-8 -*-
"""清理 M2/M3/M4 E2E 測試資料（一次性腳本，冪等可重複執行）。

刪標題以 'M2 E2E' 開頭的 SOP——外鍵整棵樹 ON DELETE CASCADE：
修訂→步驟→自檢項目、工單→工單步驟→自檢值、AI 對話串→訊息。
再刪 op1 測試帳號（其工單/AI 串已隨 SOP 聯動刪除）。
最後刪 sop_media/_pw* 暫存檔。
"""
import os
import sqlite3

import config

con = sqlite3.connect(config.DB_PATH)
con.execute("PRAGMA foreign_keys=ON")

ids = [r[0] for r in con.execute(
    "SELECT id FROM sops WHERE title_zh LIKE 'M2 E2E%'")]
print("target sops:", ids)

if ids:
    ph = ",".join("?" * len(ids))
    print("work orders:", [r[0] for r in con.execute(
        f"SELECT id FROM work_orders WHERE sop_id IN ({ph})", ids)])
    print("ai sessions:", con.execute(
        f"SELECT COUNT(*) FROM ai_sessions WHERE sop_id IN ({ph})", ids).fetchone()[0])
    con.execute(f"DELETE FROM sops WHERE id IN ({ph})", ids)

con.execute("DELETE FROM users WHERE username='op1'")
con.commit()

print("remaining sops:", con.execute("SELECT COUNT(*) FROM sops").fetchone()[0])
print("remaining work_orders:",
      con.execute("SELECT COUNT(*) FROM work_orders").fetchone()[0])
print("remaining ai_sessions:",
      con.execute("SELECT COUNT(*) FROM ai_sessions").fetchone()[0])
print("users:", con.execute("SELECT username, role FROM users").fetchall())
con.close()

removed = []
if os.path.isdir(config.MEDIA_DIR):
    removed = [f for f in os.listdir(config.MEDIA_DIR) if f.startswith("_pw")]
    for f in removed:
        os.remove(os.path.join(config.MEDIA_DIR, f))
print("removed temp files:", removed)
print("DONE")