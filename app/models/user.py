"""使用者 Model：seed、註冊申請、Email 綁定、單次驗證碼（OTP）、付費配額與管理。"""
import hashlib
import hmac
import re
import secrets
from datetime import datetime, timedelta, timezone

from werkzeug.security import check_password_hash, generate_password_hash

from .database import get_db

VALID_ROLES = ("admin", "author", "operator")
VALID_STATUSES = ("pending", "active", "suspended")
_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class CooldownError(Exception):
    """驗證碼發送頻率限制（60 秒冷卻或每小時上限）。"""


def now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def today_ymd() -> str:
    return datetime.now().strftime("%Y-%m-%d")


def normalize_email(raw) -> str:
    """驗證並正規化 Email（轉小寫、去頭尾空白）；空字串回 None，格式不合拋 ValueError。"""
    if raw is None:
        return None
    s = str(raw).strip().lower()
    if not s:
        return None
    if len(s) > 254 or not _EMAIL_RE.match(s):
        raise ValueError("Email 信箱格式不正確")
    return s


def mask_email(email: str) -> str:
    """遮罩顯示信箱（例：ja***@gmail.com）。"""
    if not email or "@" not in email:
        return ""
    local, domain = email.split("@", 1)
    if len(local) <= 2:
        prefix = local[:1] + "***"
    else:
        prefix = local[:2] + "***"
    return f"{prefix}@{domain}"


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
        "email": row["email"] if "email" in keys else None,
        "email_verified": bool(row["email_verified"]) if "email_verified" in keys else False,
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


def get_user_by_email(db_path: str, email: str):
    clean = (email or "").strip().lower()
    if not clean:
        return None
    with get_db(db_path) as conn:
        return conn.execute(
            "SELECT * FROM users WHERE LOWER(email) = ?", (clean,)
        ).fetchone()


def find_user_by_identifier(db_path: str, identifier: str):
    """以帳號 username 或 Email 查詢使用者。"""
    ident = (identifier or "").strip()
    if not ident:
        return None
    if "@" in ident:
        row = get_user_by_email(db_path, ident)
        if row:
            return row
    return get_user_by_username(db_path, ident)


def get_user_by_id(db_path: str, user_id: int):
    with get_db(db_path) as conn:
        return conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()


def verify_user(db_path: str, username: str, password: str):
    """密碼正確回傳 user row（支援 username 或已綁定 email 登入），錯誤回 None。"""
    row = find_user_by_identifier(db_path, username)
    if row and check_password_hash(row["password_hash"], password):
        return row
    return None


