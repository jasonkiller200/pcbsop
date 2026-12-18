"""M3 測試：已發佈 SOP、工單鎖版、門控、容差與布林判定、照片存證、冪等、結案、CSV、角色權限與使用者管理。"""
import base64
import csv
import io
import os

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


def _create_user(c, username, password="oppass123", role="operator",
                 display_name=None, preferred_lang="zh"):
    r = c.post(
        "/api/users",
        json={
            "username": username,
            "password": password,
            "display_name": display_name or username,
            "role": role,
            "preferred_lang": preferred_lang,
        },
    )
    assert r.status_code == 201
    return r.get_json()


def _create_published_sop(c):
    """建立含 2 步驟與多種自檢項目的 SOP 並發佈為 v1。"""
    sop = c.post("/api/sops", json={"title_zh": "鑽孔機主軸裝配", "machine_model": "PD-200"}).get_json()
    s1 = c.post(
        f"/api/sops/{sop['id']}/steps",
        data={
            "title": "安裝軸承",
            "content": "清潔並壓入主軸軸承",
            "client_uuid": f"s1-{sop['id']}",
            "photo": (io.BytesIO(b"\xff\xd8\xff\xe0jpg1"), "ref1.jpg"),
        },
        content_type="multipart/form-data",
    ).get_json()
    c.put(
        f"/api/steps/{s1['id']}",
        json={"title_en": "Install Bearing", "content_en": "Clean and press bearing"},
    )
    c.put(
        f"/api/steps/{s1['id']}/check-items",
        json={
            "items": [
                {
                    "label_zh": "孔徑",
                    "label_en": "Hole diameter",
                    "type": "number",
                    "unit": "mm",
                    "min_value": 0.78,
                    "max_value": 0.82,
                    "required": True,
                },
                {
                    "label_zh": "外觀檢查",
                    "label_en": "Visual check",
                    "type": "bool",
                    "required": True,
                },
                {
                    "label_zh": "單邊扭力",
                    "type": "number",
                    "unit": "N·m",
                    "min_value": 10.0,
                    "required": False,
                },
                {
                    "label_zh": "備註文字",
                    "type": "text",
                    "required": False,
                },
            ]
        },
    )

    s2 = c.post(
        f"/api/sops/{sop['id']}/steps",
        data={"title": "鎖附端蓋", "content": "對角鎖緊螺絲", "client_uuid": f"s2-{sop['id']}"},
        content_type="multipart/form-data",
    ).get_json()
    c.put(
        f"/api/steps/{s2['id']}/check-items",
        json={
            "items": [
                {"label_zh": "端蓋定位", "type": "bool", "required": True},
            ]
        },
    )

    pub = c.post(f"/api/sops/{sop['id']}/publish", json={"note": "v1 發佈"})
    assert pub.status_code == 200
    published = c.get(f"/api/sops/{sop['id']}/published").get_json()
    return sop, published


# 1. published：未發佈 404；已發佈回正確修訂/步驟/自檢項目
def test_published_sop_endpoint(client):
    _login(client)
    draft_sop = client.post("/api/sops", json={"title_zh": "未發佈草稿"}).get_json()
    assert client.get(f"/api/sops/{draft_sop['id']}/published").status_code == 404
    assert client.get("/api/sops/9999/published").status_code == 404

    sop, pub = _create_published_sop(client)
    assert pub["revision"] == 1
    assert pub["sop"]["id"] == sop["id"]
    assert len(pub["steps"]) == 2
    assert pub["steps"][0]["title_zh"] == "安裝軸承"
    assert len(pub["steps"][0]["photo_names"]) == 1
    assert [ci["label_zh"] for ci in pub["steps"][0]["check_items"]] == [
        "孔徑", "外觀檢查", "單邊扭力", "備註文字"
    ]

    # operator 也可讀取 published
    _create_user(client, "op_pub")
    client.post("/api/logout")
    _login(client, "op_pub", "oppass123")
    r_op = client.get(f"/api/sops/{sop['id']}/published")
    assert r_op.status_code == 200
    assert r_op.get_json()["revision"] == 1


