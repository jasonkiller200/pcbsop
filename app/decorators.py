"""認證與角色權限裝飾器（login_required / admin_required）。"""
from functools import wraps

from flask import g, jsonify, session

import config
from app.models import user as user_model


def _load_current_user():
    """從 session 載入目前使用者，無效時清除 session。"""
    uid = session.get("user_id")
    if not uid:
        return None
    row = user_model.get_user_by_id(config.DB_PATH, uid)
    if not row:
        session.clear()
        return None
    return row


def login_required(fn):
    """需已登入（admin 或 operator 皆可），並把使用者 row 存入 g.user。"""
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
