"""多人帳號審核、線外付費授權、私有 SOP 權限矩陣、SOP 刪除防呆、共同編輯樂觀鎖與 Git 版本差異／AI 發佈說明整合測試。"""
import base64
import io
import json
import os

import pytest

import config
from app import create_app
from app.controllers import translate_controller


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
    assert r.status_code == 200, r.get_json()
    return r.get_json()


def test_self_registration_approval_and_billing_privacy(client):
    # 1. 公開自行註冊（密碼過短或未填 Email → 400；正常註冊 → 201 pending；重複帳號/Email → 409）
    r_short = client.post("/api/register", json={"username": "alice", "password": "123", "email": "alice@example.com"})
    assert r_short.status_code == 400
    r_no_mail = client.post("/api/register", json={"username": "alice", "password": "alicepass1"})
    assert r_no_mail.status_code == 400

    r_reg = client.post(
        "/api/register",
        json={
            "username": "alice",
            "password": "alicepass1",
            "email": "alice@example.com",
            "display_name": "陳愛麗",
            "org_name": "精密機械一部",
            "contact_info": "ext-888",
        },
    )
    assert r_reg.status_code == 201
    alice_id = r_reg.get_json()["id"]

    r_dup = client.post(
        "/api/register",
        json={"username": "alice", "password": "alicepass1", "email": "other@example.com"},
    )
    assert r_dup.status_code == 409
    r_dup_mail = client.post(
        "/api/register",
        json={"username": "alice2", "password": "alicepass1", "email": "alice@example.com"},
    )
    assert r_dup_mail.status_code == 409

    # 2. 尚未審核前無法登入（403 account_pending）
    r_pending = client.post("/api/login", json={"username": "alice", "password": "alicepass1"})
    assert r_pending.status_code == 403
    assert r_pending.get_json()["code"] == "account_pending"

    # 3. 管理員登入後可看到待審核申請排在最前，並核准＋寫入線外對帳備註與授權配額
    _login(client)
    users = client.get("/api/users").get_json()
    assert users[0]["username"] == "alice"
    assert users[0]["status"] == "pending"

    # 管理員不可停用或降級自己
    me_admin = client.get("/api/me").get_json()
    assert client.put(f"/api/users/{me_admin['id']}", json={"role": "author"}).status_code == 409
    assert client.put(f"/api/users/{me_admin['id']}", json={"status": "suspended"}).status_code == 409

    r_approve = client.put(
        f"/api/users/{alice_id}",
        json={
            "status": "active",
            "expires_at": "2099-12-31",
            "max_sops": 2,
            "ai_enabled": True,
            "billing_note": "2026 年約已匯款末五碼 54321",
        },
    )
    assert r_approve.status_code == 200
    assert r_approve.get_json()["billing_note"] == "2026 年約已匯款末五碼 54321"

    # 4. Alice 審核開通後可登入，且一般使用者 /api/me 不洩漏管理員專屬 billing_note
    client.post("/api/logout")
    me_alice = _login(client, "alice", "alicepass1")
    assert me_alice["role"] == "author"
    assert me_alice["max_sops"] == 2
    assert me_alice["is_expired"] is False
    assert "billing_note" not in me_alice

    # 5. 管理員停權後，既有 Session 與再次登入皆被阻擋
    client.post("/api/logout")
    _login(client)
    assert client.put(f"/api/users/{alice_id}", json={"status": "suspended"}).status_code == 200
    client.post("/api/logout")
    r_susp = client.post("/api/login", json={"username": "alice", "password": "alicepass1"})
    assert r_susp.status_code == 403
    assert r_susp.get_json()["code"] == "account_suspended"