# 2. 開工單：鎖定修訂（開工單後再發佈 v2，工單仍用 v1 步驟）；未發佈 SOP 400
def test_create_work_order_locks_revision_and_rejects_unpublished(client):
    _login(client)
    draft_sop = client.post("/api/sops", json={"title_zh": "草稿 SOP"}).get_json()
    r_unpub = client.post("/api/work-orders", json={"sop_id": draft_sop["id"], "unit_serial": "SN-0"})
    assert r_unpub.status_code == 400

    sop, pub_v1 = _create_published_sop(client)
    r_wo = client.post("/api/work-orders", json={"sop_id": sop["id"], "unit_serial": "WO-001"})
    assert r_wo.status_code == 201
    wo = r_wo.get_json()
    assert wo["revision"] == 1
    assert wo["unit_serial"] == "WO-001"
    assert wo["status"] == "in_progress"
    assert [s["title_zh"] for s in wo["steps"]] == ["安裝軸承", "鎖附端蓋"]
    assert all(s["status"] == "pending" for s in wo["steps"])

    # 修改草稿並發佈 v2（改名 + 新增第 3 步）
    draft = client.get(f"/api/sops/{sop['id']}").get_json()
    client.put(f"/api/steps/{draft['steps'][0]['id']}", json={"title_zh": "v2 新軸承步驟"})
    client.post(
        f"/api/sops/{sop['id']}/steps",
        data={"title": "v2 新增第三步", "content": "測試", "client_uuid": "v2-s3"},
        content_type="multipart/form-data",
    )
    assert client.post(f"/api/sops/{sop['id']}/publish", json={"note": "v2"}).status_code == 200

    # 原工單仍鎖定 v1 的 2 個步驟
    wo_after = client.get(f"/api/work-orders/{wo['id']}").get_json()
    assert wo_after["revision"] == 1
    assert len(wo_after["steps"]) == 2
    assert wo_after["steps"][0]["title_zh"] == "安裝軸承"
    assert wo_after["steps"][0]["step_id"] == pub_v1["steps"][0]["id"]


# 3. 門控：跳過步驟 1 直接核對步驟 2 → 409；順序核對 200
def test_step_gating(client):
    _login(client)
    sop, _ = _create_published_sop(client)
    wo = client.post("/api/work-orders", json={"sop_id": sop["id"], "unit_serial": "G-1"}).get_json()
    s1, s2 = wo["steps"][0], wo["steps"][1]
    s1_ci = {ci["label_zh"]: ci["id"] for ci in s1["check_items"]}
    s2_ci = {ci["label_zh"]: ci["id"] for ci in s2["check_items"]}

    # 跳過步驟 1 直接核對步驟 2 → 409
    r_skip = client.post(
        f"/api/work-orders/{wo['id']}/steps/{s2['step_id']}/check",
        json={"values": [{"check_item_id": s2_ci["端蓋定位"], "value_text": "1"}]},
    )
    assert r_skip.status_code == 409
    assert "前一步未完成" in r_skip.get_json()["error"]

    # 先核對步驟 1 → 200
    r1 = client.post(
        f"/api/work-orders/{wo['id']}/steps/{s1['step_id']}/check",
        json={
            "values": [
                {"check_item_id": s1_ci["孔徑"], "value_text": "0.80"},
                {"check_item_id": s1_ci["外觀檢查"], "value_text": "1"},
            ]
        },
    )
    assert r1.status_code == 200
    assert r1.get_json()["status"] == "checked"

    # 再核對步驟 2 → 200
    r2 = client.post(
        f"/api/work-orders/{wo['id']}/steps/{s2['step_id']}/check",
        json={"values": [{"check_item_id": s2_ci["端蓋定位"], "value_text": "1"}]},
    )
    assert r2.status_code == 200
    assert r2.get_json()["status"] == "checked"


# 4. 必填缺失 → 400
def test_missing_required_check_value_returns_400(client):
    _login(client)
    sop, _ = _create_published_sop(client)
    wo = client.post("/api/work-orders", json={"sop_id": sop["id"]}).get_json()
    s1 = wo["steps"][0]
    s1_ci = {ci["label_zh"]: ci["id"] for ci in s1["check_items"]}

    # 只送孔徑、漏掉必填「外觀檢查」
    r = client.post(
        f"/api/work-orders/{wo['id']}/steps/{s1['step_id']}/check",
        json={"values": [{"check_item_id": s1_ci["孔徑"], "value_text": "0.80"}]},
    )
    assert r.status_code == 400
    assert "缺少必填自檢值" in r.get_json()["error"]

    # 送空字串亦視為缺失
    r_empty = client.post(
        f"/api/work-orders/{wo['id']}/steps/{s1['step_id']}/check",
        json={
            "values": [
                {"check_item_id": s1_ci["孔徑"], "value_text": "   "},
                {"check_item_id": s1_ci["外觀檢查"], "value_text": "1"},
            ]
        },
    )
    assert r_empty.status_code == 400


