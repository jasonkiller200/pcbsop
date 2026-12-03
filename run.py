"""入口：專案根目錄執行 `python run.py`（預設綁定 0.0.0.0:8600 供區網手機與桌機連線）。
亦支援由 `pythonw.exe run.py` 於背景無視窗模式啟動（自動寫入 server.log 與 server.pid）。
"""
import logging
from logging.handlers import RotatingFileHandler
import os
import socket
import sys

from app import create_app
from config import BASE_DIR

LOG_PATH = os.path.join(BASE_DIR, "server.log")
PID_PATH = os.path.join(BASE_DIR, "server.pid")


def _setup_logging() -> None:
    handler = RotatingFileHandler(LOG_PATH, maxBytes=2 * 1024 * 1024, backupCount=2, encoding="utf-8")
    formatter = logging.Formatter("[%(asctime)s] %(levelname)s: %(message)s")
    handler.setFormatter(formatter)

    root_logger = logging.getLogger()
    root_logger.setLevel(logging.INFO)
    root_logger.addHandler(handler)

    # 若以 pythonw.exe 執行（無主控台視窗），強制將 stdout / stderr 導向 server.log，
    # 避免 Windows pythonw 緩衝區滿 4KB 時因無效 console handle 拋出 OSError 崩潰。
    is_pythonw = sys.executable.lower().endswith("pythonw.exe")
    if is_pythonw or sys.stdout is None or sys.stderr is None:
        log_stream = open(LOG_PATH, "a", encoding="utf-8", buffering=1)
        sys.stdout = log_stream
        sys.stderr = log_stream


def _is_port_in_use(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.5)
        return s.connect_ex(("127.0.0.1", port)) == 0


app = create_app()

if __name__ == "__main__":
    _setup_logging()
    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", "8600"))
    debug = os.environ.get("FLASK_DEBUG", "0") == "1"

    if not debug and _is_port_in_use(port):
        logging.info("Port %d 已在使用中，服務已在背景執行。", port)
        sys.exit(0)

    try:
        with open(PID_PATH, "w", encoding="utf-8") as f:
            f.write(str(os.getpid()))
    except OSError:
        pass

    logging.info("PCB 鑽孔機裝配 SOP 系統啟動：http://localhost:%d (LAN: 0.0.0.0:%d, PID=%d)", port, port, os.getpid())
    try:
        print(f"[PcbSop] Server running on http://localhost:{port} (0.0.0.0:{port})")
    except Exception:
        pass

    if debug:
        # 除錯模式：Flask 開發伺服器（含 reloader，僅供開發，不建議長期運行）
        app.run(host=host, port=port, debug=debug, threaded=True)
    else:
        # 生產模式：waitress 多執行緒 WSGI 伺服器（純 HTTP，對外安全連線由 Tailscale Serve 代理）
        from waitress import serve
        serve(app, host=host, port=port, threads=8)