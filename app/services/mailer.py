"""Gmail / 標準 SMTP 郵件服務模組（Python 標準庫，零外部依賴）。

憑證預設存放於本機 `.mail_config.json`（已列入 `.gitignore`，絕不進入 Git 版控）。
支援：
1. 新用戶註冊即時通知管理員（背景非同步寄送）
2. 管理員審核開通帳號通知申請人（背景非同步寄送）
3. 忘記密碼／變更密碼／綁定信箱 6 位數驗證碼 OTP（同步寄送以利即時回報網路異常）
4. 後台一鍵寄送測試信
"""
import hashlib
import hmac
import html as html_lib
import json
import os
import re
import smtplib
import ssl
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from email.message import EmailMessage
from email.utils import formataddr

import config

VALID_MAIL_PROVIDERS = ("smtp", "webhook")

DEFAULT_MAIL_CONFIG = {
    "enabled": False,
    "provider": "smtp",
    "smtp_host": "smtp.gmail.com",
    "smtp_port": 587,
    "smtp_user": "",
    "app_password": "",
    "webhook_url": "",
    "webhook_secret": "",
    "sender_name": "PCB 鑽孔機裝配 SOP 系統",
    "admin_notify_email": "",
    "notify_on_register": True,
    "notify_on_approve": True,
}


def _strip_spaces(pw: str) -> str:
    return re.sub(r"\s+", "", str(pw or ""))