# 5. 容差：number 超上/下限 → passed=0、在範圍 → passed=1（單邊無限制與 text → passed=None）
def test_number_tolerance_and_single_sided_and_text(client):
    _login(client)
    sop, _ = _create_published_sop(client)

    def _run_with_val(num_str):
        wo = client.post("/api/work-orders", json={"sop_id": sop["id"]}).get_json()
        s1 = wo["steps"][0]
        ci = {c["label_zh"]: c["id"] for c in s1["check_items"]}
        r = client.post(
            f"/api/work-orders/{wo['id']}/steps/{s1['step_id']}/check",
            json={
                "values": [
                    {"check_item_id": ci["孔徑"], "value_text": num_str},
                    {"check_item_id": ci["外觀檢查"], "value_text": "1"},
                    {"check_item_id": ci["單邊扭力"], "value_text": "5.0"},
                    {"check_item_id": ci["備註文字"], "value_text": "批次A"},
                ]
            },
        )
        assert r.status_code == 200
        return {v["check_item_id"]: v for v in r.get_json()["check_values"]}, ci

    # 超上限（> 0.82）→ passed=0（值仍存）
    res_high, ci = _run_with_val("0.85")
    assert res_high[ci["孔徑"]]["passed"] == 0
    assert res_high[ci["孔徑"]]["value_text"] == "0.85"
    # 單邊上限/下限（min=10.0, 實測 5.0）→ passed=0 (NG)；text → passed=None
    assert res_high[ci["單邊扭力"]]["passed"] == 0
    assert res_high[ci["備註文字"]]["passed"] is None

    # 超下限（< 0.78）→ passed=0
    res_low, ci = _run_with_val("0.75")
    assert res_low[ci["孔徑"]]["passed"] == 0

    # 在範圍內（0.78 ~ 0.82，含邊界）→ passed=1
    res_ok, ci = _run_with_val("0.80")
    assert res_ok[ci["孔徑"]]["passed"] == 1
    res_edge, ci = _run_with_val("0.78")
    assert res_edge[ci["孔徑"]]["passed"] == 1


# 6. bool：'1'→OK (passed=1) / '0'→NG (passed=0)
def test_bool_check_item_evaluation(client):
    _login(client)
    sop, _ = _create_published_sop(client)

    wo1 = client.post("/api/work-orders", json={"sop_id": sop["id"]}).get_json()
    s1 = wo1["steps"][0]
    ci = {c["label_zh"]: c["id"] for c in s1["check_items"]}
    r_ok = client.post(
        f"/api/work-orders/{wo1['id']}/steps/{s1['step_id']}/check",
        json={
            "values": [
                {"check_item_id": ci["孔徑"], "value_text": "0.80"},
                {"check_item_id": ci["外觀檢查"], "value_text": "1"},
            ]
        },
    ).get_json()
    by_ci = {v["check_item_id"]: v for v in r_ok["check_values"]}
    assert by_ci[ci["外觀檢查"]]["passed"] == 1
    assert by_ci[ci["外觀檢查"]]["value_text"] == "1"

    wo2 = client.post("/api/work-orders", json={"sop_id": sop["id"]}).get_json()
    s1_2 = wo2["steps"][0]
    r_ng = client.post(
        f"/api/work-orders/{wo2['id']}/steps/{s1_2['step_id']}/check",
        json={
            "values": [
                {"check_item_id": ci["孔徑"], "value_text": "0.80"},
                {"check_item_id": ci["外觀檢查"], "value_text": "0"},
            ]
        },
    ).get_json()
    by_ci2 = {v["check_item_id"]: v for v in r_ng["check_values"]}
    assert by_ci2[ci["外觀檢查"]]["passed"] == 0
    assert by_ci2[ci["外觀檢查"]]["value_text"] == "0"