def test_paid_license_quotas_and_expired_grace_readonly(client):
    _login(client)
    u = client.post(
        "/api/users",
        json={
            "username": "quota_user",
            "password": "userpass123",
            "role": "author",
            "max_sops": 1,
            "ai_enabled": False,
            "expires_at": "2099-01-01",
        },
    ).get_json()

    client.post("/api/logout")
    _login(client, "quota_user", "userpass123")

    # 1. max_sops = 1：第 1 份成功，第 2 份回 403 quota_exceeded
    s1 = client.post("/api/sops", json={"title_zh": "第一份 SOP"})
    assert s1.status_code == 201
    sop_id = s1.get_json()["id"]

    s2 = client.post("/api/sops", json={"title_zh": "超額 SOP"})
    assert s2.status_code == 403
    assert s2.get_json()["code"] == "quota_exceeded"

    st = client.post(
        f"/api/sops/{sop_id}/steps",
        data={"title": "鎖附主軸", "content": "對角鎖緊"},
        content_type="multipart/form-data",
    ).get_json()
    assert client.post(f"/api/sops/{sop_id}/publish", json={"note": "v1"}).status_code == 200

    # 開立一筆工單（尚未過期時可正常執行）
    wo = client.post("/api/work-orders", json={"sop_id": sop_id, "unit_serial": "SN-1"}).get_json()

    # 2. ai_enabled = False：所有 AI 端點皆回 403 ai_disabled
    for path in (
        f"/api/steps/{st['id']}/polish",
        f"/api/steps/{st['id']}/translate",
        f"/api/steps/{st['id']}/check-items/translate",
        f"/api/sops/{sop_id}/translate-all",
        f"/api/sops/{sop_id}/ai-release-note",
    ):
        r_ai = client.post(path, json={})
        assert r_ai.status_code == 403
        assert r_ai.get_json()["code"] == "ai_disabled"
    r_sess = client.post("/api/ai/sessions", json={"sop_id": sop_id})
    assert r_sess.status_code == 403
    assert r_sess.get_json()["code"] == "ai_disabled"

    # 3. 將到期日改為過去日期 → 進入「寬限唯讀模式（Grace Read-Only）」
    client.post("/api/logout")
    _login(client)
    assert client.put(f"/api/users/{u['id']}", json={"expires_at": "2020-01-01", "max_sops": None}).status_code == 200

    client.post("/api/logout")
    me_exp = _login(client, "quota_user", "userpass123")
    assert me_exp["is_expired"] is True

    # 唯讀端點皆可正常存取（檢視清單、草稿、發佈版、列印、工單詳情與 CSV 匯出）
    assert client.get("/api/sops").status_code == 200
    assert client.get(f"/api/sops/{sop_id}").status_code == 200
    assert client.get(f"/api/sops/{sop_id}/published").status_code == 200
    assert client.get(f"/print/sop/{sop_id}").status_code == 200
    assert client.get(f"/api/work-orders/{wo['id']}").status_code == 200
    assert client.get(f"/api/work-orders/{wo['id']}/export.csv").status_code == 200

    # 寫入與執行端點皆回 403 license_expired
    assert client.post("/api/sops", json={"title_zh": "X"}).get_json()["code"] == "license_expired"
    assert client.put(f"/api/sops/{sop_id}", json={"title_zh": "Y"}).get_json()["code"] == "license_expired"
    assert client.post("/api/work-orders", json={"sop_id": sop_id}).get_json()["code"] == "license_expired"
    assert client.post(f"/api/work-orders/{wo['id']}/complete", json={"result": "passed"}).get_json()["code"] == "license_expired"