def register_pending_user(
    db_path: str,
    username: str,
    password: str,
    email: str,
    display_name: str = None,
    org_name: str = None,
    contact_info: str = None,
    preferred_lang: str = "zh",
) -> int:
    """公開自行註冊申請：必填 Email，預設為 role='author', status='pending'。"""
    username = (username or "").strip()
    if len(username) < 3:
        raise ValueError("帳號長度至少需 3 個字元")
    if len(password or "") < 6:
        raise ValueError("密碼長度至少需 6 個字元")
    clean_email = normalize_email(email)
    if not clean_email:
        raise ValueError("請填寫有效的 Email 信箱（用於審核通知與密碼找回）")
    if preferred_lang not in ("zh", "en"):
        preferred_lang = "zh"
    if get_user_by_username(db_path, username):
        raise ValueError("username 已存在")
    if get_user_by_email(db_path, clean_email):
        raise ValueError("此 Email 已被其他帳號使用")
    with get_db(db_path) as conn:
        cur = conn.execute(
            "INSERT INTO users "
            "(username, display_name, email, email_verified, password_hash, role, status, org_name, contact_info, preferred_lang, ai_enabled, created_at) "
            "VALUES (?, ?, ?, 0, ?, 'author', 'pending', ?, ?, ?, 1, ?)",
            (
                username,
                display_name or username,
                clean_email,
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
    email: str = None,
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
    clean_email = normalize_email(email)
    if get_user_by_username(db_path, username):
        raise ValueError("username 已存在")
    if clean_email and get_user_by_email(db_path, clean_email):
        raise ValueError("此 Email 已被其他帳號使用")
    with get_db(db_path) as conn:
        cur = conn.execute(
            "INSERT INTO users "
            "(username, display_name, email, email_verified, password_hash, role, status, org_name, contact_info, "
            "preferred_lang, expires_at, max_sops, ai_enabled, billing_note, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                username,
                display_name or username,
                clean_email,
                1 if clean_email else 0,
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


def set_user_password_direct(db_path: str, user_id: int, new_password: str) -> bool:
    if len(new_password or "") < 6:
        raise ValueError("新密碼長度至少需 6 個字元")
    with get_db(db_path) as conn:
        cur = conn.execute(
            "UPDATE users SET password_hash = ? WHERE id = ?",
            (generate_password_hash(new_password), user_id),
        )
        return cur.rowcount > 0


# ==================== 單次驗證碼（OTP）產生與核對 ====================

def _hash_otp(salt: str, code: str) -> str:
    digest = hashlib.sha256(f"{salt}:{code}".encode("utf-8")).hexdigest()
    return f"{salt}${digest}"


def _verify_otp_hash(stored: str, code: str) -> bool:
    if not stored or "$" not in stored:
        return False
    salt, expected = stored.split("$", 1)
    actual = hashlib.sha256(f"{salt}:{code}".encode("utf-8")).hexdigest()
    return hmac.compare_digest(expected, actual)


def create_otp(
    db_path: str,
    user_id: int,
    email: str,
    purpose: str,
    cooldown_sec: int = 60,
    ttl_min: int = 10,
    hourly_limit: int = 8,
) -> str:
    """產生 6 位數驗證碼並寫入雜湊（含 60 秒冷卻與每小時發送上限防刷保護）。"""
    clean_email = normalize_email(email)
    if not clean_email:
        raise ValueError("無效的收件 Email")

    now_dt = datetime.now(timezone.utc).astimezone()
    now_str = now_dt.isoformat(timespec="seconds")
    cooldown_cutoff = (now_dt - timedelta(seconds=cooldown_sec)).isoformat(timespec="seconds")
    hour_cutoff = (now_dt - timedelta(hours=1)).isoformat(timespec="seconds")
    expires_str = (now_dt + timedelta(minutes=ttl_min)).isoformat(timespec="seconds")

    with get_db(db_path) as conn:
        if cooldown_sec > 0:
            recent = conn.execute(
                "SELECT created_at FROM email_verifications "
                "WHERE user_id = ? AND purpose = ? AND created_at > ? "
                "ORDER BY id DESC LIMIT 1",
                (user_id, purpose, cooldown_cutoff),
            ).fetchone()
            if recent:
                raise CooldownError("驗證碼剛寄出不久，請稍候 60 秒再重新發送")

        sent_hour = conn.execute(
            "SELECT COUNT(*) FROM email_verifications WHERE user_id = ? AND created_at > ?",
            (user_id, hour_cutoff),
        ).fetchone()[0]
        if sent_hour >= hourly_limit:
            raise CooldownError("發送驗證碼次數過於頻繁，請稍候 1 小時再試")

        # 使同用途舊的未使用驗證碼失效
        conn.execute(
            "UPDATE email_verifications SET used_at = ? WHERE user_id = ? AND purpose = ? AND used_at IS NULL",
            (now_str, user_id, purpose),
        )

        code = f"{secrets.randbelow(1000000):06d}"
        salt = secrets.token_hex(8)
        conn.execute(
            "INSERT INTO email_verifications (user_id, email, purpose, code_hash, attempts, expires_at, created_at) "
            "VALUES (?, ?, ?, ?, 0, ?, ?)",
            (user_id, clean_email, purpose, _hash_otp(salt, code), expires_str, now_str),
        )
        return code


def verify_and_consume_otp(
    db_path: str,
    user_id: int,
    purpose: str,
    code: str,
    expected_email: str = None,
    max_attempts: int = 5,
) -> tuple:
    """核對單次驗證碼；成功回 (True, verified_email)，失敗回 (False, error_msg)。"""
    clean_code = str(code or "").strip()
    if not re.match(r"^\d{6}$", clean_code):
        return False, "請輸入 6 位數數字驗證碼"

    now_str = now_iso()
    with get_db(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM email_verifications "
            "WHERE user_id = ? AND purpose = ? AND used_at IS NULL "
            "ORDER BY id DESC LIMIT 1",
            (user_id, purpose),
        ).fetchone()
        if not row:
            return False, "找不到有效的驗證碼，請先點擊發送驗證碼"
        if row["expires_at"] < now_str:
            conn.execute(
                "UPDATE email_verifications SET used_at = ? WHERE id = ?",
                (now_str, row["id"]),
            )
            return False, "驗證碼已逾時（超過 10 分鐘），請重新發送"
        if int(row["attempts"] or 0) >= max_attempts:
            conn.execute(
                "UPDATE email_verifications SET used_at = ? WHERE id = ?",
                (now_str, row["id"]),
            )
            return False, "驗證碼輸入錯誤次數過多已失效，請重新發送"
        if expected_email and row["email"].lower() != expected_email.strip().lower():
            return False, "驗證碼與目前填寫的 Email 不一致，請重新發送"

        if not _verify_otp_hash(row["code_hash"], clean_code):
            new_att = int(row["attempts"] or 0) + 1
            conn.execute(
                "UPDATE email_verifications SET attempts = ?, used_at = CASE WHEN ? >= ? THEN ? ELSE NULL END WHERE id = ?",
                (new_att, new_att, max_attempts, now_str, row["id"]),
            )
            remain = max(0, max_attempts - new_att)
            if remain == 0:
                return False, "驗證碼錯誤次數過多已作廢，請重新發送"
            return False, f"驗證碼不正確（剩餘 {remain} 次嘗試機會）"

        conn.execute(
            "UPDATE email_verifications SET used_at = ? WHERE id = ?",
            (now_str, row["id"]),
        )
        # 若該驗證信箱與目前帳號信箱相同，自動標記 email_verified = 1
        conn.execute(
            "UPDATE users SET email_verified = 1 WHERE id = ? AND LOWER(email) = LOWER(?)",
            (user_id, row["email"]),
        )
        return True, row["email"]


_UNSET = object()


def update_user(
    db_path: str,
    user_id: int,
    display_name=_UNSET,
    email=_UNSET,
    email_verified=_UNSET,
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
    if email is not _UNSET:
        clean_email = normalize_email(email)
        if clean_email:
            dup = get_user_by_email(db_path, clean_email)
            if dup and dup["id"] != user_id:
                raise ValueError("此 Email 已被其他帳號使用")
        sets.append("email = ?")
        args.append(clean_email)
    if email_verified is not _UNSET and email_verified is not None:
        sets.append("email_verified = ?")
        args.append(1 if bool(email_verified) else 0)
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
        conn.execute("DELETE FROM email_verifications WHERE user_id = ?", (user_id,))
        conn.execute("UPDATE sops SET owner_id = NULL WHERE owner_id = ?", (user_id,))
        conn.execute("UPDATE sops SET updated_by = NULL WHERE updated_by = ?", (user_id,))
        conn.execute("UPDATE sop_steps SET updated_by = NULL WHERE updated_by = ?", (user_id,))
        conn.execute("UPDATE sop_revisions SET created_by = NULL WHERE created_by = ?", (user_id,))
        conn.execute("DELETE FROM sop_permissions WHERE user_id = ? OR granted_by = ?", (user_id, user_id))
        conn.execute("DELETE FROM ai_sessions WHERE user_id = ?", (user_id,))
        conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
        return True, 200, None
