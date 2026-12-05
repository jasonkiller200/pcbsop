"""認證：登入 / 登出 / 自行註冊（待審核） / 目前使用者 / 修改密碼。"""
from flask import Blueprint, jsonify, request, session

import config
from app.models import sop as sop_model
from app.models import user as user_model

bp = Blueprint("auth", __name__)


def _db() -> str:
    return config.DB_PATH


def _public(row) -> dict:
    data = user_model.serialize_user(
        row, include_admin_fields=(row["role"] == "admin")
    )
    data["owned_sop_count"] = sop_model.count_user_sops(_db(), row["id"])
    return data


@bp.post("/api/register")
def register():
    """公開自行註冊（預設 role='author', status='pending'，需管理員審核開通）。"""
    data = request.get_json(silent=True) or {}
    username = str(data.get("username", "")).strip()
    password = str(data.get("password", ""))
    display_name = str(data.get("display_name", "")).strip() or None
    org_name = str(data.get("org_name", "")).strip() or None
    contact_info = str(data.get("contact_info", "")).strip() or None
    preferred_lang = str(data.get("preferred_lang", "zh") or "zh").strip()
    if preferred_lang not in ("zh", "en"):
        preferred_lang = "zh"

    try:
        uid = user_model.register_pending_user(
            _db(),
            username=username,
            password=password,
            display_name=display_name,
            org_name=org_name,
            contact_info=contact_info,
            preferred_lang=preferred_lang,
        )
    except ValueError as e:
        msg = str(e)
        code = 409 if "已存在" in msg else 400
        return jsonify(error=msg), code

    return (
        jsonify(
            ok=True,
            id=uid,
            status="pending",
            message="註冊申請已送出，待管理員審核開通後即可登入",
        ),
        201,
    )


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

    status = row["status"] if "status" in row.keys() and row["status"] else "active"
    if status == "pending":
        session.clear()
        return (
            jsonify(
                error="帳號正在等待管理員審核開通，請待管理員核准後再登入",
                code="account_pending",
            ),
            403,
        )
    if status == "suspended":
        session.clear()
        return (
            jsonify(
                error="此帳號已停權，請聯絡系統管理員",
                code="account_suspended",
            ),
            403,
        )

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
    status = row["status"] if "status" in row.keys() and row["status"] else "active"
    if status != "active":
        session.clear()
        return jsonify(error="帳號狀態已變更，請重新登入"), 401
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