def test_private_sop_isolation_permission_matrix_and_optimistic_lock(client):
    _login(client)
    author_a = client.post(
        "/api/users",
        json={"username": "eng_a", "password": "password1", "display_name": "工程師 A", "role": "author"},
    ).get_json()
    author_b = client.post(
        "/api/users",
        json={"username": "eng_b", "password": "password1", "display_name": "工程師 B", "role": "author"},
    ).get_json()
    op_c = client.post(
        "/api/users",
        json={"username": "op_c", "password": "password1", "display_name": "作業員 C", "role": "operator"},
    ).get_json()

    # 1. 工程師 A 建立並發佈自己的私有 SOP
    client.post("/api/logout")
    _login(client, "eng_a", "password1")
    sop = client.post("/api/sops", json={"title_zh": "A 專屬機密製程", "machine_model": "CNC-X"}).get_json()
    sop_id = sop["id"]
    client.post(
        f"/api/sops/{sop_id}/steps",
        data={"title": "步驟一", "content": "初始規格"},
        content_type="multipart/form-data",
    )
    client.post(f"/api/sops/{sop_id}/publish", json={"note": "v1"})

    # 2. 預設私有：工程師 B 與作業員 C 完全看不到，也不可存取或開工單
    for uname in ("eng_b", "op_c"):
        client.post("/api/logout")
        _login(client, uname, "password1")
        assert client.get("/api/sops").get_json() == []
        assert client.get(f"/api/sops/{sop_id}").status_code == 404
        assert client.get(f"/api/sops/{sop_id}/published").status_code == 404
        assert client.get(f"/print/sop/{sop_id}").status_code == 403
        assert client.post("/api/work-orders", json={"sop_id": sop_id}).status_code == 403

    # 3. 管理員在後台設定權限：開放 B 為 execute（唯讀＋執行工單）、C 為 execute
    client.post("/api/logout")
    _login(client)
    r_perm = client.put(
        f"/api/sops/{sop_id}/permissions",
        json={
            "is_public": False,
            "grants": [
                {"user_id": author_b["id"], "access_level": "execute"},
                {"user_id": op_c["id"], "access_level": "execute"},
            ],
        },
    )
    assert r_perm.status_code == 200
    assert len(r_perm.get_json()["grants"]) == 2

    # B 現在可看到已發佈 SOP、列印與開工單，但仍不可讀取草稿或修改
    client.post("/api/logout")
    _login(client, "eng_b", "password1")
    b_list = client.get("/api/sops").get_json()
    assert len(b_list) == 1 and b_list[0]["my_access"] == "execute"
    assert client.get(f"/api/sops/{sop_id}/published").status_code == 200
    assert client.get(f"/print/sop/{sop_id}").status_code == 200
    assert client.get(f"/api/sops/{sop_id}").status_code == 404
    assert client.put(f"/api/sops/{sop_id}", json={"title_zh": "偷改"}).status_code == 403
    assert client.post("/api/work-orders", json={"sop_id": sop_id, "unit_serial": "B-01"}).status_code == 201

    # 4. 管理員將 B 升級為共同編輯（edit）
    client.post("/api/logout")
    _login(client)
    client.put(
        f"/api/sops/{sop_id}/permissions",
        json={
            "is_public": False,
            "grants": [{"user_id": author_b["id"], "access_level": "edit"}],
        },
    )

    # A 先讀取草稿步驟（記下舊的 updated_at）
    client.post("/api/logout")
    _login(client, "eng_a", "password1")
    draft_a = client.get(f"/api/sops/{sop_id}").get_json()
    draft_step = draft_a["steps"][0]
    stale_ts = draft_step["updated_at"]

    # B 共同編輯該步驟（成功更新，但 B 不是擁有者所以不可刪除整份 SOP）
    client.post("/api/logout")
    _login(client, "eng_b", "password1")
    assert client.delete(f"/api/sops/{sop_id}").status_code == 403
    r_b_save = client.put(
        f"/api/steps/{draft_step['id']}",
        json={"content_zh": "工程師 B 更新後的扭力 15 N·m", "expected_updated_at": stale_ts},
    )
    assert r_b_save.status_code == 200
    assert r_b_save.get_json()["updated_by_name"] == "工程師 B"
    latest_ts = r_b_save.get_json()["updated_at"]

    # 5. A 拿舊時間戳儲存 → 觸發 409 樂觀鎖衝突，回傳 B 的最新內容
    client.post("/api/logout")
    _login(client, "eng_a", "password1")
    r_conflict = client.put(
        f"/api/steps/{draft_step['id']}",
        json={"content_zh": "工程師 A 舊畫面內容", "expected_updated_at": stale_ts},
    )
    assert r_conflict.status_code == 409
    conflict_body = r_conflict.get_json()
    assert conflict_body["code"] == "conflict"
    assert conflict_body["latest_step"]["updated_by_name"] == "工程師 B"
    assert "15 N·m" in conflict_body["latest_step"]["content_zh"]

    # A 確認同步最新時間戳後再次儲存 → 200 成功
    r_override = client.put(
        f"/api/steps/{draft_step['id']}",
        json={"content_zh": "工程師 A 整合後最終版", "expected_updated_at": latest_ts},
    )
    assert r_override.status_code == 200
    assert r_override.get_json()["updated_by_name"] == "工程師 A"


