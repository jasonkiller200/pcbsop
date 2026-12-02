"""使用者管理控制器（admin 專用：清單、新增、修改、刪除）。"""
from flask import Blueprint, g, jsonify, request

import config
from app.decorators import admin_required
from app.models import user as user_model

bp = Blueprint("users", __name__)


def _db() -> str:
    return config.DB_PATH


def _public(row) -> dict:
    return {
        "id": row["id"],
        "username": row["username"],
        "display_name": row["display_name"],
        "role": row["role"],
        "preferred_lang": row["preferred_lang"],
        "created_at": row["created_at"],
    }


@bp.get("/api/users")
@admin_required
def list_users():
    """列出所有使用者（admin 專用）。"""
    return jsonify(user_model.list_users(_db()))


@bp.post("/api/users")
@admin_required
def create_user():
    """建立使用者（admin 專用；username 重複回 409）。"""
    data = request.get_json(silent=True) or {}
    username = str(data.get("username", "")).strip()
    password = str(data.get("password", ""))
    display_name_raw = data.get("display_name")
    display_name = str(display_name_raw).strip() if display_name_raw is not None else None
    if display_name == "":
        display_name = None
    role = str(data.get("role", "operator") or "operator").strip()
    preferred_lang = str(data.get("preferred_lang", "zh") or "zh").strip()

    if not username:
        return jsonify(error="請輸入帳號"), 400
    if not password:
        return jsonify(error="請輸入密碼"), 400
    if role not in ("admin", "operator"):
        return jsonify(error="role 必須是 admin 或 operator"), 400
    if preferred_lang not in ("zh", "en"):
        return jsonify(error="preferred_lang 必須是 zh 或 en"), 400

    if user_model.get_user_by_username(_db(), username):
        return jsonify(error="username 已存在"), 409

    try:
        uid = user_model.create_user(
            _db(),
            username=username,
            password=password,
            display_name=display_name,
            role=role,
            preferred_lang=preferred_lang,
        )
    except ValueError as e:
        msg = str(e)
        code = 409 if "已存在" in msg else 400
        return jsonify(error=msg), code

    row = user_model.get_user_by_id(_db(), uid)
    return jsonify(_public(row)), 201


@bp.put("/api/users/<int:user_id>")
@admin_required
def update_user(user_id):
    """更新使用者（display_name / role / preferred_lang / 密碼可選）。"""
    existing = user_model.get_user_by_id(_db(), user_id)
    if not existing:
        return jsonify(error="使用者不存在"), 404

    data = request.get_json(silent=True) or {}
    display_name = None
    if "display_name" in data:
        val = data["display_name"]
        display_name = "" if val is None else str(val).strip()
    role = data.get("role") if "role" in data else None
    preferred_lang = data.get("preferred_lang") if "preferred_lang" in data else None
    password = None
    if "password" in data and data["password"] is not None and str(data["password"]) != "":
        password = str(data["password"])

    if all(v is None for v in (display_name, role, preferred_lang, password)):
        return jsonify(error="請提供至少一個更新欄位"), 400

    try:
        user_model.update_user(
            _db(),
            user_id,
            display_name=display_name,
            preferred_lang=preferred_lang,
            role=role,
            password=password,
        )
    except ValueError as e:
        return jsonify(error=str(e)), 400

    updated = user_model.get_user_by_id(_db(), user_id)
    return jsonify(_public(updated))


@bp.delete("/api/users/<int:user_id>")
@admin_required
def delete_user(user_id):
    """刪除使用者（有工單紀錄回 409；不可刪除目前登入者自己）。"""
    if g.user["id"] == user_id:
        return jsonify(error="不可刪除目前登入帳號"), 409
    ok, code, err = user_model.delete_user(_db(), user_id)
    if not ok:
        return jsonify(error=err), code
    return jsonify(ok=True)
