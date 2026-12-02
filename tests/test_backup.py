"""M4 一鍵備份測試：zip 內容（db + sop_media）、保留 10 份輪替、operator 403。"""
import io
import os
import sqlite3
import zipfile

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


def _login(c, username="ralf", password="testpass123"):
    r = c.post("/api/login", json={"username": username, "password": password})
    assert r.status_code == 200
    return r.get_json()


def test_backup_creates_zip_with_db_and_media(client, tmp_path):
    _login(client)
    # 建一筆 SOP + 步驟照片
    sop = client.post("/api/sops", json={"title_zh": "備份測試 SOP", "machine_model": "PD-99"}).get_json()
    st = client.post(
        f"/api/sops/{sop['id']}/steps",
        data={
            "title": "測試步驟",
            "content": "測試內容",
            "client_uuid": "bak-u1",
            "photo": (io.BytesIO(b"\xff\xd8\xff\xe0fakejpg"), "pic.jpg"),
        },
        content_type="multipart/form-data",
    ).get_json()
    photo_name = st["photo_names"][0]

    r = client.post("/api/backup")
    assert r.status_code == 201
    info = r.get_json()
    assert info["filename"].startswith("pcbsop_")
    assert info["filename"].endswith(".zip")
    assert info["size"] > 0
    assert info["mtime"]

    zip_path = os.path.join(config.BACKUP_DIR, info["filename"])
    assert os.path.isfile(zip_path)

    with zipfile.ZipFile(zip_path, "r") as zf:
        names = zf.namelist()
        assert "sop.db" in names
        assert f"sop_media/{photo_name}" in names
        # 驗證 zip 內的 sop.db 是完整可讀的 SQLite 資料庫
        extracted_db = tmp_path / "verify.db"
        extracted_db.write_bytes(zf.read("sop.db"))
        conn = sqlite3.connect(str(extracted_db))
        try:
            row = conn.execute("SELECT title_zh FROM sops WHERE id = ?", (sop["id"],)).fetchone()
            assert row is not None
            assert row[0] == "備份測試 SOP"
        finally:
            conn.close()

    # GET /api/backup 列出剛建的備份
    lst = client.get("/api/backup")
    assert lst.status_code == 200
    items = lst.get_json()
    assert len(items) == 1
    assert items[0]["filename"] == info["filename"]


def test_backup_rotation_keeps_latest_10(client):
    _login(client)
    created = []
    for _ in range(12):
        r = client.post("/api/backup")
        assert r.status_code == 201
        created.append(r.get_json()["filename"])

    # 只保留最近 10 份，最舊的 2 份已刪
    files = sorted(f for f in os.listdir(config.BACKUP_DIR) if f.endswith(".zip"))
    assert len(files) == 10
    assert created[0] not in files
    assert created[1] not in files
    assert created[-1] in files

    lst = client.get("/api/backup").get_json()
    assert len(lst) == 10


def test_backup_operator_forbidden_and_unauth(client):
    # 未登入 → 401
    assert client.post("/api/backup").status_code == 401
    assert client.get("/api/backup").status_code == 401

    _login(client)
    client.post(
        "/api/users",
        json={"username": "op1", "password": "oppass123", "role": "operator"},
    )
    _login(client, "op1", "oppass123")
    assert client.post("/api/backup").status_code == 403
    assert client.get("/api/backup").status_code == 403