def test_delete_sop_clean_and_workorder_force_guard(client):
    _login(client)
    author = client.post(
        "/api/users",
        json={"username": "del_owner", "password": "password1", "role": "author"},
    ).get_json()

    # 1. 無工單的 SOP：擁有者可直接刪除，且照片實體檔一併清理
    client.post("/api/logout")
    _login(client, "del_owner", "password1")
    s_clean = client.post("/api/sops", json={"title_zh": "待刪除空白工單 SOP"}).get_json()
    st_clean = client.post(
        f"/api/sops/{s_clean['id']}/steps",
        data={
            "title": "拍照步驟",
            "content": "說明",
            "photo": (io.BytesIO(b"\xff\xd8\xff\xe0cleanjpg"), "p.jpg"),
        },
        content_type="multipart/form-data",
    ).get_json()
    photo_file = os.path.join(config.MEDIA_DIR, st_clean["photo_names"][0])
    assert os.path.isfile(photo_file)

    r_del_ok = client.delete(f"/api/sops/{s_clean['id']}")
    assert r_del_ok.status_code == 200
    assert not os.path.isfile(photo_file)
    assert client.get(f"/api/sops/{s_clean['id']}").status_code == 404

    # 2. 含有歷史工單與存證照片的 SOP：預設回 409；一般擁有者不可 ?force=1；admin 可 ?force=1 強制清除
    s_wo = client.post("/api/sops", json={"title_zh": "已有生產紀錄 SOP"}).get_json()
    client.post(
        f"/api/sops/{s_wo['id']}/steps",
        data={"title": "檢驗步驟", "content": "確認"},
        content_type="multipart/form-data",
    )
    client.post(f"/api/sops/{s_wo['id']}/publish", json={"note": "v1"})
    wo = client.post("/api/work-orders", json={"sop_id": s_wo["id"], "unit_serial": "SN-DEL"}).get_json()
    b64 = base64.b64encode(b"\xff\xd8\xff\xe0wophoto").decode("ascii")
    chk = client.post(
        f"/api/work-orders/{wo['id']}/steps/{wo['steps'][0]['step_id']}/check",
        json={"values": [], "photos": [{"name": "ev.jpg", "data_base64": b64}]},
    ).get_json()
    wo_photo_path = os.path.join(config.MEDIA_DIR, chk["photo_names"][0])
    assert os.path.isfile(wo_photo_path)

    r_guard = client.delete(f"/api/sops/{s_wo['id']}")
    assert r_guard.status_code == 409
    assert r_guard.get_json()["code"] == "has_work_orders"
    assert r_guard.get_json()["work_order_count"] == 1
    assert r_guard.get_json()["can_force"] is False

    assert client.delete(f"/api/sops/{s_wo['id']}?force=1").status_code == 403

    # 管理員先打不帶 force 亦拿到 409 (can_force=True)，帶 ?force=1 則連同工單與存證照片完整刪除
    client.post("/api/logout")
    _login(client)
    r_adm_guard = client.delete(f"/api/sops/{s_wo['id']}")
    assert r_adm_guard.status_code == 409
    assert r_adm_guard.get_json()["can_force"] is True

    r_force = client.delete(f"/api/sops/{s_wo['id']}?force=1")
    assert r_force.status_code == 200
    assert r_force.get_json()["deleted_work_orders"] == 1
    assert not os.path.isfile(wo_photo_path)
    assert client.get(f"/api/work-orders/{wo['id']}").status_code == 404