# 7. 照片：base64 → 磁碟存在、檔名消毒、photo_names 記錄
def test_check_step_base64_photo_saved_and_sanitized(client, tmp_path):
    _login(client)
    sop, _ = _create_published_sop(client)
    wo = client.post("/api/work-orders", json={"sop_id": sop["id"]}).get_json()
    s1 = wo["steps"][0]
    ci = {c["label_zh"]: c["id"] for c in s1["check_items"]}

    raw_bytes = b"\xff\xd8\xff\xe0fake-evidence-jpeg"
    b64_data = "data:image/jpeg;base64," + base64.b64encode(raw_bytes).decode("ascii")

    r = client.post(
        f"/api/work-orders/{wo['id']}/steps/{s1['step_id']}/check",
        json={
            "values": [
                {"check_item_id": ci["孔徑"], "value_text": "0.80"},
                {"check_item_id": ci["外觀檢查"], "value_text": "1"},
            ],
            "photos": [{"name": "../../evil photo!@#.png", "data_base64": b64_data}],
            "client_uuid": "photo-uuid-1",
        },
    )
    assert r.status_code == 200
    body = r.get_json()
    assert len(body["photo_names"]) == 1
    saved = body["photo_names"][0]
    assert ".." not in saved
    assert "/" not in saved and "\\" not in saved and " " not in saved
    assert saved.endswith(".png")
    disk_path = tmp_path / "media" / saved
    assert disk_path.exists()
    assert disk_path.read_bytes() == raw_bytes


# 8. client_uuid 冪等：同 check 重發 → 不重複寫、回 200
def test_check_step_client_uuid_idempotent(client, tmp_path):
    _login(client)
    sop, _ = _create_published_sop(client)
    wo = client.post("/api/work-orders", json={"sop_id": sop["id"]}).get_json()
    s1 = wo["steps"][0]
    ci = {c["label_zh"]: c["id"] for c in s1["check_items"]}

    b64 = base64.b64encode(b"img-bytes").decode("ascii")
    payload = {
        "values": [
            {"check_item_id": ci["孔徑"], "value_text": "0.80"},
            {"check_item_id": ci["外觀檢查"], "value_text": "1"},
        ],
        "photos": [{"name": "ev.jpg", "data_base64": b64}],
        "client_uuid": "idem-uuid-001",
    }

    r1 = client.post(f"/api/work-orders/{wo['id']}/steps/{s1['step_id']}/check", json=payload)
    assert r1.status_code == 200
    res1 = r1.get_json()
    media_files_after_1 = set(os.listdir(tmp_path / "media"))

    # 重送相同 client_uuid（即使 payload 改值也不應重寫或再寫一張照片）
    payload_retry = {
        "values": [
            {"check_item_id": ci["孔徑"], "value_text": "0.99"},
            {"check_item_id": ci["外觀檢查"], "value_text": "0"},
        ],
        "photos": [{"name": "ev2.jpg", "data_base64": b64}],
        "client_uuid": "idem-uuid-001",
    }
    r2 = client.post(f"/api/work-orders/{wo['id']}/steps/{s1['step_id']}/check", json=payload_retry)
    assert r2.status_code == 200
    res2 = r2.get_json()
    assert res2["checked_at"] == res1["checked_at"]
    assert res2["photo_names"] == res1["photo_names"]
    assert set(os.listdir(tmp_path / "media")) == media_files_after_1
    vals = {v["check_item_id"]: v["value_text"] for v in res2["check_values"]}
    assert vals[ci["孔徑"]] == "0.80"


# 9. 結案：未全核對就 passed → 409；failed 可提前；已結案再結案 409
def test_complete_work_order_rules(client):
    _login(client)
    sop, _ = _create_published_sop(client)

    # 9a. 未全核對就 passed → 409
    wo1 = client.post("/api/work-orders", json={"sop_id": sop["id"], "unit_serial": "C-1"}).get_json()
    r_premature = client.post(f"/api/work-orders/{wo1['id']}/complete", json={"result": "passed"})
    assert r_premature.status_code == 409

    # 核對全部步驟後 passed → 200
    s1, s2 = wo1["steps"][0], wo1["steps"][1]
    c1 = {c["label_zh"]: c["id"] for c in s1["check_items"]}
    c2 = {c["label_zh"]: c["id"] for c in s2["check_items"]}
    client.post(
        f"/api/work-orders/{wo1['id']}/steps/{s1['step_id']}/check",
        json={"values": [{"check_item_id": c1["孔徑"], "value_text": "0.80"}, {"check_item_id": c1["外觀檢查"], "value_text": "1"}]},
    )
    client.post(
        f"/api/work-orders/{wo1['id']}/steps/{s2['step_id']}/check",
        json={"values": [{"check_item_id": c2["端蓋定位"], "value_text": "1"}]},
    )
    r_pass = client.post(
        f"/api/work-orders/{wo1['id']}/complete",
        json={"result": "passed", "note": "全數合格"},
    )
    assert r_pass.status_code == 200
    done = r_pass.get_json()
    assert done["status"] == "passed"
    assert done["finished_at"] is not None
    assert done["note"] == "全數合格"

    # 已結案再結案 → 409
    assert client.post(
        f"/api/work-orders/{wo1['id']}/complete", json={"result": "failed"}
    ).status_code == 409

    # 9b. failed 可提前結案（無須完成所有步驟）
    wo2 = client.post("/api/work-orders", json={"sop_id": sop["id"], "unit_serial": "C-2"}).get_json()
    r_fail = client.post(
        f"/api/work-orders/{wo2['id']}/complete",
        json={"result": "failed", "note": "軸承缺料"},
    )
    assert r_fail.status_code == 200
    assert r_fail.get_json()["status"] == "failed"
    assert r_fail.get_json()["note"] == "軸承缺料"
    # 再結案一樣 409
    assert client.post(
        f"/api/work-orders/{wo2['id']}/complete", json={"result": "failed"}
    ).status_code == 409


