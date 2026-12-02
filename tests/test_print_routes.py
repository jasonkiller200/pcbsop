"""M4 列印路由測試：工單單與 SOP 工作指示單（內容欄位、NG 標記、未發佈 404、權限）。"""
import base64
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


def _login(c, username="ralf", password="testpass123"):
    r = c.post("/api/login", json={"username": username, "password": password})
    assert r.status_code == 200
    return r.get_json()


def _create_operator(c, username, password="oppass123"):
    r = c.post(
        "/api/users",
        json={"username": username, "password": password, "role": "operator"},
    )
    assert r.status_code == 201
    return r.get_json()


def _setup_published_sop(c):
    sop = c.post("/api/sops", json={"title_zh": "列印測試 SOP", "machine_model": "PD-500"}).get_json()
    c.put(f"/api/sops/{sop['id']}", json={"title_en": "Print Test SOP"})
    st = c.post(
        f"/api/sops/{sop['id']}/steps",
        data={"title": "鎖固底座", "content": "以扭力扳手鎖緊", "client_uuid": f"pr-{sop['id']}"},
        content_type="multipart/form-data",
    ).get_json()
    c.put(
        f"/api/steps/{st['id']}",
        json={
            "title_en": "Fasten Base",
            "content_en": "Tighten with torque wrench",
            "warnings_zh": "勿超扭力",
            "tool": "扭力扳手",
            "spec": "12 N·m",
            "duration_min": 8,
        },
    )
    c.put(
        f"/api/steps/{st['id']}/check-items",
        json={
            "items": [
                {
                    "label_zh": "扭力值",
                    "label_en": "Torque",
                    "type": "number",
                    "unit": "N·m",
                    "min_value": 11.0,
                    "max_value": 13.0,
                    "required": True,
                }
            ]
        },
    )
    c.post(f"/api/sops/{sop['id']}/publish", json={"note": "v1 發佈"})
    return sop


def test_print_workorder_content_and_permissions(client):
    _login(client)
    sop = _setup_published_sop(client)
    _create_operator(client, "op1")
    _create_operator(client, "op2")

    # op1 開工單並核對步驟（故意填超容差觸發 NG + 傳一張存證照片）
    _login(client, "op1", "oppass123")
    wo = client.post(
        "/api/work-orders", json={"sop_id": sop["id"], "unit_serial": "SN-2026-88"}
    ).get_json()
    step = wo["steps"][0]
    ci_id = step["check_items"][0]["id"]
    b64 = base64.b64encode(b"\xff\xd8\xff\xe0img").decode("ascii")
    chk = client.post(
        f"/api/work-orders/{wo['id']}/steps/{step['step_id']}/check",
        json={
            "values": [{"check_item_id": ci_id, "value_text": "15.5"}],
            "photos": [{"name": "ev.jpg", "data_base64": b64}],
            "client_uuid": "print-chk-1",
        },
    )
    assert chk.status_code == 200
    client.post(f"/api/work-orders/{wo['id']}/complete", json={"result": "failed", "note": "扭力偏高"})

    # owner 可列印工單單
    r = client.get(f"/print/workorder/{wo['id']}")
    assert r.status_code == 200
    html = r.get_data(as_text=True)
    assert "裝配工單" in html
    assert "SN-2026-88" in html
    assert "列印測試 SOP" in html
    assert "v1" in html
    assert "鎖固底座" in html
    assert "Fasten Base" in html
    assert "15.5" in html
    assert "(NG)" in html
    assert 'class="ng"' in html
    assert "/media/" in html
    assert "扭力偏高" in html

    # 另一個 operator → 403
    _login(client, "op2", "oppass123")
    assert client.get(f"/print/workorder/{wo['id']}").status_code == 403

    # admin 可以列印任何工單
    _login(client, "ralf", "testpass123")
    assert client.get(f"/print/workorder/{wo['id']}").status_code == 200
    assert client.get("/print/workorder/9999").status_code == 404

    # 未登入 → 401
    client.post("/api/logout")
    assert client.get(f"/print/workorder/{wo['id']}").status_code == 401


def test_print_sop_published_and_unpublished(client):
    _login(client)
    # 未發佈 SOP → 404
    draft_sop = client.post("/api/sops", json={"title_zh": "草稿 SOP"}).get_json()
    assert client.get(f"/print/sop/{draft_sop['id']}").status_code == 404

    # 已發佈 SOP → 200，預設 current_revision
    sop = _setup_published_sop(client)
    r = client.get(f"/print/sop/{sop['id']}")
    assert r.status_code == 200
    html = r.get_data(as_text=True)
    assert "SOP 工作指示單" in html
    assert "列印測試 SOP" in html
    assert "PD-500" in html
    assert "v1" in html
    assert "鎖固底座" in html
    assert "Fasten Base" in html
    assert "扭力扳手" in html
    assert "12 N·m" in html
    assert "扭力值" in html

    # 指定 revision 查詢與不存在版本 404
    assert client.get(f"/print/sop/{sop['id']}?revision=1").status_code == 200
    assert client.get(f"/print/sop/{sop['id']}?revision=99").status_code == 404
    assert client.get(f"/print/sop/{sop['id']}?revision=abc").status_code == 404

    # operator 也可列印已發佈 SOP
    _create_operator(client, "op1")
    _login(client, "op1", "oppass123")
    assert client.get(f"/print/sop/{sop['id']}").status_code == 200

    # 未登入 → 401
    client.post("/api/logout")
    assert client.get(f"/print/sop/{sop['id']}").status_code == 401