def test_git_structured_diff_ai_release_note_and_draft_restore(client, monkeypatch):
    _login(client)
    sop = client.post("/api/sops", json={"title_zh": "Git 版控測試 SOP", "machine_model": "PD-900"}).get_json()
    sop_id = sop["id"]

    s1 = client.post(
        f"/api/sops/{sop_id}/steps",
        data={"title": "安裝底座", "content": "清潔花崗岩平台"},
        content_type="multipart/form-data",
    ).get_json()
    client.put(f"/api/steps/{s1['id']}", json={"spec": "10 N·m"})
    s2 = client.post(
        f"/api/sops/{sop_id}/steps",
        data={"title": "安裝舊護蓋", "content": "鎖上四顆螺絲"},
        content_type="multipart/form-data",
    ).get_json()

    # 發佈 v1
    assert client.post(f"/api/sops/{sop_id}/publish", json={"note": "v1 初版"}).status_code == 200

    # 剛發佈完時，v1 vs draft 應無差異
    diff_clean = client.get(f"/api/sops/{sop_id}/diff").get_json()
    assert diff_clean["has_changes"] is False
    assert diff_clean["summary"] == {"added": 0, "modified": 0, "deleted": 0, "unchanged": 2}

    # 在新草稿進行修改：刪除步驟 2、修改步驟 1 規格為 12 N·m、新增步驟 3 並調換順序
    draft_v2 = client.get(f"/api/sops/{sop_id}").get_json()
    d_s1, d_s2 = draft_v2["steps"][0], draft_v2["steps"][1]
    assert client.delete(f"/api/steps/{d_s2['id']}").status_code == 200
    assert client.put(f"/api/steps/{d_s1['id']}", json={"spec": "12 N·m"}).status_code == 200
    d_s3 = client.post(
        f"/api/sops/{sop_id}/steps",
        data={"title": "打千分表確認偏擺", "content": "偏擺小於 0.01 mm"},
        content_type="multipart/form-data",
    ).get_json()
    assert client.put(
        f"/api/sops/{sop_id}/steps/order",
        json={"order": [d_s3["id"], d_s1["id"]]},
    ).status_code == 200

    # 驗證結構化 Diff（透過 step_uid 精準追蹤移位後的步驟 1 修改，而非誤判刪除重建）
    diff = client.get(f"/api/sops/{sop_id}/diff").get_json()
    assert diff["has_changes"] is True
    assert diff["summary"] == {"added": 1, "modified": 1, "deleted": 1, "unchanged": 0}
    mod_step = [s for s in diff["steps"] if s["status"] == "modified"][0]
    assert mod_step["title_zh"] == "安裝底座"
    assert mod_step["reordered"] is True
    assert mod_step["base_seq"] == 1 and mod_step["target_seq"] == 2
    assert any(fc["field"] == "spec" and fc["before"] == "10 N·m" and fc["after"] == "12 N·m" for fc in mod_step["field_changes"])

    # 驗證 AI 自動產生修訂說明（Mock 本機 vLLM）
    captured_prompt = {}

    def fake_call_llm(payload, timeout=None):
        captured_prompt["user"] = json.loads(payload["messages"][1]["content"])
        return '{"note": "新增千分表偏擺量測步驟並移至首步，移除舊護蓋安裝步驟，並將底座鎖附扭力由 10 N·m 提升至 12 N·m。"}'

    monkeypatch.setattr(translate_controller, "call_llm", fake_call_llm)
    r_ai_note = client.post(f"/api/sops/{sop_id}/ai-release-note", json={})
    assert r_ai_note.status_code == 200
    note_text = r_ai_note.get_json()["note"]
    assert "12 N·m" in note_text
    assert captured_prompt["user"]["summary"]["modified"] == 1

    # 發佈為 v2
    assert client.post(f"/api/sops/{sop_id}/publish", json={"note": note_text}).status_code == 200

    # 測試一：在草稿亂改後，呼叫 /draft/restore（預設重置回最新正式版 v2）
    draft_after_v2 = client.get(f"/api/sops/{sop_id}").get_json()
    client.put(f"/api/steps/{draft_after_v2['steps'][0]['id']}", json={"title_zh": "誤改標題"})
    r_reset = client.post(f"/api/sops/{sop_id}/draft/restore", json={})
    assert r_reset.status_code == 200
    assert [s["title_zh"] for s in r_reset.get_json()["steps"]] == ["打千分表確認偏擺", "安裝底座"]

    # 測試二：指定歷史版號 revision=1 還原至草稿（Git checkout v1）
    r_rollback_v1 = client.post(f"/api/sops/{sop_id}/draft/restore", json={"revision": 1})
    assert r_rollback_v1.status_code == 200
    rb_steps = r_rollback_v1.get_json()["steps"]
    assert [s["title_zh"] for s in rb_steps] == ["安裝底座", "安裝舊護蓋"]
    assert rb_steps[0]["spec"] == "10 N·m"