# 10. CSV：row 數 = 步驟數、含 BOM、NG 標記、動態自檢欄
def test_export_csv_format_bom_ng_and_dynamic_columns(client):
    _login(client)
    sop, _ = _create_published_sop(client)
    wo = client.post("/api/work-orders", json={"sop_id": sop["id"], "unit_serial": "CSV-001"}).get_json()
    s1, s2 = wo["steps"][0], wo["steps"][1]
    c1 = {c["label_zh"]: c["id"] for c in s1["check_items"]}
    c2 = {c["label_zh"]: c["id"] for c in s2["check_items"]}

    # 步驟 1 刻意輸入超容差 0.90（NG）與 bool 1（OK）
    client.post(
        f"/api/work-orders/{wo['id']}/steps/{s1['step_id']}/check",
        json={
            "values": [
                {"check_item_id": c1["孔徑"], "value_text": "0.90"},
                {"check_item_id": c1["外觀檢查"], "value_text": "1"},
            ]
        },
    )
    client.post(
        f"/api/work-orders/{wo['id']}/steps/{s2['step_id']}/check",
        json={"values": [{"check_item_id": c2["端蓋定位"], "value_text": "0"}]},
    )
    client.post(
        f"/api/work-orders/{wo['id']}/complete",
        json={"result": "failed", "note": "孔徑超差"},
    )

    r = client.get(f"/api/work-orders/{wo['id']}/export.csv")
    assert r.status_code == 200
    raw = r.data
    # 必須含 UTF-8 BOM
    assert raw.startswith(b"\xef\xbb\xbf")

    text = raw.decode("utf-8-sig")
    rows = list(csv.reader(io.StringIO(text)))
    header = rows[0]
    data_rows = rows[1:]

    # row 數 = 步驟數（2）
    assert len(data_rows) == 2

    # 欄位包含固定欄 + 動態自檢欄（孔徑、外觀檢查、單邊扭力、備註文字、端蓋定位）+ 結論 + 備註
    assert header[:8] == ["工單號", "機台編號", "SOP標題", "修訂版", "操作者", "步驟序", "步驟標題", "核對時間"]
    assert header[8:-2] == ["孔徑", "外觀檢查", "單邊扭力", "備註文字", "端蓋定位"]
    assert header[-2:] == ["結論", "備註"]

    # 第 1 列：孔徑超差標記 (NG)
    row1 = data_rows[0]
    assert row1[0] == str(wo["id"])
    assert row1[1] == "CSV-001"
    assert row1[3] == "v1"
    assert row1[5] == "1"
    assert row1[8] == "孔徑: 0.90mm (NG)"
    assert row1[9] == "外觀檢查: OK"
    assert row1[-2] == "failed"
    assert row1[-1] == "孔徑超差"

    # 第 2 列：端蓋定位 bool NG 標記 (NG)
    row2 = data_rows[1]
    assert row2[5] == "2"
    assert "(NG)" in row2[12]


