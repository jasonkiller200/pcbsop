"""Gmail 郵件通知、忘記密碼 6 位數 OTP 防刷/防暴力破解、個人信箱綁定與後台郵件設定測試。"""
import re

import pytest

import config
from app import create_app
from app.services import mailer


@pytest.fixture()
def mail_spy(monkeypatch):
    sent = []

    def fake_send_sync(to_email, subject, text_body, html_body=None, timeout=15.0):
        sent.append(
            {
                "to": to_email,
                "subject": subject,
                "text": text_body,
                "html": html_body,
            }
        )

    def fake_send_async(to_email, subject, text_body, html_body=None):
        fake_send_sync(to_email, subject, text_body, html_body=html_body)

    monkeypatch.setattr(mailer, "send_email_sync", fake_send_sync)
    monkeypatch.setattr(mailer, "send_email_async", fake_send_async)
    return sent


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "DB_PATH", str(tmp_path / "t.db"))
    monkeypatch.setattr(config, "MEDIA_DIR", str(tmp_path / "media"))
    monkeypatch.setattr(config, "BACKUP_DIR", str(tmp_path / "backups"))
    monkeypatch.setattr(config, "SECRET_FILE", str(tmp_path / ".secret"))
    monkeypatch.setattr(config, "MAIL_CONFIG_FILE", str(tmp_path / ".mail.json"))
    monkeypatch.setattr(config, "DEFAULT_ADMIN_PASSWORD", "adminpass123")
    app = create_app()
    app.config["TESTING"] = True
    with app.test_client() as c:
        yield c


def _login(c, username="ralf", password="adminpass123"):
    r = c.post("/api/login", json={"username": username, "password": password})
    assert r.status_code == 200
    return r.get_json()


def _enable_test_mail(c):
    _login(c)
    r = c.put(
        "/api/admin/mail-config",
        json={
            "enabled": True,
            "smtp_host": "smtp.gmail.com",
            "smtp_port": 587,
            "smtp_user": "admin@gmail.com",
            "app_password": "abcd efgh ijkl mnop",
            "admin_notify_email": "admin@gmail.com",
            "notify_on_register": True,
            "notify_on_approve": True,
        },
    )
    assert r.status_code == 200
    data = r.get_json()
    assert data["ready"] is True
    assert data["has_password"] is True
    assert "abcdefghijklmnop" not in str(data)
    assert data["masked_password"].endswith("mnop")
    c.post("/api/logout")


def _extract_code(subject_or_text: str) -> str:
    m = re.search(r"\b(\d{6})\b", subject_or_text)
    assert m, f"找不到 6 碼驗證碼: {subject_or_text}"
    return m.group(1)


def test_registration_and_approval_email_notifications_plus_mail_test(client, mail_spy):
    _enable_test_mail(client)

    # 1. 新用戶申請註冊 → 自動寄發通知信給管理員
    r_reg = client.post(
        "/api/register",
        json={
            "username": "new_eng",
            "password": "engpass123",
            "email": "new_eng@customer.com",
            "display_name": "林工程師",
            "org_name": "宏達精機",
            "contact_info": "Line: lin88",
        },
    )
    assert r_reg.status_code == 201
    uid = r_reg.get_json()["id"]
    assert len(mail_spy) == 1
    assert mail_spy[0]["to"] == "admin@gmail.com"
    assert "new_eng" in mail_spy[0]["subject"]
    assert "宏達精機" in mail_spy[0]["text"]

    # 2. 管理員登入後測試發信按鈕，並核准開通帳號 → 自動寄發開通通知信給申請人
    _login(client)
    r_test = client.post("/api/admin/mail-test", json={})
    assert r_test.status_code == 200
    assert len(mail_spy) == 2

    r_app = client.put(
        f"/api/users/{uid}",
        json={"status": "active", "expires_at": "2027-12-31", "max_sops": 10},
    )
    assert r_app.status_code == 200
    assert len(mail_spy) == 3
    assert mail_spy[2]["to"] == "new_eng@customer.com"
    assert "已審核開通" in mail_spy[2]["subject"]
    assert "2027-12-31" in mail_spy[2]["text"]


