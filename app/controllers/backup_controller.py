"""一鍵備份控制器（沿用 moto 模式）：SQLite online backup API + sop_media/ 打包 zip。

每次備份存於 config.BACKUP_DIR/pcbsop_YYYYMMDD_HHMMSS.zip，僅保留最近 10 份。
僅限 admin 存取（operator 回 403）。
"""
import os
import sqlite3
import threading
import zipfile
from datetime import datetime

from flask import Blueprint, jsonify

import config
from app.decorators import admin_required

bp = Blueprint("backup", __name__)

MAX_BACKUPS = 10
BACKUP_PREFIX = "pcbsop_"


def _next_backup_filename(backup_dir: str) -> str:
    """產出不撞名且嚴格遞增的時間戳備份檔名（同秒多次呼叫時附加遞增序號，字典序維持時間序）。"""
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    base = f"{BACKUP_PREFIX}{stamp}"
    existing = [
        f for f in os.listdir(backup_dir)
        if f.startswith(base) and f.endswith(".zip")
    ]
    if not existing:
        return f"{base}.zip"

    max_seq = 0
    for f in existing:
        stem = f[:-4]  # 去除 .zip
        if stem == base:
            max_seq = max(max_seq, 0)
        elif stem.startswith(base + "_"):
            tail = stem[len(base) + 1:]
            if tail.isdigit():
                max_seq = max(max_seq, int(tail))
    return f"{base}_{max_seq + 1:02d}.zip"


_BACKUP_LOCK = threading.Lock()


def create_backup() -> dict:
    """執行 SQLite online backup（分頁不阻塞寫入）+ sop_media 原子打包 zip，並驗證完整性。"""
    with _BACKUP_LOCK:
        backup_dir = config.BACKUP_DIR
        db_path = config.DB_PATH
        media_dir = config.MEDIA_DIR

        os.makedirs(backup_dir, exist_ok=True)
        zip_name = _next_backup_filename(backup_dir)
        zip_path = os.path.join(backup_dir, zip_name)
        zip_tmp = zip_path + ".tmp"
        tmp_db = zip_path + ".db.tmp"

        try:
            # SQLite online backup API（分頁備份避免長時間鎖定寫入）
            src = sqlite3.connect(db_path, timeout=30.0)
            try:
                dst = sqlite3.connect(tmp_db)
                try:
                    src.backup(dst, pages=100, sleep=0.05)
                    chk = dst.execute("PRAGMA quick_check").fetchone()
                    if not chk or chk[0] != "ok":
                        raise RuntimeError(f"備份資料庫完整性檢查失敗：{chk}")
                finally:
                    dst.close()
            finally:
                src.close()

            try:
                with zipfile.ZipFile(zip_tmp, "w", zipfile.ZIP_DEFLATED) as zf:
                    zf.write(tmp_db, "sop.db")
                    if os.path.isdir(media_dir):
                        for root, _dirs, files in os.walk(media_dir):
                            for fname in sorted(files):
                                full = os.path.join(root, fname)
                                rel = os.path.relpath(full, media_dir).replace(os.sep, "/")
                                try:
                                    zf.write(full, f"sop_media/{rel}")
                                except FileNotFoundError:
                                    continue
            finally:
                try:
                    if os.path.exists(tmp_db):
                        os.remove(tmp_db)
                except OSError:
                    pass

            os.replace(zip_tmp, zip_path)
            try:
                os.chmod(zip_path, 0o600)
            except OSError:
                pass

            size = os.path.getsize(zip_path)
            prune_old_backups(MAX_BACKUPS)
            now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            return {
                "filename": zip_name,
                "size": size,
                "mtime": now_str,
                "created_at": now_str,
            }
        except Exception:
            for p in (zip_tmp, zip_path, tmp_db):
                try:
                    if os.path.exists(p):
                        os.remove(p)
                except OSError:
                    pass
            raise


def prune_old_backups(keep: int = MAX_BACKUPS) -> None:
    """僅保留最近 keep 份備份（檔名含時間戳，字典序倒排即由新到舊）。"""
    backup_dir = config.BACKUP_DIR
    if not os.path.isdir(backup_dir):
        return
    zips = sorted(
        (
            f
            for f in os.listdir(backup_dir)
            if f.startswith(BACKUP_PREFIX) and f.endswith(".zip")
        ),
        reverse=True,
    )
    for stale in zips[keep:]:
        try:
            os.remove(os.path.join(backup_dir, stale))
        except OSError:
            pass


def list_backups() -> list:
    """列出備份清單（由新到舊），含檔名、大小、時間。"""
    backup_dir = config.BACKUP_DIR
    if not os.path.isdir(backup_dir):
        return []
    out = []
    for f in sorted(
        (
            name
            for name in os.listdir(backup_dir)
            if name.startswith(BACKUP_PREFIX) and name.endswith(".zip")
        ),
        reverse=True,
    ):
        full = os.path.join(backup_dir, f)
        try:
            mtime = datetime.fromtimestamp(os.path.getmtime(full)).strftime(
                "%Y-%m-%d %H:%M:%S"
            )
            out.append({
                "filename": f,
                "size": os.path.getsize(full),
                "mtime": mtime,
                "created_at": mtime,
            })
        except OSError:
            continue
    return out


@bp.post("/api/backup")
@admin_required
def run_backup():
    """觸發一次完整備份並輪替舊檔。"""
    try:
        info = create_backup()
    except Exception as e:
        return jsonify(error=f"備份失敗：{e}"), 500
    return jsonify(info), 201


@bp.get("/api/backup")
@admin_required
def get_backups():
    """取得現有備份清單。"""
    return jsonify(list_backups())