def test_diff_and_ai_release_note_include_check_item_details(client, monkeypatch):
    _login(client)
    sop = client.post("/api/sops", json={"title_zh": "自檢表差異測試 SOP", "machine_model": "PD-500"}).get_json()
    sop_id = sop["id"]
    s1 = client.post(
        f"/api/sops/{sop_id}/steps",
        data={"title": "主軸組裝", "content": "依序安裝"},
        content_type="multipart/form-data",
    ).get_json()
    assert client.put(
        f"/api/steps/{s1['id']}/check-items",
        json={
            "items": [
                {"label_zh": "孔徑", "type": "number", "unit": "mm", "min_value": 0.78, "max_value": 0.82, "required": 1},
                {"label_zh": "外觀檢查", "type": "bool", "required": 1},
            ]
        },
    ).status_code == 200
    assert client.post(f"/api/sops/{sop_id}/publish", json={"note": "v1"}).status_code == 200

    # 情境 1：僅補齊自檢項目英文翻譯（label_en）也必須被 Diff 與 AI 註解偵測到
    draft = client.get(f"/api/sops/{sop_id}").get_json()
    d_step_id = draft["steps"][0]["id"]
    assert client.put(
        f"/api/steps/{d_step_id}/check-items",
        json={
            "items": [
                {"label_zh": "孔徑", "label_en": "Hole diameter", "type": "number", "unit": "mm", "min_value": 0.78, "max_value": 0.82, "required": 1},
                {"label_zh": "外觀檢查", "label_en": "Visual inspection", "type": "bool", "required": 1},
            ]
        },
    ).status_code == 200

    diff_en = client.get(f"/api/sops/{sop_id}/diff").get_json()
    assert diff_en["has_changes"] is True
    assert diff_en["summary"]["modified"] == 1
    st_diff = diff_en["steps"][0]
    assert st_diff["check_items_changed"] is True
    assert len(st_diff["check_item_changes"]) == 2
    assert any("Hole diameter" in c["after"] and c["status"] == "modified" for c in st_diff["check_item_changes"])

    # 情境 2：修改容差、刪除舊項、新增新項，確認 Diff 與 AI 註解 prompt 都包含完整細節
    assert client.put(
        f"/api/steps/{d_step_id}/check-items",
        json={
            "items": [
                {"label_zh": "孔徑", "label_en": "Hole diameter", "type": "number", "unit": "mm", "min_value": 0.79, "max_value": 0.81, "required": 1},
                {"label_zh": "偏擺量測", "label_en": "Runout check", "type": "number", "unit": "mm", "max_value": 0.01, "required": 1},
            ]
        },
    ).status_code == 200

    diff_full = client.get(f"/api/sops/{sop_id}/diff").get_json()
    changes = diff_full["steps"][0]["check_item_changes"]
    statuses = {c["status"] for c in changes}
    assert statuses == {"modified", "added", "deleted"}
    assert any(c["status"] == "modified" and "0.78~0.82" in c["before"] and "0.79~0.81" in c["after"] for c in changes)
    assert any(c["status"] == "added" and "偏擺量測" in c["after"] for c in changes)
    assert any(c["status"] == "deleted" and "外觀檢查" in c["before"] for c in changes)

    captured_prompt = {}

    def fake_call_llm(payload, timeout=None):
        captured_prompt["user"] = json.loads(payload["messages"][1]["content"])
        return '{"note": "主軸組裝自檢表收緊孔徑容差至 0.79~0.81 mm、新增偏擺量測並移除外觀檢查。"}'

    monkeypatch.setattr(translate_controller, "call_llm", fake_call_llm)
    r_note = client.post(f"/api/sops/{sop_id}/ai-release-note", json={})
    assert r_note.status_code == 200
    ai_ci_changes = captured_prompt["user"]["changed_steps"][0]["check_item_changes"]
    assert len(ai_ci_changes) == 3
    assert any("0.79~0.81" in c["after"] for c in ai_ci_changes)
    assert any("偏擺量測" in c["after"] for c in ai_ci_changes)
    assert any("外觀檢查" in c["before"] for c in ai_ci_changes)

