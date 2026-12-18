"""認證：登入 / 登出 / 自行註冊（含管理員通知信） / 忘記密碼 OTP 重設 / 個人信箱綁定與密碼修改。"""
from flask import Blueprint, g, jsonify, request, session

import config
from app.decorators import login_required
from app.models import sop as sop_model
from app.models import user as user_model
from app.services import mailer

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
    """公開自行註冊（必填 Email，預設 role='author', status='pending'，並背景寄信通知管理員）。"""
    data = request.get_json(silent=True) or {}
    username = str(data.get("username", "")).strip()
    password = str(data.get("password", ""))
    email = str(data.get("email", "")).strip()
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
            email=email,
            display_name=display_name,
            org_name=org_name,
            contact_info=contact_info,
            preferred_lang=preferred_lang,
        )
    except ValueError as e:
        msg = str(e)
        code = 409 if ("已存在" in msg or "已被其他帳號使用" in msg) else 400
        return jsonify(error=msg), code

    created_row = user_model.get_user_by_id(_db(), uid)
    if created_row:
        mailer.notify_admin_new_registration(user_model.serialize_user(created_row))

    return (
        jsonify(
            ok=True,
            id=uid,
            status="pending",
            message="註冊申請已送出，待管理員審核開通後將寄發通知信至您的信箱",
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
    session.permanent = True
    session["user_id"] = row["id"]
    return jsonify(**_public(row))


@bp.post("/api/logout")
def logout():
    session.clear()
    return jsonify(ok=True)


@bp.post("/api/auth/forgot-password")
def forgot_password():
    """忘記密碼第 1 步：輸入帳號或 Email，寄送 6 位數單次驗證碼（含 60 秒冷卻防刷）。"""
    data = request.get_json(silent=True) or {}
    identifier = str(data.get("identifier", "")).strip()
    if not identifier:
        return jsonify(error="請輸入您的登入帳號或註冊 Email"), 400

    if not mailer.is_mail_ready():
        return jsonify(error="系統尚未啟用自動郵件服務，請直接聯絡管理員重設密碼"), 503

    row = user_model.find_user_by_identifier(_db(), identifier)
    if not row:
        # 防帳號枚舉：對不存在的帳號回相同成功結構
        return jsonify(
            ok=True,
            masked_email=None,
            message="若該帳號已綁定有效信箱，6 位數驗證碼已寄出（10 分鐘內有效）",
        )

    user_email = (row["email"] or "").strip() if "email" in row.keys() else ""
    if not user_email:
        # 防帳號枚舉：無綁定信箱亦回相同成功結構，不洩漏帳號是否存在
        return jsonify(
            ok=True,
            masked_email=None,
            message="若該帳號已綁定有效信箱，6 位數驗證碼已寄出（10 分鐘內有效）",
        )

    try:
        code = user_model.create_otp(_db(), row["id"], user_email, purpose="reset_password")
    except user_model.CooldownError as e:
        return jsonify(error=str(e), code="cooldown"), 429
    except ValueError as e:
        return jsonify(error=str(e)), 400

    try:
        mailer.send_otp_email(user_email, row["username"], code, purpose="reset_password")
    except Exception as e:
        return jsonify(error=str(e)), 503

    masked = user_model.mask_email(user_email)
    return jsonify(
        ok=True,
        masked_email=masked,
        message=f"6 位數驗證碼已寄送至 {masked}（10 分鐘內有效）",
    )


@bp.post("/api/auth/reset-password")
def reset_password():
    """忘記密碼第 2 步：核對 6 位數驗證碼並設定新密碼。"""
    data = request.get_json(silent=True) or {}
    identifier = str(data.get("identifier", "")).strip()
    code = str(data.get("code", "")).strip()
    new_pw = str(data.get("new_password", ""))

    if not identifier or not code:
        return jsonify(error="請輸入帳號／Email 與 6 位數驗證碼"), 400
    if len(new_pw) < 6:
        return jsonify(error="新密碼至少需 6 個字元"), 400

    row = user_model.find_user_by_identifier(_db(), identifier)
    if not row:
        return jsonify(error="驗證碼不正確或已失效"), 400

    ok, err_or_email = user_model.verify_and_consume_otp(
        _db(), row["id"], "reset_password", code
    )
    if not ok:
        return jsonify(error=err_or_email), 400

    user_model.set_user_password_direct(_db(), row["id"], new_pw)
    return jsonify(ok=True, message="密碼已重設成功，請使用新密碼登入")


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


@bp.post("/api/me/email/send-code")
@login_required
def send_my_email_code():
    """已登入者發送驗證碼：purpose='verify_email'（綁定/更換信箱）或 'reset_password'（變更密碼認證）。"""
    if not mailer.is_mail_ready():
        return jsonify(error="系統尚未啟用郵件服務"), 503

    data = request.get_json(silent=True) or {}
    purpose = str(data.get("purpose", "verify_email") or "verify_email").strip()
    if purpose not in ("verify_email", "reset_password"):
        return jsonify(error="不支援的驗證用途"), 400

    if purpose == "verify_email":
        raw_email = str(data.get("email", "")).strip()
        try:
            target_email = user_model.normalize_email(raw_email)
        except ValueError as e:
            return jsonify(error=str(e)), 400
        if not target_email:
            return jsonify(error="請輸入要綁定的 Email 信箱"), 400
        dup = user_model.get_user_by_email(_db(), target_email)
        if dup and dup["id"] != g.user["id"]:
            return jsonify(error="此 Email 已被其他帳號使用"), 409
    else:
        target_email = (g.user["email"] or "").strip() if "email" in g.user.keys() else ""
        if not target_email:
            return jsonify(error="您的帳號尚未綁定 Email 信箱，請先於上方完成信箱綁定"), 400

    try:
        code = user_model.create_otp(_db(), g.user["id"], target_email, purpose=purpose)
    except user_model.CooldownError as e:
        return jsonify(error=str(e), code="cooldown"), 429
    except ValueError as e:
        return jsonify(error=str(e)), 400

    try:
        mailer.send_otp_email(target_email, g.user["username"], code, purpose=purpose)
    except Exception as e:
        return jsonify(error=str(e)), 503

    return jsonify(
        ok=True,
        masked_email=user_model.mask_email(target_email),
        message=f"驗證碼已寄送至 {user_model.mask_email(target_email)}",
    )


@bp.put("/api/me/email")
@login_required
def verify_and_bind_my_email():
    """已登入者輸入 6 位數驗證碼完成個人信箱綁定／變更。"""
    data = request.get_json(silent=True) or {}
    raw_email = str(data.get("email", "")).strip()
    code = str(data.get("code", "")).strip()
    try:
        clean_email = user_model.normalize_email(raw_email)
    except ValueError as e:
        return jsonify(error=str(e)), 400
    if not clean_email or not code:
        return jsonify(error="請輸入 Email 與 6 位數驗證碼"), 400

    ok, err_or_email = user_model.verify_and_consume_otp(
        _db(), g.user["id"], "verify_email", code, expected_email=clean_email
    )
    if not ok:
        return jsonify(error=err_or_email), 400

    try:
        user_model.update_user(_db(), g.user["id"], email=clean_email, email_verified=True)
    except ValueError as e:
        return jsonify(error=str(e)), 409

    updated = user_model.get_user_by_id(_db(), g.user["id"])
    return jsonify(**_public(updated))


@bp.put("/api/me/password")
@login_required
def change_password():
    """修改目前登入者密碼：支援『原密碼驗證 (current)』或『Email 6 碼驗證 (otp_code)』雙模式。"""
    uid = g.user["id"]
    data = request.get_json(silent=True) or {}
    new = str(data.get("new", ""))
    otp_code = str(data.get("otp_code", "")).strip()
    current = str(data.get("current", ""))

    if len(new) < 6:
        return jsonify(error="新密碼至少 6 字元"), 400

    if otp_code:
        ok, err_msg = user_model.verify_and_consume_otp(_db(), uid, "reset_password", otp_code)
        if not ok:
            return jsonify(error=err_msg), 400
        user_model.set_user_password_direct(_db(), uid, new)
        return jsonify(ok=True)

    if not user_model.change_password(_db(), uid, current, new):
        return jsonify(error="目前密碼不正確"), 400
    return jsonify(ok=True)
