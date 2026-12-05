"""認證、角色與付費授權配額裝飾器／輔助檢查。"""
from functools import wraps

from flask import g, jsonify, session

import config
from app.models import user as user_model


def _load_current_user():
    """從 session 載入目前啟用中的使用者；不存在或遭停權／待審時清除 session。"""
    uid = session.get("user_id")
    if not uid:
        return None
    row = user_model.get_user_by_id(config.DB_PATH, uid)
    if not row:
        session.clear()
        return None
    status = row["status"] if "status" in row.keys() else "active"
    if status != "active":
        session.clear()
        return None
    return row


def login_required(fn):
    """需已登入且帳號為 active（過期帳號仍可登入唯讀檢視），將使用者 row 存入 g.user。"""
    @wraps(fn)
    def wrapper(*args, **kwargs):
        row = _load_current_user()
        if not row:
            return jsonify(error="尚未登入"), 401
        g.user = row
        return fn(*args, **kwargs)
    return wrapper


def admin_required(fn):
    """僅限 admin 角色存取；未登入回 401，非 admin 回 403。"""
    @wraps(fn)
    def wrapper(*args, **kwargs):
        row = _load_current_user()
        if not row:
            return jsonify(error="尚未登入"), 401
        if row["role"] != "admin":
            return jsonify(error="需要管理員權限"), 403
        g.user = row
        return fn(*args, **kwargs)
    return wrapper


def check_write_quota(user_row):
    """檢查帳號是否未過期（過期時進入軟鎖定唯讀模式，回傳 (False, error_msg)）。"""
    if user_model.is_user_expired(user_row):
        return False, "帳號授權已到期（目前為唯讀模式），請聯絡管理員續約"
    return True, None


def check_ai_quota(user_row):
    """檢查帳號是否未過期且具備 AI 算力授權（ai_enabled）。"""
    ok, msg = check_write_quota(user_row)
    if not ok:
        return False, msg
    if user_row["role"] != "admin":
        ai_on = user_row["ai_enabled"] if "ai_enabled" in user_row.keys() else 1
        if not ai_on:
            return False, "目前帳號方案未開放 AI 進階功能，請聯絡管理員開通"
    return True, None