def load_mail_config() -> dict:
    cfg = dict(DEFAULT_MAIL_CONFIG)
    path = getattr(config, "MAIL_CONFIG_FILE", None)
    if path and os.path.isfile(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                raw = json.load(f)
            if isinstance(raw, dict):
                cfg.update(raw)
        except (OSError, ValueError):
            pass

    # 亦允許以環境變數覆蓋
    if os.environ.get("PCB_SOP_MAIL_PROVIDER"):
        p = os.environ["PCB_SOP_MAIL_PROVIDER"].strip().lower()
        if p in VALID_MAIL_PROVIDERS:
            cfg["provider"] = p
    if os.environ.get("PCB_SOP_SMTP_USER"):
        cfg["smtp_user"] = os.environ["PCB_SOP_SMTP_USER"].strip()
    if os.environ.get("PCB_SOP_SMTP_PASS"):
        cfg["app_password"] = _strip_spaces(os.environ["PCB_SOP_SMTP_PASS"])
        cfg["enabled"] = True
    if os.environ.get("PCB_SOP_WEBHOOK_URL"):
        cfg["webhook_url"] = os.environ["PCB_SOP_WEBHOOK_URL"].strip()
    if os.environ.get("PCB_SOP_WEBHOOK_SECRET"):
        cfg["webhook_secret"] = os.environ["PCB_SOP_WEBHOOK_SECRET"].strip()
        if cfg.get("webhook_url"):
            cfg["enabled"] = True
    if os.environ.get("PCB_SOP_ADMIN_EMAIL"):
        cfg["admin_notify_email"] = os.environ["PCB_SOP_ADMIN_EMAIL"].strip()

    prov = str(cfg.get("provider") or "smtp").strip().lower()
    cfg["provider"] = prov if prov in VALID_MAIL_PROVIDERS else "smtp"
    cfg["app_password"] = _strip_spaces(cfg.get("app_password") or "")
    cfg["webhook_url"] = str(cfg.get("webhook_url") or "").strip()
    cfg["webhook_secret"] = str(cfg.get("webhook_secret") or "").strip()
    cfg["smtp_port"] = int(cfg.get("smtp_port") or 587)
    cfg["enabled"] = bool(cfg.get("enabled"))
    cfg["notify_on_register"] = bool(cfg.get("notify_on_register", True))
    cfg["notify_on_approve"] = bool(cfg.get("notify_on_approve", True))
    if not cfg.get("admin_notify_email") and cfg.get("smtp_user"):
        cfg["admin_notify_email"] = cfg["smtp_user"]
    return cfg


def save_mail_config(updates: dict) -> dict:
    cur = load_mail_config()
    if "enabled" in updates:
        cur["enabled"] = bool(updates["enabled"])
    if "provider" in updates and updates["provider"] is not None:
        prov = str(updates["provider"]).strip().lower()
        if prov not in VALID_MAIL_PROVIDERS:
            raise ValueError(f"不支援的郵件發送方式：{prov}")
        cur["provider"] = prov
    if "smtp_host" in updates and str(updates["smtp_host"]).strip():
        cur["smtp_host"] = str(updates["smtp_host"]).strip()
    if "smtp_port" in updates and updates["smtp_port"]:
        cur["smtp_port"] = int(updates["smtp_port"])
    if "smtp_user" in updates:
        cur["smtp_user"] = str(updates["smtp_user"] or "").strip()
    if "webhook_url" in updates:
        cur["webhook_url"] = str(updates["webhook_url"] or "").strip()
    if "sender_name" in updates:
        cur["sender_name"] = str(updates["sender_name"] or "").strip() or DEFAULT_MAIL_CONFIG["sender_name"]
    if "admin_notify_email" in updates:
        cur["admin_notify_email"] = str(updates["admin_notify_email"] or "").strip()
    if "notify_on_register" in updates:
        cur["notify_on_register"] = bool(updates["notify_on_register"])
    if "notify_on_approve" in updates:
        cur["notify_on_approve"] = bool(updates["notify_on_approve"])

    # 應用程式密碼：空字串代表維持原密碼；傳入新字串則自動去除中間空格儲存
    if "app_password" in updates and updates["app_password"] is not None:
        cleaned = _strip_spaces(updates["app_password"])
        if cleaned:
            cur["app_password"] = cleaned

    # Webhook 簽章密鑰：空字串代表維持原密鑰
    if "webhook_secret" in updates and updates["webhook_secret"] is not None:
        cleaned_sec = str(updates["webhook_secret"]).strip()
        if cleaned_sec:
            cur["webhook_secret"] = cleaned_sec

    path = config.MAIL_CONFIG_FILE
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(cur, f, ensure_ascii=False, indent=2)
    return cur


def is_mail_ready(cfg: dict = None) -> bool:
    c = cfg or load_mail_config()
    if not c.get("enabled"):
        return False
    if c.get("provider") == "webhook":
        return bool(c.get("webhook_url") and c.get("webhook_secret"))
    return bool(c.get("smtp_host") and c.get("smtp_user") and c.get("app_password"))


def public_mail_config() -> dict:
    c = load_mail_config()
    pw = c.get("app_password") or ""
    masked_pw = f"••••••••••••{pw[-4:]}" if len(pw) >= 4 else ("••••" if pw else "")
    wsec = c.get("webhook_secret") or ""
    masked_wsec = f"••••••••••••{wsec[-4:]}" if len(wsec) >= 4 else ("••••" if wsec else "")
    return {
        "enabled": c["enabled"],
        "provider": c["provider"],
        "ready": is_mail_ready(c),
        "smtp_host": c["smtp_host"],
        "smtp_port": c["smtp_port"],
        "smtp_user": c["smtp_user"],
        "has_password": bool(pw),
        "masked_password": masked_pw,
        "webhook_url": c["webhook_url"],
        "has_webhook_secret": bool(wsec),
        "masked_webhook_secret": masked_wsec,
        "sender_name": c["sender_name"],
        "admin_notify_email": c["admin_notify_email"],
        "notify_on_register": c["notify_on_register"],
        "notify_on_approve": c["notify_on_approve"],
    }


def _send_via_webhook(
    cfg: dict,
    to_email: str,
    subject: str,
    text_body: str,
    html_body: str = None,
    event_type: str = "email",
    meta: dict = None,
    timeout: float = 30.0,
) -> None:
    """透過 Generic HMAC V2 簽章呼叫 Hermes Agent Webhook 驅動寄信。"""
    payload = {
        "event_type": event_type,
        "to": to_email,
        "subject": subject,
        "text": text_body,
        "html": html_body or "",
        "sender_name": cfg.get("sender_name") or DEFAULT_MAIL_CONFIG["sender_name"],
        "timestamp": datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds"),
        "meta": meta or {},
    }
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    ts = str(int(time.time()))
    secret = cfg["webhook_secret"]
    sig = hmac.new(
        secret.encode("utf-8"),
        ts.encode("utf-8") + b"." + body,
        hashlib.sha256,
    ).hexdigest()

    webhook_url = (cfg.get("webhook_url") or "").strip()
    if not (webhook_url.startswith("http://") or webhook_url.startswith("https://")):
        raise RuntimeError("Webhook URL 僅允許 http:// 或 https:// 協定")

    req = urllib.request.Request(
        webhook_url,
        data=body,
        headers={
            "Content-Type": "application/json",
            "X-Webhook-Timestamp": ts,
            "X-Webhook-Signature-V2": sig,
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status = getattr(resp, "status", 200)
            resp.read()
        if not (200 <= status < 300):
            raise RuntimeError(f"Webhook 回傳異常狀態碼 HTTP {status}")
    except urllib.error.HTTPError as e:
        detail = ""
        try:
            detail = e.read().decode("utf-8", errors="ignore")[:160].strip()
        except Exception:
            pass
        suffix = f" ({detail})" if detail else ""
        raise RuntimeError(f"Webhook 寄信失敗：HTTP {e.code}{suffix}") from e
    except Exception as e:
        raise RuntimeError(f"Webhook 寄信失敗：{e}") from e


def send_email_sync(
    to_email: str,
    subject: str,
    text_body: str,
    html_body: str = None,
    timeout: float = None,
    event_type: str = "email",
    meta: dict = None,
) -> None:
    """同步寄出單封信件（依 provider 走 SMTP 或 Hermes Webhook）；失敗拋出 RuntimeError。"""
    cfg = load_mail_config()
    if not is_mail_ready(cfg):
        raise RuntimeError("系統郵件服務尚未完成設定或未啟用")

    if cfg.get("provider") == "webhook":
        _send_via_webhook(
            cfg,
            to_email,
            subject,
            text_body,
            html_body=html_body,
            event_type=event_type,
            meta=meta,
            timeout=30.0 if timeout is None else timeout,
        )
        return

    smtp_timeout = 15.0 if timeout is None else timeout
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = formataddr((cfg["sender_name"], cfg["smtp_user"]))
    msg["To"] = to_email
    msg.set_content(text_body)
    if html_body:
        msg.add_alternative(html_body, subtype="html")

    host = cfg["smtp_host"]
    port = int(cfg["smtp_port"])
    ctx = ssl.create_default_context()

    try:
        if port == 465:
            with smtplib.SMTP_SSL(host, port, timeout=smtp_timeout, context=ctx) as server:
                server.login(cfg["smtp_user"], cfg["app_password"])
                server.send_message(msg)
        else:
            with smtplib.SMTP(host, port, timeout=smtp_timeout) as server:
                server.ehlo()
                server.starttls(context=ctx)
                server.ehlo()
                server.login(cfg["smtp_user"], cfg["app_password"])
                server.send_message(msg)
    except smtplib.SMTPAuthenticationError as e:
        raise RuntimeError("Gmail 驗證失敗：請確認 Gmail 帳號與 16 碼應用程式密碼是否正確") from e
    except Exception as e:
        raise RuntimeError(f"郵件寄送失敗：{e}") from e


def send_email_async(
    to_email: str,
    subject: str,
    text_body: str,
    html_body: str = None,
    event_type: str = "email",
    meta: dict = None,
) -> None:
    """背景執行緒非同步寄信（不阻塞註冊／審核 API 回應；錯誤僅記錄不中斷流程）。"""
    def _worker():
        try:
            send_email_sync(
                to_email,
                subject,
                text_body,
                html_body=html_body,
                event_type=event_type,
                meta=meta,
            )
        except Exception as err:
            print(f"[Mailer] 背景寄信失敗 ({to_email}): {err}")

    t = threading.Thread(target=_worker, daemon=True)
    t.start()


def _wrap_html_card(title: str, body_html: str) -> str:
    return (
        '<div style="font-family:Segoe UI,Microsoft JhengHei,sans-serif;max-width:540px;'
        'margin:0 auto;padding:24px;border:1px solid #cbd5e1;border-radius:12px;background:#ffffff;color:#0f172a">'
        '<div style="font-size:12px;font-weight:700;letter-spacing:0.08em;color:#047857;margin-bottom:6px">'
        "CNC · PCB DRILL SOP SYSTEM</div>"
        f'<h2 style="margin:0 0 16px;font-size:19px;color:#0f172a">{html_lib.escape(title)}</h2>'
        f"{body_html}"
        '<hr style="border:none;border-top:1px solid #e2e8f0;margin:20px 0 12px">'
        '<div style="font-size:12px;color:#64748b">此為 PCB 鑽孔機裝配 SOP 系統自動發送之通知信，請勿直接回覆。</div>'
        "</div>"
    )


def send_otp_email(to_email: str, username: str, code: str, purpose: str) -> None:
    """寄出 6 位數單次驗證碼（密碼重設或信箱驗證）。"""
    is_reset = purpose == "reset_password"
    action_zh = "重設／變更登入密碼" if is_reset else "驗證並綁定個人 Email 信箱"
    subject = f"[PCB SOP] 您的驗證碼：{code}（{action_zh}）"
    text_body = (
        f"您好（帳號：{username}）：\n\n"
        f"您正在進行「{action_zh}」，本次 6 位數驗證碼為：\n\n"
        f"    {code}\n\n"
        "此驗證碼將於 10 分鐘後失效；若非您本人操作，請忽略本信件，您的帳號安全不受影響。\n"
    )
    body_html = (
        f'<p style="margin:0 0 12px;font-size:14px">您好（帳號：<strong>{html_lib.escape(username)}</strong>）：</p>'
        f'<p style="margin:0 0 14px;font-size:14px">您正在進行「<strong>{html_lib.escape(action_zh)}</strong>」，請於畫面輸入以下 6 位數驗證碼：</p>'
        '<div style="text-align:center;margin:18px 0;padding:16px;background:#f1f5f9;border-radius:8px;'
        'border:1px solid #cbd5e1;font-family:Consolas,monospace;font-size:30px;font-weight:800;letter-spacing:8px;color:#0f172a">'
        f"{html_lib.escape(code)}</div>"
        '<p style="margin:0;font-size:13px;color:#475569">此驗證碼於 <strong>10 分鐘內</strong> 有效（最多可嘗試 5 次）。若非您本人操作請直接忽略本信。</p>'
    )
    send_email_sync(
        to_email,
        subject,
        text_body,
        html_body=_wrap_html_card(action_zh, body_html),
        event_type="otp",
        meta={"username": username, "code": code, "purpose": purpose},
    )


def notify_admin_new_registration(user_dict: dict) -> None:
    """新用戶送出註冊申請時，自動在背景寄信通知管理員。"""
    cfg = load_mail_config()
    if not is_mail_ready(cfg) or not cfg.get("notify_on_register"):
        return
    admin_to = (cfg.get("admin_notify_email") or cfg.get("smtp_user") or "").strip()
    if not admin_to:
        return

    uname = user_dict.get("username") or ""
    dname = user_dict.get("display_name") or uname
    uemail = user_dict.get("email") or "—"
    org = user_dict.get("org_name") or "—"
    contact = user_dict.get("contact_info") or "—"
    created = (user_dict.get("created_at") or "")[:19].replace("T", " ")

    subject = f"[PCB SOP 新註冊申請] {dname} (@{uname}) 等待審核開通"
    text_body = (
        "管理員您好，系統收到一筆新的帳號註冊申請：\n\n"
        f"・申請帳號：{uname}\n"
        f"・顯示姓名：{dname}\n"
        f"・電子信箱：{uemail}\n"
        f"・公司部門：{org}\n"
        f"・聯絡備註：{contact}\n"
        f"・申請時間：{created}\n\n"
        "請登入 PCB SOP 系統「後台管理 → 帳號審核與付費授權」進行核准與設定授權效期。\n"
    )
    rows_html = "".join(
        f'<tr><td style="padding:6px 10px;color:#475569;font-weight:600;white-space:nowrap">{html_lib.escape(k)}</td>'
        f'<td style="padding:6px 10px;color:#0f172a">{html_lib.escape(str(v))}</td></tr>'
        for k, v in (
            ("申請帳號", uname),
            ("顯示姓名", dname),
            ("電子信箱", uemail),
            ("公司／部門", org),
            ("聯絡／備註", contact),
            ("申請時間", created),
        )
    )
    body_html = (
        '<p style="margin:0 0 12px;font-size:14px">系統收到一筆新的帳號註冊申請，請至<strong>「後台管理」</strong>審核開通：</p>'
        f'<table style="width:100%;border-collapse:collapse;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;font-size:13.5px">{rows_html}</table>'
    )
    send_email_async(
        admin_to,
        subject,
        text_body,
        html_body=_wrap_html_card("新帳號註冊審核通知", body_html),
        event_type="register",
        meta={
            "username": uname,
            "display_name": dname,
            "email": uemail,
            "org_name": org,
            "contact_info": contact,
            "created_at": created,
        },
    )


def notify_user_account_approved(user_dict: dict) -> None:
    """管理員將帳號由 pending 核准為 active 時，自動在背景寄信通知申請人。"""
    cfg = load_mail_config()
    if not is_mail_ready(cfg) or not cfg.get("notify_on_approve"):
        return
    to_email = (user_dict.get("email") or "").strip()
    if not to_email:
        return

    uname = user_dict.get("username") or ""
    dname = user_dict.get("display_name") or uname
    exp = user_dict.get("expires_at") or "永久有效"
    max_sops = "無上限" if user_dict.get("max_sops") is None else f"{user_dict['max_sops']} 份"

    subject = f"[PCB SOP] 您的帳號 @{uname} 已審核開通！"
    text_body = (
        f"{dname} 您好：\n\n"
        f"您申請的 PCB 鑽孔機裝配 SOP 系統帳號（{uname}）已由管理員審核開通，現在即可登入使用！\n\n"
        f"・授權到期日：{exp}\n"
        f"・SOP 建立上限：{max_sops}\n"
    )
    body_html = (
        f'<p style="margin:0 0 12px;font-size:14px"><strong>{html_lib.escape(dname)}</strong> 您好：</p>'
        f'<p style="margin:0 0 14px;font-size:14px">您申請的帳號 <code>{html_lib.escape(uname)}</code> 已通過管理員審核開通，現在即可登入系統建立與管理您的 SOP！</p>'
        '<div style="padding:12px 14px;background:#ecfdf5;border:1px solid #6ee7b7;border-radius:8px;font-size:13.5px;color:#065f46">'
        f"<div>・授權到期日：<strong>{html_lib.escape(str(exp))}</strong></div>"
        f"<div>・SOP 建立配額：<strong>{html_lib.escape(str(max_sops))}</strong></div>"
        "</div>"
    )
    send_email_async(
        to_email,
        subject,
        text_body,
        html_body=_wrap_html_card("帳號已審核開通", body_html),
        event_type="approve",
        meta={
            "username": uname,
            "display_name": dname,
            "expires_at": exp,
            "max_sops": max_sops,
        },
    )


def send_test_email(to_email: str) -> None:
    """寄送管理員設定測試信。"""
    subject = "[PCB SOP] 郵件通知服務連線測試成功"
    text_body = (
        "恭喜！您的 PCB 鑽孔機裝配 SOP 系統已成功串接郵件通知服務。\n"
        "未來新用戶申請註冊、審核開通通知與忘記密碼 6 位數驗證碼都將透過此管道自動發送。\n"
    )
    body_html = (
        '<p style="margin:0 0 12px;font-size:14px">恭喜！您的 <strong>PCB 鑽孔機裝配 SOP 系統</strong> 已成功串接郵件通知服務。</p>'
        '<ul style="margin:0;padding-left:20px;font-size:13.5px;color:#334155;line-height:1.7">'
        "<li>新用戶送出註冊申請時，系統將自動寄信通知管理員</li>"
        "<li>後台核准開通帳號時，系統將自動寄發開通通知給申請人</li>"
        "<li>使用者忘記密碼或變更密碼／信箱時，將自動發送 6 位數單次驗證碼</li>"
        "</ul>"
    )
    send_email_sync(
        to_email,
        subject,
        text_body,
        html_body=_wrap_html_card("郵件服務連線測試成功", body_html),
        event_type="test",
        meta={"to": to_email},
    )
