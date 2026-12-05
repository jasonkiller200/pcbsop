"""認證端點：登入 / 登出 / me / 改密碼。"""
import pytest

import config
from app import create_app


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "DB_PATH", str(tmp_path / "t.db"))
    monkeypatch.setattr(config, "MEDIA_DIR", str(tmp_path / "media"))
    monkeypatch.setattr(config, "BACKUP_DIR", str(tmp_path / "backups"))
    monkeypatch.setattr(config, "SECRET_FILE", str(tmp_path / ".secret"))
    monkeypatch.setattr(config, "DEFAULT_ADMIN_PASSWORD", "testpass123")
    app = create_app()
    app.config["TESTING"] = True
    with app.test_client() as c:
        yield c


def _login(client, password="testpass123"):
    return client.post("/api/login", json={"username": "ralf", "password": password})


def test_login_success(client):
    r = _login(client)
    assert r.status_code == 200
    set_cookie = r.headers.get("Set-Cookie", "")
    assert "Expires=" in set_cookie or "Max-Age=" in set_cookie
    data = r.get_json()
    assert data["username"] == "ralf"
    assert data["role"] == "admin"
    me = client.get("/api/me").get_json()
    assert me["username"] == "ralf"


def test_login_wrong_password(client):
    assert _login(client, password="wrong").status_code == 401


def test_login_missing_fields(client):
    r = client.post("/api/login", json={"username": "ralf"})
    assert r.status_code == 400


def test_me_requires_login(client):
    assert client.get("/api/me").status_code == 401


def test_logout(client):
    assert _login(client).status_code == 200
    assert client.post("/api/logout").status_code == 200
    assert client.get("/api/me").status_code == 401


def test_change_password(client):
    assert _login(client).status_code == 200
    r = client.put("/api/me/password", json={"current": "testpass123", "new": "newpass456"})
    assert r.status_code == 200
    assert client.post("/api/logout").status_code == 200
    # 舊密碼失效、新密碼可登入
    assert _login(client).status_code == 401
    assert _login(client, password="newpass456").status_code == 200


def test_change_password_wrong_current(client):
    assert _login(client).status_code == 200
    r = client.put("/api/me/password", json={"current": "nope", "new": "newpass456"})
    assert r.status_code == 400


def test_health(client):
    assert client.get("/api/health").get_json() == {"ok": True}