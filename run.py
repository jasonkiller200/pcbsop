"""入口：專案根目錄執行 `python run.py`（預設綁定 0.0.0.0:8600 供區網手機與桌機連線）。
亦支援由 `pythonw.exe run.py` 於背景無視窗模式啟動（自動寫入 server.log 與 server.pid）。
"""
import logging
from logging.handlers import RotatingFileHandler
import os
import socket
import sys

import config
from app import create_app

LOG_PATH = os.path.join(config.BASE_DIR, "server.log")
PID_PATH = os.path.join(config.BASE_DIR, "server.pid")


class _LoggerWriter:
    """將 pythonw.exe 的 stdout/stderr 導向 logging，避免雙重開啟 server.log 破壞輪轉。"""

    def __init__(self, level):
        self._level = level

    def write(self, msg):
        text = (msg or "").rstrip()
        if text:
            logging.log(self._level, "%s", text)

    def flush(self):
        pass


def _setup_logging() -> None:
    handler = RotatingFileHandler(LOG_PATH, maxBytes=2 * 1024 * 1024, backupCount=2, encoding="utf-8")
    formatter = logging.Formatter("[%(asctime)s] %(levelname)s: %(message)s")
    handler.setFormatter(formatter)

    root_logger = logging.getLogger()
    root_logger.setLevel(logging.INFO)
    root_logger.addHandler(handler)

    is_pythonw = sys.executable.lower().endswith("pythonw.exe")
    if is_pythonw or sys.stdout is None or sys.stderr is None:
        sys.stdout = _LoggerWriter(logging.INFO)
        sys.stderr = _LoggerWriter(logging.ERROR)


def _is_port_in_use(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.5)
        return s.connect_ex(("127.0.0.1", port)) == 0


app = create_app()

if __name__ == "__main__":
    _setup_logging()
    host = os.environ.get("HOST", config.HOST)
    port = int(os.environ.get("PORT", str(config.PORT)))
    debug = os.environ.get("FLASK_DEBUG", "0") == "1"

    if not debug and _is_port_in_use(port):
        logging.info("Port %d 已在使用中，服務已在背景執行。", port)
        sys.exit(0)

    try:
        with open(PID_PATH, "w", encoding="utf-8") as f:
            f.write(str(os.getpid()))
    except OSError:
        pass

    logging.info("PCB 鑽孔機裝配 SOP 系統啟動：http://localhost:%d (LAN: %s:%d, PID=%d)", port, host, port, os.getpid())
    try:
        print(f"[PcbSop] Server running on http://localhost:{port} ({host}:{port})")
    except Exception:
        pass

    if debug:
        app.run(host=host, port=port, debug=debug, threaded=True)
    else:
        from waitress import serve
        serve(app, host=host, port=port, threads=8)
