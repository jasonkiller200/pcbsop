"""使用者與付費授權管理控制器（admin 專用：清單、審核開通、新增、授權配額與效期修改、刪除）。"""
from flask import Blueprint, g, jsonify, request

import config
from app.decorators import admin_required
from app.models import sop as sop_model
from app.models import user as user_model

bp = Blueprint("users", __name__)


def _db() -> str:
    return config.DB_PATH


def _public_admin(row) -> dict:
    item = user_model.serialize_user(row, include_admin_fields=True)
    item["owned_sop_count"] = sop_model.count_user_sops(_db(), row["id"])
    return item


def _parse_max_sops(raw):
    if raw is None or raw == "":
        return None
    if isinstance(raw, bool):
        raise ValueError("SOP 數量上限須為非負整數或留空（不限）")
    try:
        val = int(raw)
    except (TypeError, ValueError):
        raise ValueError("SOP 數量上限須為非負整數或留空（不限）")
    if val < 0:
        raise ValueError("SOP 數量上限不可為負數")
    return val


@bp.get("/api/users")
@admin_required
def list_users():
    """列出所有使用者與授權狀態（admin 專用；待審核優先排序）。"""
    status_filter = (request.args.get("status") or "").strip() or None
    rows = user_model.list_users(_db())
    if status_filter:
        rows = [r for r in rows if r.get("status") == status_filter]
    return jsonify(rows)


@bp.post("/api/users")
@admin_required
def create_user():
    """建立使用者（admin 專用；支援 admin / author / operator 與付費授權欄位）。"""
    data = request.get_json(silent=True) or {}
    username = str(data.get("username", "")).strip()
    password = str(data.get("password", ""))
    display_name_raw = data.get("display_name")
    display_name = str(display_name_raw).strip() if display_name_raw is not None else None
    if display_name == "":
        display_name = None
    role = str(data.get("role", "operator") or "operator").strip()
    preferred_lang = str(data.get("preferred_lang", "zh") or "zh").strip()
    status = str(data.get("status", "active") or "active").strip()
    org_name = str(data.get("org_name") or "").strip() or None
    contact_info = str(data.get("contact_info") or "").strip() or None
    expires_at = str(data.get("expires_at") or "").strip() or None
    billing_note = str(data.get("billing_note") or "").strip() or None
    ai_enabled = True if "ai_enabled" not in data else bool(data.get("ai_enabled"))

    if not username:
        return jsonify(error="請輸入帳號"), 400
    if not password:
        return jsonify(error="請輸入密碼"), 400
    if role not in user_model.VALID_ROLES:
        return jsonify(error=f"role 必須是 {' / '.join(user_model.VALID_ROLES)}"), 400
    if preferred_lang not in ("zh", "en"):
        return jsonify(error="preferred_lang 必須是 zh 或 en"), 400
    if status not in user_model.VALID_STATUSES:
        return jsonify(error=f"status 必須是 {' / '.join(user_model.VALID_STATUSES)}"), 400

    try:
        max_sops = _parse_max_sops(data.get("max_sops"))
    except ValueError as e:
        return jsonify(error=str(e)), 400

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
            status=status,
            org_name=org_name,
            contact_info=contact_info,
            expires_at=expires_at,
            max_sops=max_sops,
            ai_enabled=ai_enabled,
            billing_note=billing_note,
        )
    except ValueError as e:
        msg = str(e)
        code = 409 if "已存在" in msg else 400
        return jsonify(error=msg), code

    row = user_model.get_user_by_id(_db(), uid)
    return jsonify(_public_admin(row)), 201


@bp.put("/api/users/<int:user_id>")
@admin_required
def update_user(user_id):
    """更新使用者基本資料、審核狀態、角色、密碼或付費授權配額。"""
    existing = user_model.get_user_by_id(_db(), user_id)
    if not existing:
        return jsonify(error="使用者不存在"), 404

    data = request.get_json(silent=True) or {}
    has_any = False

    display_name = None
    if "display_name" in data:
        val = data["display_name"]
        display_name = "" if val is None else str(val).strip()
        has_any = True

    role = None
    if "role" in data and data["role"] is not None:
        role = str(data["role"]).strip()
        has_any = True

    preferred_lang = None
    if "preferred_lang" in data and data["preferred_lang"] is not None:
        preferred_lang = str(data["preferred_lang"]).strip()
        has_any = True

    password = None
    if "password" in data and data["password"] is not None and str(data["password"]) != "":
        password = str(data["password"])
        has_any = True

    status = None
    if "status" in data and data["status"] is not None:
        status = str(data["status"]).strip()
        has_any = True

    unset = user_model._UNSET
    org_name = unset
    if "org_name" in data:
        org_name = data["org_name"]
        has_any = True

    contact_info = unset
    if "contact_info" in data:
        contact_info = data["contact_info"]
        has_any = True

    expires_at = unset
    if "expires_at" in data:
        expires_at = data["expires_at"]
        has_any = True

    max_sops = unset
    if "max_sops" in data:
        try:
            max_sops = _parse_max_sops(data["max_sops"])
        except ValueError as e:
            return jsonify(error=str(e)), 400
        has_any = True

    ai_enabled = unset
    if "ai_enabled" in data and data["ai_enabled"] is not None:
        ai_enabled = bool(data["ai_enabled"])
        has_any = True

    billing_note = unset
    if "billing_note" in data:
        billing_note = data["billing_note"]
        has_any = True

    if not has_any:
        return jsonify(error="請提供至少一個更新欄位"), 400

    if g.user["id"] == user_id:
        if role is not None and role != "admin":
            return jsonify(error="不可移除目前登入管理員自身的管理權限"), 409
        if status is not None and status != "active":
            return jsonify(error="不可停用目前登入帳號"), 409

    try:
        user_model.update_user(
            _db(),
            user_id,
            display_name=display_name,
            preferred_lang=preferred_lang,
            role=role,
            password=password,
            status=status,
            org_name=org_name,
            contact_info=contact_info,
            expires_at=expires_at,
            max_sops=max_sops,
            ai_enabled=ai_enabled,
            billing_note=billing_note,
        )
    except ValueError as e:
        return jsonify(error=str(e)), 400

    updated = user_model.get_user_by_id(_db(), user_id)
    return jsonify(_public_admin(updated))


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
