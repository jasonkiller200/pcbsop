"""全域設定：路徑、服務參數、翻譯引擎（本機 vLLM）。"""
import os

BASE_DIR = os.path.dirname(os.path.abspath(__file__))

# 資料與照片儲存位置（固定於專案根目錄，不依賴執行時的 CWD）
DB_PATH = os.path.join(BASE_DIR, "sop.db")
MEDIA_DIR = os.path.join(BASE_DIR, "sop_media")
BACKUP_DIR = os.path.join(BASE_DIR, "backups")
SECRET_FILE = os.path.join(BASE_DIR, ".secret_key")

# 服務
HOST = "0.0.0.0"
PORT = 8600

# HTTPS（self-signed；憑證放 certs/，已 gitignore。兩檔都存在時 waitress 走 TLS，
# 缺檔時自動退回純 HTTP——公司內網部屬可先不裝憑證）。
# 手機 PWA 要能「安裝」需 https（Service Worker 只認安全上下文）。
SSL_CERTFILE = os.environ.get("PCB_SOP_SSL_CERT", os.path.join(BASE_DIR, "certs", "server.pem"))
SSL_KEYFILE = os.environ.get("PCB_SOP_SSL_KEY", os.path.join(BASE_DIR, "certs", "server.key"))

# 初始管理帳號（僅首次啟動 seeding 用；密碼可用環境變數 PCB_SOP_ADMIN_PASSWORD 覆蓋）
DEFAULT_ADMIN_USERNAME = "ralf"
DEFAULT_ADMIN_PASSWORD = os.environ.get("PCB_SOP_ADMIN_PASSWORD", "changeme123")

# 翻譯引擎：本機 vLLM（OpenAI 相容 API）
# 筆電端需 VPN 連回 192.168.7.22；回公司主機部屬後為 LAN 直連
TRANSLATION_API_URL = os.environ.get("PCB_SOP_LLM_URL", "http://192.168.7.22:8001/v1/chat/completions")
TRANSLATION_MODEL = os.environ.get("PCB_SOP_LLM_MODEL", "/home/jason/models/Qwen3.8-27B-AWQ-INT4")
TRANSLATION_REASONING_EFFORT = "low"  # 伺服器只接受 xhigh/medium/low；翻譯用 low 最快
TRANSLATION_TIMEOUT = 60