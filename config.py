"""全域設定：路徑、服務參數、翻譯引擎（本機 vLLM）。

本機環境專屬設定（例如內網 vLLM 位址、模型路徑）可寫入 gitignore 的 `.local_config.json`
或以環境變數（PCB_SOP_LLM_URL / PCB_SOP_LLM_MODEL / PCB_SOP_ADMIN_PASSWORD）覆蓋。
"""
import json
import os

BASE_DIR = os.path.dirname(os.path.abspath(__file__))

# 資料與照片儲存位置（固定於專案根目錄，不依賴執行時的 CWD）
DB_PATH = os.path.join(BASE_DIR, "sop.db")
MEDIA_DIR = os.path.join(BASE_DIR, "sop_media")
BACKUP_DIR = os.path.join(BASE_DIR, "backups")
SECRET_FILE = os.path.join(BASE_DIR, ".secret_key")
MAIL_CONFIG_FILE = os.path.join(BASE_DIR, ".mail_config.json")
LOCAL_CONFIG_FILE = os.path.join(BASE_DIR, ".local_config.json")

_LOCAL_CFG = {}
if os.path.isfile(LOCAL_CONFIG_FILE):
    try:
        with open(LOCAL_CONFIG_FILE, "r", encoding="utf-8") as _f:
            _raw = json.load(_f)
            if isinstance(_raw, dict):
                _LOCAL_CFG = _raw
    except (OSError, ValueError):
        pass

# 服務（純 HTTP + waitress；手機遠端 PWA 可透過 Tailscale Serve 或反向代理終端 HTTPS）
HOST = "0.0.0.0"
PORT = int(os.environ.get("PCB_SOP_PORT", _LOCAL_CFG.get("PORT", 8600)))

# 初始管理帳號（僅首次啟動 seeding 用；請以環境變數覆蓋並於首次登入後改密碼）
DEFAULT_ADMIN_USERNAME = os.environ.get(
    "PCB_SOP_ADMIN_USERNAME", _LOCAL_CFG.get("DEFAULT_ADMIN_USERNAME", "ralf")
)
DEFAULT_ADMIN_PASSWORD = os.environ.get(
    "PCB_SOP_ADMIN_PASSWORD", _LOCAL_CFG.get("DEFAULT_ADMIN_PASSWORD", "changeme123")
)

# 翻譯／AI 引擎：本機或內網 vLLM（OpenAI 相容 API）
TRANSLATION_API_URL = os.environ.get(
    "PCB_SOP_LLM_URL",
    _LOCAL_CFG.get("TRANSLATION_API_URL", "http://127.0.0.1:8001/v1/chat/completions"),
)
TRANSLATION_MODEL = os.environ.get(
    "PCB_SOP_LLM_MODEL",
    _LOCAL_CFG.get("TRANSLATION_MODEL", "local-llm"),
)
TRANSLATION_REASONING_EFFORT = os.environ.get(
    "PCB_SOP_LLM_REASONING_EFFORT",
    _LOCAL_CFG.get("TRANSLATION_REASONING_EFFORT", "low"),
)
TRANSLATION_TIMEOUT = int(
    os.environ.get("PCB_SOP_LLM_TIMEOUT", _LOCAL_CFG.get("TRANSLATION_TIMEOUT", 60))
)
