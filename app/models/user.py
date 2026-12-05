"""使用者 Model：seed、註冊申請、驗證、付費配額與管理。"""
from datetime import datetime, timezone

from werkzeug.security import check_password_hash, generate_password_hash

from .database import get_db

VALID_ROLES = ("admin", "author", "operator")
VALID_STATUSES = ("pending", "active", "suspended")


def now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def today_ymd() -> str:
    return datetime.now().strftime("%Y-%m-%d")


def is_user_expired(row) -> bool:
    if not row:
        return False
    if row["role"] == "admin":
        return False
    exp = row["expires_at"] if "expires_at" in row.keys() else None
    if not exp or not str(exp).strip():
        return False
    return str(exp).strip()[:10] < today_ymd()


def serialize_user(row, include_admin_fields: bool = False) -> dict:
    keys = set(row.keys())
    ai_raw = row["ai_enabled"] if "ai_enabled" in keys else 1
    d = {
        "id": row["id"],
        "username": row["username"],
        "display_name": row["display_name"],
        "role": row["role"],
        "status": row["status"] if "status" in keys and row["status"] else "active",
        "org_name": row["org_name"] if "org_name" in keys else None,
        "contact_info": row["contact_info"] if "contact_info" in keys else None,
        "preferred_lang": row["preferred_lang"],
        "expires_at": row["expires_at"] if "expires_at" in keys else None,
        "max_sops": row["max_sops"] if "max_sops" in keys else None,
        "ai_enabled": True if row["role"] == "admin" else bool(ai_raw),
        "is_expired": is_user_expired(row),
        "created_at": row["created_at"],
    }
    if include_admin_fields:
        d["billing_note"] = row["billing_note"] if "billing_note" in keys else None
        if "owned_sop_count" in keys:
            d["owned_sop_count"] = row["owned_sop_count"]
    return d


def seed_admin(db_path: str, username: str, password: str, display_name: str = None) -> None:
    """首次啟動 seed 管理帳號（idempotent：已存在則跳過）。"""
    with get_db(db_path) as conn:
        if conn.execute("SELECT 1 FROM users WHERE username = ?", (username,)).fetchone():
            return
        conn.execute(
            "INSERT INTO users (username, display_name, password_hash, role, status, preferred_lang, ai_enabled, created_at) "
            "VALUES (?, ?, ?, 'admin', 'active', 'zh', 1, ?)",
            (username, display_name or username, generate_password_hash(password), now_iso()),
        )


def get_user_by_username(db_path: str, username: str):
    with get_db(db_path) as conn:
        return conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()


def get_user_by_id(db_path: str, user_id: int):
    with get_db(db_path) as conn:
        return conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()


def verify_user(db_path: str, username: str, password: str):
    """密碼正確回傳 user row（由呼叫端進一步檢查 status 為 pending/suspended），錯誤回 None。"""
    row = get_user_by_username(db_path, username)
    if row and check_password_hash(row["password_hash"], password):
        return row
    return None


def register_pending_user(
    db_path: str,
    username: str,
    password: str,
    display_name: str = None,
    org_name: str = None,
    contact_info: str = None,
    preferred_lang: str = "zh",
) -> int:
    """公開自行註冊申請：預設為 role='author', status='pending'（待管理員審核開通）。"""
    username = (username or "").strip()
    if len(username) < 3:
        raise ValueError("帳號長度至少需 3 個字元")
    if len(password or "") < 6:
        raise ValueError("密碼長度至少需 6 個字元")
    if preferred_lang not in ("zh", "en"):
        preferred_lang = "zh"
    if get_user_by_username(db_path, username):
        raise ValueError("username 已存在")
    with get_db(db_path) as conn:
        cur = conn.execute(
            "INSERT INTO users "
            "(username, display_name, password_hash, role, status, org_name, contact_info, preferred_lang, ai_enabled, created_at) "
            "VALUES (?, ?, ?, 'author', 'pending', ?, ?, ?, 1, ?)",
            (
                username,
                display_name or username,
                generate_password_hash(password),
                org_name or None,
                contact_info or None,
                preferred_lang,
                now_iso(),
            ),
        )
        return cur.lastrowid


def create_user(
    db_path: str,
    username: str,
    password: str,
    display_name: str = None,
    role: str = "operator",
    preferred_lang: str = "zh",
    status: str = "active",
    org_name: str = None,
    contact_info: str = None,
    expires_at: str = None,
    max_sops: int = None,
    ai_enabled: bool = True,
    billing_note: str = None,
) -> int:
    if role not in VALID_ROLES:
        raise ValueError("role 必須是 admin、author 或 operator")
    if status not in VALID_STATUSES:
        raise ValueError("無效的帳號狀態")
    if preferred_lang not in ("zh", "en"):
        raise ValueError("preferred_lang 必須是 zh 或 en")
    if get_user_by_username(db_path, username):
        raise ValueError("username 已存在")
    with get_db(db_path) as conn:
        cur = conn.execute(
            "INSERT INTO users "
            "(username, display_name, password_hash, role, status, org_name, contact_info, "
            "preferred_lang, expires_at, max_sops, ai_enabled, billing_note, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                username,
                display_name or username,
                generate_password_hash(password),
                role,
                status,
                org_name,
                contact_info,
                preferred_lang,
                expires_at,
                max_sops,
                1 if ai_enabled else 0,
                billing_note,
                now_iso(),
            ),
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


