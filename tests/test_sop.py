"""SOP / 步驟端點（M1 現場捕捉）。"""
import io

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


def _login(c):
    c.post("/api/login", json={"username": "ralf", "password": "testpass123"})


def test_unauthenticated_denied(client):
    assert client.get("/api/sops").status_code == 401


def test_operator_cannot_create(client):
    _login(client)
    from app.models import user as um
    um.create_user(config.DB_PATH, "op1", "password123", role="operator")
    client.post("/api/logout")
    client.post("/api/login", json={"username": "op1", "password": "password123"})
    assert client.post("/api/sops", json={"title_zh": "X"}).status_code == 403


def test_sop_create_and_list(client):
    _login(client)
    r = client.post("/api/sops", json={"title_zh": "鑽孔機主軸裝配", "machine_model": "PD-200"})
    assert r.status_code == 201
    sop = r.get_json()
    assert sop["status"] == "draft"
    assert sop["current_revision"] == 0
    lst = client.get("/api/sops").get_json()
    assert any(s["id"] == sop["id"] for s in lst)


def test_add_step_and_idempotent_client_uuid(client):
    _login(client)
    sop = client.post("/api/sops", json={"title_zh": "T"}).get_json()
    fd = {"title": "步驟一", "content": "安裝軸承", "client_uuid": "uuid-123"}
    r1 = client.post(f"/api/sops/{sop['id']}/steps", data=fd,
                     content_type="multipart/form-data")
    assert r1.status_code == 201
    step1 = r1.get_json()
    assert step1["seq"] == 1
    # 同一 client_uuid 重傳 → 冪等：回 200 與同一 id
    r2 = client.post(f"/api/sops/{sop['id']}/steps", data=fd,
                     content_type="multipart/form-data")
    assert r2.status_code == 200
    assert r2.get_json()["id"] == step1["id"]
    steps = client.get(f"/api/sops/{sop['id']}").get_json()["steps"]
    assert len(steps) == 1


def test_add_step_sequencing(client):
    _login(client)
    sop = client.post("/api/sops", json={"title_zh": "T"}).get_json()
    for i, t in enumerate(["A", "B", "C"], 1):
        r = client.post(f"/api/sops/{sop['id']}/steps",
                        data={"title": t, "content": "", "client_uuid": f"u{i}"},
                        content_type="multipart/form-data")
        assert r.status_code == 201
        assert r.get_json()["seq"] == i


def test_add_step_with_photo(client, tmp_path):
    _login(client)
    sop = client.post("/api/sops", json={"title_zh": "T"}).get_json()
    data = {
        "title": "帶照步驟",
        "content": "",
        "photo": (io.BytesIO(b"\xff\xd8\xff\xe0fakejpg"), "a b.png"),
    }
    r = client.post(f"/api/sops/{sop['id']}/steps", data=data,
                    content_type="multipart/form-data")
    assert r.status_code == 201
    names = r.get_json()["photo_names"]
    assert len(names) == 1
    import os
    assert os.path.exists(str(tmp_path / "media" / names[0]))


def test_delete_step_removes_photo(client, tmp_path):
    _login(client)
    sop = client.post("/api/sops", json={"title_zh": "T"}).get_json()
    r = client.post(
        f"/api/sops/{sop['id']}/steps",
        data={"title": "A", "content": "", "client_uuid": "u1",
              "photo": (io.BytesIO(b"img"), "x.jpg")},
        content_type="multipart/form-data",
    )
    step = r.get_json()
    import os
    path = str(tmp_path / "media" / step["photo_names"][0])
    assert os.path.exists(path)
    assert client.delete(f"/api/steps/{step['id']}").status_code == 200
    assert not os.path.exists(path)
    assert client.get(f"/api/sops/{sop['id']}").get_json()["steps"] == []


def test_update_step(client):
    _login(client)
    sop = client.post("/api/sops", json={"title_zh": "T"}).get_json()
    st = client.post(f"/api/sops/{sop['id']}/steps",
                     data={"title": "A", "content": "", "client_uuid": "u1"},
                     content_type="multipart/form-data").get_json()
    r = client.put(f"/api/steps/{st['id']}",
                   json={"title_zh": "A2", "content_zh": "新內容"})
    assert r.status_code == 200
    assert r.get_json()["title_zh"] == "A2"
    assert r.get_json()["content_zh"] == "新內容"


def test_get_sop_404(client):
    _login(client)
    assert client.get("/api/sops/999").status_code == 404