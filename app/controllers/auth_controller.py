"""認證：登入 / 登出 / 目前使用者 / 修改密碼。"""
from flask import Blueprint, jsonify, request, session

import config
from app.models import user as user_model

bp = Blueprint("auth", __name__)


def _db() -> str:
    return config.DB_PATH


def _public(row) -> dict:
    return {
        "id": row["id"],
        "username": row["username"],
        "display_name": row["display_name"],
        "role": row["role"],
        "preferred_lang": row["preferred_lang"],
    }


@bp.post("/api/login")
def login():
    data = request.get_json(silent=True) or {}
    username = str(data.get("username", "")).strip()
    password = str(data.get("password", ""))
    if not username or not password:
        return jsonify(error="請輸入帳號與密碼"), 400
    row = user_model.verify_user(_db(), username, password)
    if not row:
        return jsonify(error="帳號或密碼錯誤"), 401
    session.clear()
    session["user_id"] = row["id"]
    return jsonify(**_public(row))


@bp.post("/api/logout")
def logout():
    session.clear()
    return jsonify(ok=True)


@bp.get("/api/me")
def me():
    uid = session.get("user_id")
    if not uid:
        return jsonify(error="尚未登入"), 401
    row = user_model.get_user_by_id(_db(), uid)
    if not row:
        session.clear()
        return jsonify(error="尚未登入"), 401
    return jsonify(**_public(row))


@bp.put("/api/me/password")
def change_password():
    uid = session.get("user_id")
    if not uid:
        return jsonify(error="尚未登入"), 401
    data = request.get_json(silent=True) or {}
    current = str(data.get("current", ""))
    new = str(data.get("new", ""))
    if len(new) < 8:
        return jsonify(error="新密碼至少 8 字元"), 400
    if not user_model.change_password(_db(), uid, current, new):
        return jsonify(error="目前密碼不正確"), 400
    return jsonify(ok=True)