_UNSET = object()


def update_user(
    db_path: str,
    user_id: int,
    display_name=_UNSET,
    preferred_lang=_UNSET,
    role=_UNSET,
    password=_UNSET,
    status=_UNSET,
    org_name=_UNSET,
    contact_info=_UNSET,
    expires_at=_UNSET,
    max_sops=_UNSET,
    ai_enabled=_UNSET,
    billing_note=_UNSET,
) -> bool:
    if role is not _UNSET and role is not None and role not in VALID_ROLES:
        raise ValueError("role 必須是 admin、author 或 operator")
    if status is not _UNSET and status is not None and status not in VALID_STATUSES:
        raise ValueError("無效的帳號狀態")
    if preferred_lang is not _UNSET and preferred_lang is not None and preferred_lang not in ("zh", "en"):
        raise ValueError("preferred_lang 必須是 zh 或 en")

    sets, args = [], []
    if display_name is not _UNSET and display_name is not None:
        sets.append("display_name = ?")
        args.append(display_name)
    if preferred_lang is not _UNSET and preferred_lang is not None:
        sets.append("preferred_lang = ?")
        args.append(preferred_lang)
    if role is not _UNSET and role is not None:
        sets.append("role = ?")
        args.append(role)
    if password is not _UNSET and password is not None:
        sets.append("password_hash = ?")
        args.append(generate_password_hash(password))
    if status is not _UNSET and status is not None:
        sets.append("status = ?")
        args.append(status)
    if org_name is not _UNSET:
        sets.append("org_name = ?")
        args.append(org_name)
    if contact_info is not _UNSET:
        sets.append("contact_info = ?")
        args.append(contact_info)
    if expires_at is not _UNSET:
        sets.append("expires_at = ?")
        args.append(expires_at)
    if max_sops is not _UNSET:
        sets.append("max_sops = ?")
        args.append(max_sops)
    if ai_enabled is not _UNSET and ai_enabled is not None:
        sets.append("ai_enabled = ?")
        args.append(1 if bool(ai_enabled) else 0)
    if billing_note is not _UNSET:
        sets.append("billing_note = ?")
        args.append(billing_note)

    if not sets:
        return False
    args.append(user_id)
    with get_db(db_path) as conn:
        cur = conn.execute(f"UPDATE users SET {', '.join(sets)} WHERE id = ?", args)
        return cur.rowcount > 0


def list_users(db_path: str) -> list:
    """列出所有使用者（含各自建立的 SOP 數量與授權欄位，不含 password_hash）。"""
    with get_db(db_path) as conn:
        rows = conn.execute(
            "SELECT u.*, "
            "(SELECT COUNT(*) FROM sops s WHERE s.owner_id = u.id) AS owned_sop_count "
            "FROM users u ORDER BY "
            "CASE u.status WHEN 'pending' THEN 0 WHEN 'active' THEN 1 ELSE 2 END, u.id ASC"
        ).fetchall()
        return [serialize_user(r, include_admin_fields=True) for r in rows]


def delete_user(db_path: str, user_id: int):
    """刪除使用者。若該使用者已有工單紀錄，回 (False, 409, '有工單紀錄，不可刪除')。"""
    with get_db(db_path) as conn:
        row = conn.execute("SELECT id FROM users WHERE id = ?", (user_id,)).fetchone()
        if not row:
            return False, 404, "使用者不存在"
        has_wo = conn.execute(
            "SELECT 1 FROM work_orders WHERE operator_id = ? LIMIT 1", (user_id,)
        ).fetchone()
        if has_wo:
            return False, 409, "有工單紀錄，不可刪除"
        conn.execute("UPDATE sops SET owner_id = NULL WHERE owner_id = ?", (user_id,))
        conn.execute("UPDATE sops SET updated_by = NULL WHERE updated_by = ?", (user_id,))
        conn.execute("UPDATE sop_steps SET updated_by = NULL WHERE updated_by = ?", (user_id,))
        conn.execute("UPDATE sop_revisions SET created_by = NULL WHERE created_by = ?", (user_id,))
        conn.execute("DELETE FROM sop_permissions WHERE user_id = ?", (user_id,))
        conn.execute("UPDATE sop_permissions SET granted_by = NULL WHERE granted_by = ?", (user_id,))
        conn.execute("DELETE FROM ai_sessions WHERE user_id = ?", (user_id,))
        conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
        return True, 200, None
