"""使用者 Model：seed、驗證、管理。"""
from datetime import datetime, timezone

from werkzeug.security import check_password_hash, generate_password_hash

from .database import get_db


def now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def seed_admin(db_path: str, username: str, password: str, display_name: str = None) -> None:
    """首次啟動 seed 管理帳號（idempotent：已存在則跳過）。"""
    with get_db(db_path) as conn:
        if conn.execute("SELECT 1 FROM users WHERE username = ?", (username,)).fetchone():
            return
        conn.execute(
            "INSERT INTO users (username, display_name, password_hash, role, preferred_lang, created_at) "
            "VALUES (?, ?, ?, 'admin', 'zh', ?)",
            (username, display_name or username, generate_password_hash(password), now_iso()),
        )


def get_user_by_username(db_path: str, username: str):
    with get_db(db_path) as conn:
        return conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()


def get_user_by_id(db_path: str, user_id: int):
    with get_db(db_path) as conn:
        return conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()


def verify_user(db_path: str, username: str, password: str):
    """驗證通過回傳 user row，否則 None。"""
    row = get_user_by_username(db_path, username)
    if row and check_password_hash(row["password_hash"], password):
        return row
    return None


def create_user(db_path: str, username: str, password: str, display_name: str = None,
                role: str = "operator", preferred_lang: str = "zh") -> int:
    if role not in ("admin", "operator"):
        raise ValueError("role 必須是 admin 或 operator")
    if preferred_lang not in ("zh", "en"):
        raise ValueError("preferred_lang 必須是 zh 或 en")
    if get_user_by_username(db_path, username):
        raise ValueError("username 已存在")
    with get_db(db_path) as conn:
        cur = conn.execute(
            "INSERT INTO users (username, display_name, password_hash, role, preferred_lang, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (username, display_name or username, generate_password_hash(password),
             role, preferred_lang, now_iso()),
        )
        return cur.lastrowid


def change_password(db_path: str, user_id: int, current: str, new_password: str) -> bool:
    row = get_user_by_id(db_path, user_id)
    if not row or not check_password_hash(row["password_hash"], current):
        return False
    with get_db(db_path) as conn:
        conn.execute(
            "UPDATE users SET password_hash = ? WHERE id = ?",
            (generate_password_hash(new_password), user_id),
        )
    return True


def update_user(db_path: str, user_id: int, display_name: str = None,
                preferred_lang: str = None, role: str = None) -> bool:
    if role is not None and role not in ("admin", "operator"):
        raise ValueError("role 必須是 admin 或 operator")
    if preferred_lang is not None and preferred_lang not in ("zh", "en"):
        raise ValueError("preferred_lang 必須是 zh 或 en")
    sets, args = [], []
    if display_name is not None:
        sets.append("display_name = ?")
        args.append(display_name)
    if preferred_lang is not None:
        sets.append("preferred_lang = ?")
        args.append(preferred_lang)
    if role is not None:
        sets.append("role = ?")
        args.append(role)
    if not sets:
        return False
    args.append(user_id)
    with get_db(db_path) as conn:
        cur = conn.execute(f"UPDATE users SET {', '.join(sets)} WHERE id = ?", args)
        return cur.rowcount > 0