def test_forgot_password_otp_cooldown_lockout_and_reset(client, mail_spy, monkeypatch):
    _enable_test_mail(client)
    _login(client)
    u = client.post(
        "/api/users",
        json={
            "username": "bob_user",
            "password": "oldpassword1",
            "email": "bob@company.com",
            "role": "author",
        },
    ).get_json()
    client.post("/api/logout")

    # 1. 觸發忘記密碼（可用帳號或 Email）
    r_send = client.post("/api/auth/forgot-password", json={"identifier": "bob_user"})
    assert r_send.status_code == 200
    assert r_send.get_json()["masked_email"] == "bo***@company.com"
    assert len(mail_spy) == 1
    code1 = _extract_code(mail_spy[-1]["subject"])

    # 2. 60 秒內重複請求 → 429 cooldown 防刷
    r_cool = client.post("/api/auth/forgot-password", json={"identifier": "bob@company.com"})
    assert r_cool.status_code == 429
    assert r_cool.get_json()["code"] == "cooldown"

    # 3. 故意連續輸錯 5 次 → 驗證碼立即作廢
    for _ in range(5):
        bad = "000000" if code1 != "000000" else "999999"
        r_bad = client.post(
            "/api/auth/reset-password",
            json={"identifier": "bob_user", "code": bad, "new_password": "newpassword9"},
        )
        assert r_bad.status_code == 400

    # 第 6 次就算輸入原本正確的 code1 也已作廢
    r_locked = client.post(
        "/api/auth/reset-password",
        json={"identifier": "bob_user", "code": code1, "new_password": "newpassword9"},
    )
    assert r_locked.status_code == 400

    # 4. 繞過冷卻重新發送新驗證碼並成功重設密碼
    orig_create_otp = mailer  # 直接調整 DB 舊紀錄時間模擬過了 61 秒
    from app.models.database import get_db

    with get_db(config.DB_PATH) as conn:
        conn.execute(
            "UPDATE email_verifications SET created_at = '2020-01-01T00:00:00+08:00' WHERE user_id = ?",
            (u["id"],),
        )

    r_send2 = client.post("/api/auth/forgot-password", json={"identifier": "bob@company.com"})
    assert r_send2.status_code == 200
    code2 = _extract_code(mail_spy[-1]["subject"])

    r_reset = client.post(
        "/api/auth/reset-password",
        json={"identifier": "bob@company.com", "code": code2, "new_password": "brandnew777"},
    )
    assert r_reset.status_code == 200

    # 5. 舊密碼失效；可用帳號或綁定 Email 搭配新密碼登入！
    assert client.post("/api/login", json={"username": "bob_user", "password": "oldpassword1"}).status_code == 401
    assert client.post("/api/login", json={"username": "bob_user", "password": "brandnew777"}).status_code == 200
    client.post("/api/logout")
    assert client.post("/api/login", json={"username": "bob@company.com", "password": "brandnew777"}).status_code == 200


def test_logged_in_bind_email_and_otp_password_change(client, mail_spy):
    _enable_test_mail(client)
    _login(client)

    # 1. 管理員（初始未綁定信箱）發送 verify_email 驗證碼並完成綁定
    r_code = client.post(
        "/api/me/email/send-code",
        json={"purpose": "verify_email", "email": "boss@factory.tw"},
    )
    assert r_code.status_code == 200
    v_code = _extract_code(mail_spy[-1]["subject"])

    r_bind = client.put("/api/me/email", json={"email": "boss@factory.tw", "code": v_code})
    assert r_bind.status_code == 200
    assert r_bind.get_json()["email"] == "boss@factory.tw"
    assert r_bind.get_json()["email_verified"] is True

    # 2. 已登入狀態下透過 Email OTP 模式變更密碼
    r_pw_code = client.post("/api/me/email/send-code", json={"purpose": "reset_password"})
    assert r_pw_code.status_code == 200
    pw_code = _extract_code(mail_spy[-1]["subject"])

    r_pw = client.put("/api/me/password", json={"otp_code": pw_code, "new": "otpchanged888"})
    assert r_pw.status_code == 200

    client.post("/api/logout")
    assert client.post("/api/login", json={"username": "ralf", "password": "otpchanged888"}).status_code == 200