# 11. 角色：operator 看不到別人的工單；operator 打 POST /api/sops → 403；admin 看全部
def test_role_permissions_and_workorder_isolation(client):
    _login(client)
    sop_pub, _ = _create_published_sop(client)
    sop_draft = client.post("/api/sops", json={"title_zh": "未發佈草稿"}).get_json()

    _create_user(client, "op1", display_name="作業員一")
    _create_user(client, "op2", display_name="作業員二")

    # op1 開工單 1
    client.post("/api/logout")
    _login(client, "op1", "oppass123")
    wo1 = client.post("/api/work-orders", json={"sop_id": sop_pub["id"], "unit_serial": "OP1-U"}).get_json()

    # op1 打 GET /api/sops 只回已發佈 SOP
    sops_for_op = client.get("/api/sops").get_json()
    assert [s["id"] for s in sops_for_op] == [sop_pub["id"]]

    # op1 打 GET /api/sops/<id>（草稿詳情）→ 404
    assert client.get(f"/api/sops/{sop_pub['id']}").status_code == 404
    assert client.get(f"/api/sops/{sop_draft['id']}").status_code == 404

    # op1 打 admin 端點 → 403
    assert client.post("/api/sops", json={"title_zh": "X"}).status_code == 403
    assert client.put(f"/api/sops/{sop_pub['id']}", json={"title_zh": "Y"}).status_code == 403
    assert client.post(f"/api/sops/{sop_pub['id']}/publish", json={}).status_code == 403
    assert client.get(f"/api/sops/{sop_pub['id']}/revisions").status_code == 403
    assert client.post(f"/api/sops/{sop_pub['id']}/translate-all").status_code == 403
    assert client.get("/api/translate/status").status_code == 403
    assert client.post("/api/users", json={"username": "x", "password": "y"}).status_code == 403

    # op2 開工單 2，看不到 op1 的工單
    client.post("/api/logout")
    _login(client, "op2", "oppass123")
    wo2 = client.post("/api/work-orders", json={"sop_id": sop_pub["id"], "unit_serial": "OP2-U"}).get_json()

    op2_list = client.get("/api/work-orders").get_json()
    assert [w["id"] for w in op2_list] == [wo2["id"]]
    assert client.get(f"/api/work-orders/{wo1['id']}").status_code == 403
    assert client.get(f"/api/work-orders/{wo1['id']}/export.csv").status_code == 403
    assert client.post(
        f"/api/work-orders/{wo1['id']}/complete", json={"result": "failed"}
    ).status_code == 403

    # admin 可看到全部工單與任一工單詳情
    client.post("/api/logout")
    _login(client)
    admin_list = client.get("/api/work-orders").get_json()
    assert {w["id"] for w in admin_list} == {wo1["id"], wo2["id"]}
    assert client.get(f"/api/work-orders/{wo1['id']}").status_code == 200
    assert client.get(f"/api/work-orders/{wo2['id']}").status_code == 200


# 12. 使用者管理：建 operator（含重複 409）、修改、有工單的 operator 不可刪 409
def test_user_management_crud_and_delete_guard(client):
    _login(client)
    sop, _ = _create_published_sop(client)

    # 建立 operator
    u1 = _create_user(client, "worker_a", password="initpass", display_name="王小明", preferred_lang="en")
    assert u1["username"] == "worker_a"
    assert u1["role"] == "operator"
    assert u1["preferred_lang"] == "en"
    assert "password_hash" not in u1

    # 重複 username → 409
    r_dup = client.post(
        "/api/users",
        json={"username": "worker_a", "password": "otherpass", "role": "operator"},
    )
    assert r_dup.status_code == 409

    # 修改 display_name / preferred_lang / 密碼
    r_upd = client.put(
        f"/api/users/{u1['id']}",
        json={"display_name": "王大明", "preferred_lang": "zh", "password": "newpass999"},
    )
    assert r_upd.status_code == 200
    assert r_upd.get_json()["display_name"] == "王大明"
    assert r_upd.get_json()["preferred_lang"] == "zh"

    # 建立第二個無工單使用者 → 可正常刪除
    u2 = _create_user(client, "worker_temp")
    assert client.delete(f"/api/users/{u2['id']}").status_code == 200
    assert client.delete(f"/api/users/{u2['id']}").status_code == 404

    # worker_a 用新密碼登入並開工單
    client.post("/api/logout")
    _login(client, "worker_a", "newpass999")
    r_wo = client.post("/api/work-orders", json={"sop_id": sop["id"], "unit_serial": "U-1"})
    assert r_wo.status_code == 201

    # admin 嘗試刪除有工單紀錄的 worker_a → 409
    client.post("/api/logout")
    _login(client)
    r_del = client.delete(f"/api/users/{u1['id']}")
    assert r_del.status_code == 409
    assert "有工單紀錄，不可刪除" in r_del.get_json()["error"]
