"""多專家審查修復項目回歸測試（安全邊界、歷史修訂鎖定、單邊容差、CSV 注入與備份）。"""
import io
import uuid

import pytest

import config
from app import create_app
from app.models import sop as sop_model
from app.models import user as user_model
from app.models.workorder import build_work_order_csv


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "DB_PATH", str(tmp_path / "test.db"))
    monkeypatch.setattr(config, "MEDIA_DIR", str(tmp_path / "media"))
    monkeypatch.setattr(config, "BACKUP_DIR", str(tmp_path / "backups"))
    monkeypatch.setattr(config, "SECRET_FILE", str(tmp_path / ".secret_key"))
    app = create_app()
    app.config["TESTING"] = True
    return app.test_client()


def _login(client, username="ralf", password="changeme123"):
    r = client.post("/api/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.get_json()
    return r.get_json()


def test_debug_capture_removed_and_api_404_is_json(client):
    r = client.post("/api/debug-capture", json={"hello": "world"})
    assert r.status_code == 404
    assert r.is_json


def test_media_requires_auth_and_tenant_access(client):
    _login(client)
    sop = client.post("/api/sops", json={"title_zh": "私有 SOP"}).get_json()
    step = client.post(
        f"/api/sops/{sop['id']}/steps",
        data={
            "title": "拍照步驟",
            "photo": (io.BytesIO(b"\xff\xd8\xff\xe0testjpg"), "a.jpg"),
        },
        content_type="multipart/form-data",
    ).get_json()
    fname = step["photo_names"][0]

    # Admin 可讀取
    assert client.get(f"/media/{fname}").status_code == 200

    # 未登入回 401
    client.post("/api/logout")
    assert client.get(f"/media/{fname}").status_code == 401

    # 其他沒有該 SOP 權限的帳號回 403
    user_model.create_user(config.DB_PATH, "other_author", "secret123", display_name="Other", role="author")
    _login(client, "other_author", "secret123")
    assert client.get(f"/media/{fname}").status_code == 403


def test_published_revision_steps_are_immutable(client):
    _login(client)
    sop = client.post("/api/sops", json={"title_zh": "鎖定測試 SOP"}).get_json()
    draft_step = client.post(
        f"/api/sops/{sop['id']}/steps",
        data={"title": "步驟一", "content": "初版"},
        content_type="multipart/form-data",
    ).get_json()
    pub = client.post(f"/api/sops/{sop['id']}/publish", json={"note": "v1"})
    assert pub.status_code == 200

    # 取得已發佈 v1 的步驟 ID
    v1 = sop_model.get_published_sop(config.DB_PATH, sop["id"])
    pub_step_id = v1["steps"][0]["id"]

    # 任何寫入／刪除／改自檢項目皆須回 409
    r_upd = client.put(f"/api/steps/{pub_step_id}", json={"title_zh": "竄改"})
    assert r_upd.status_code == 409

    r_ci = client.put(
        f"/api/steps/{pub_step_id}/check-items",
        json={"items": [{"label_zh": "竄改", "type": "bool", "required": True}]},
    )
    assert r_ci.status_code == 409

    r_del = client.delete(f"/api/steps/{pub_step_id}")
    assert r_del.status_code == 409

    # 新草稿步驟仍可正常編輯
    draft = client.get(f"/api/sops/{sop['id']}").get_json()
    new_draft_step_id = draft["steps"][0]["id"]
    assert new_draft_step_id != pub_step_id or draft_step["id"] == pub_step_id
    r_ok = client.put(f"/api/steps/{new_draft_step_id}", json={"title_zh": "草稿更新"})
    assert r_ok.status_code == 200


def test_cross_tenant_client_uuid_idor_blocked(client):
    _login(client)
    sop_a = client.post("/api/sops", json={"title_zh": "Admin 私有 SOP"}).get_json()
    shared_uuid = str(uuid.uuid4())
    r1 = client.post(
        f"/api/sops/{sop_a['id']}/steps",
        data={"title": "機密步驟", "client_uuid": shared_uuid},
        content_type="multipart/form-data",
    )
    assert r1.status_code == 201

    user_model.create_user(config.DB_PATH, "alice", "secret123", display_name="Alice", role="author")
    client.post("/api/logout")
    _login(client, "alice", "secret123")
    sop_b = client.post("/api/sops", json={"title_zh": "Alice SOP"}).get_json()

    # Alice 嘗試用相同 client_uuid 讀取 Admin 步驟 -> 必須 409
    r2 = client.post(
        f"/api/sops/{sop_b['id']}/steps",
        data={"title": "探測", "client_uuid": shared_uuid},
        content_type="multipart/form-data",
    )
    assert r2.status_code == 409


def test_one_sided_numeric_tolerance_and_invalid_bounds(client):
    _login(client)
    sop = client.post("/api/sops", json={"title_zh": "偏擺檢驗 SOP"}).get_json()
    step = client.post(
        f"/api/sops/{sop['id']}/steps",
        data={"title": "主軸偏擺量測"},
        content_type="multipart/form-data",
    ).get_json()

    # min > max 須被拒絕
    r_bad = client.put(
        f"/api/steps/{step['id']}/check-items",
        json={"items": [{"label_zh": "錯範圍", "type": "number", "min_value": 10, "max_value": 5}]},
    )
    assert r_bad.status_code == 400

    # 僅設上限（max_value=0.01）與僅設下限（min_value=5.0）
    r_ci = client.put(
        f"/api/steps/{step['id']}/check-items",
        json={
            "items": [
                {"label_zh": "偏擺上限", "type": "number", "unit": "mm", "max_value": 0.01, "required": True},
                {"label_zh": "扭力下限", "type": "number", "unit": "Nm", "min_value": 5.0, "required": True},
            ]
        },
    )
    assert r_ci.status_code == 200
    assert client.post(f"/api/sops/{sop['id']}/publish", json={"note": "v1"}).status_code == 200

    wo = client.post(
        "/api/work-orders",
        json={"sop_id": sop["id"], "unit_serial": "SN-001"},
    ).get_json()
    wo_step = wo["steps"][0]
    ci_max = wo_step["check_items"][0]
    ci_min = wo_step["check_items"][1]

    # 0.02 超上限 -> NG (passed=0); 6.0 符下限 -> OK (passed=1)
    r_chk = client.post(
        f"/api/work-orders/{wo['id']}/steps/{wo_step['step_id']}/check",
        json={
            "values": [
                {"check_item_id": ci_max["id"], "value_text": "0.02"},
                {"check_item_id": ci_min["id"], "value_text": "6.0"},
            ]
        },
    )
    assert r_chk.status_code == 200
    cv_by_id = {cv["check_item_id"]: cv for cv in r_chk.get_json()["check_values"]}
    assert cv_by_id[ci_max["id"]]["passed"] == 0
    assert cv_by_id[ci_min["id"]]["passed"] == 1


def test_csv_formula_injection_escaped():
    csv_bytes = build_work_order_csv({
        "id": 1,
        "unit_serial": "=CMD|' /C calc'!A0",
        "sop_title_zh": "+1+1",
        "revision": 1,
        "operator_name": "@admin",
        "status": "passed",
        "note": "-danger",
        "steps": [
            {
                "seq": 1,
                "title_zh": "Step 1",
                "checked_at": "2026-12-18T10:00:00",
                "check_items": [],
                "check_values": [],
            }
        ],
    })
    text = csv_bytes.decode("utf-8-sig")
    assert "'=CMD" in text
    assert "'+1+1" in text
    assert "'@admin" in text
    assert "'-danger" in text
