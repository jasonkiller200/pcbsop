"""M2 測試：SOP 編輯、排序、自檢項目、修訂發佈、歷史檢視與 vLLM 翻譯管線。"""
import io
import json

import pytest

import config
from app import create_app
from app.controllers import translate_controller as tc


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
    r = c.post("/api/login", json={"username": "ralf", "password": "testpass123"})
    assert r.status_code == 200


def _create_sop_with_steps(c, titles=("步驟一", "步驟二")):
    sop = c.post("/api/sops", json={"title_zh": "主軸裝配", "machine_model": "PD-200"}).get_json()
    steps = []
    for idx, t in enumerate(titles, 1):
        r = c.post(
            f"/api/sops/{sop['id']}/steps",
            data={"title": t, "content": f"說明 {idx}", "client_uuid": f"u-{sop['id']}-{idx}"},
            content_type="multipart/form-data",
        )
        assert r.status_code == 201
        steps.append(r.get_json())
    return sop, steps


def test_update_sop_metadata(client):
    _login(client)
    sop = client.post("/api/sops", json={"title_zh": "舊標題", "machine_model": "PD-100"}).get_json()

    r = client.put(
        f"/api/sops/{sop['id']}",
        json={"title_zh": "新標題", "title_en": "Spindle Assembly", "machine_model": "PD-300"},
    )
    assert r.status_code == 200
    updated = r.get_json()
    assert updated["title_zh"] == "新標題"
    assert updated["title_en"] == "Spindle Assembly"
    assert updated["machine_model"] == "PD-300"

    # 未提供任何欄位 → 400
    assert client.put(f"/api/sops/{sop['id']}", json={}).status_code == 400
    # 不存在的 SOP → 404
    assert client.put("/api/sops/9999", json={"title_zh": "X"}).status_code == 404


def test_update_step_all_fields(client):
    _login(client)
    _, steps = _create_sop_with_steps(client, ("安裝軸承",))
    sid = steps[0]["id"]

    payload = {
        "title_zh": "安裝主軸軸承",
        "title_en": "Install Spindle Bearing",
        "content_zh": "清潔軸座後壓入軸承",
        "content_en": "Clean seat and press bearing",
        "warnings_zh": "禁止鐵鎚直接敲擊",
        "warnings_en": "Do not strike directly with hammer",
        "tool": "油壓壓床 / Hydraulic press",
        "spec": "孔徑 25.00mm ±0.01",
        "duration_min": 15,
    }
    r = client.put(f"/api/steps/{sid}", json=payload)
    assert r.status_code == 200
    st = r.get_json()
    for k, v in payload.items():
        assert st[k] == v

    # 清除預估時間
    r2 = client.put(f"/api/steps/{sid}", json={"duration_min": None})
    assert r2.status_code == 200
    assert r2.get_json()["duration_min"] is None

    # 非法負數 duration_min → 400
    assert client.put(f"/api/steps/{sid}", json={"duration_min": -3}).status_code == 400


def test_reorder_steps_valid_and_invalid(client):
    _login(client)
    sop, steps = _create_sop_with_steps(client, ("A", "B", "C"))
    ids = [s["id"] for s in steps]

    # 正常重排：C, A, B
    new_order = [ids[2], ids[0], ids[1]]
    r = client.put(f"/api/sops/{sop['id']}/steps/order", json={"order": new_order})
    assert r.status_code == 200
    assert r.get_json() == {"ok": True}

    fetched = client.get(f"/api/sops/{sop['id']}").get_json()["steps"]
    assert [s["id"] for s in fetched] == new_order
    assert [s["seq"] for s in fetched] == [1, 2, 3]

    # 少一個 id → 400
    assert client.put(f"/api/sops/{sop['id']}/steps/order", json={"order": ids[:2]}).status_code == 400
    # 多出不存在 id → 400
    assert client.put(f"/api/sops/{sop['id']}/steps/order", json={"order": ids + [9999]}).status_code == 400
    # 重複 id → 400
    assert client.put(
        f"/api/sops/{sop['id']}/steps/order", json={"order": [ids[0], ids[0], ids[1]]}
    ).status_code == 400


def test_replace_check_items_and_invalid_type(client):
    _login(client)
    _, steps = _create_sop_with_steps(client, ("量測孔徑",))
    sid = steps[0]["id"]

    r = client.put(
        f"/api/steps/{sid}/check-items",
        json={
            "items": [
                {"label_zh": "外觀檢查", "type": "bool", "required": True},
                {
                    "label_zh": "孔徑",
                    "label_en": "Hole diameter",
                    "type": "number",
                    "unit": "mm",
                    "min_value": 0.78,
                    "max_value": 0.82,
                    "required": True,
                },
                {"label_zh": "序號記錄", "type": "text", "required": False},
                {"label_zh": "完成照", "type": "photo"},
            ]
        },
    )
    assert r.status_code == 200
    items = r.get_json()["items"]
    assert len(items) == 4
    assert [it["seq"] for it in items] == [1, 2, 3, 4]
    assert items[1]["min_value"] == pytest.approx(0.78)
    assert items[1]["max_value"] == pytest.approx(0.82)
    assert items[2]["required"] == 0
    assert items[3]["required"] == 1

    # 整批取代（刪舊建新、seq 重排 1..2）
    r2 = client.put(
        f"/api/steps/{sid}/check-items",
        json={
            "items": [
                {"label_zh": "扭力值", "type": "number", "unit": "N·m", "min_value": 10},
                {"label_zh": "確認鎖附", "type": "bool"},
            ]
        },
    )
    assert r2.status_code == 200
    items2 = r2.get_json()["items"]
    assert len(items2) == 2
    assert [it["seq"] for it in items2] == [1, 2]
    assert [it["label_zh"] for it in items2] == ["扭力值", "確認鎖附"]

    # 非法 type → 400
    bad = client.put(
        f"/api/steps/{sid}/check-items",
        json={"items": [{"label_zh": "非法項", "type": "dropdown"}]},
    )
    assert bad.status_code == 400


def test_publish_empty_draft_returns_400(client):
    _login(client)
    sop = client.post("/api/sops", json={"title_zh": "空 SOP"}).get_json()
    r = client.post(f"/api/sops/{sop['id']}/publish", json={"note": "v1"})
    assert r.status_code == 400
    assert "空草稿" in r.get_json()["error"]


def test_publish_twice_and_revisions_readonly(client, tmp_path):
    _login(client)
    sop = client.post("/api/sops", json={"title_zh": "鑽孔機裝配", "machine_model": "PD-200"}).get_json()
    # 新增含照片步驟
    st1 = client.post(
        f"/api/sops/{sop['id']}/steps",
        data={
            "title": "第一步",
            "content": "初始內容",
            "client_uuid": "pub-u1",
            "photo": (io.BytesIO(b"fakeimg"), "p1.jpg"),
        },
        content_type="multipart/form-data",
    ).get_json()
    client.put(
        f"/api/steps/{st1['id']}/check-items",
        json={"items": [{"label_zh": "檢查水平", "label_en": "Check level", "type": "bool"}]},
    )

    # 第一次發佈 → v1
    r1 = client.post(f"/api/sops/{sop['id']}/publish", json={"note": "初版發佈"})
    assert r1.status_code == 200
    p1 = r1.get_json()
    assert p1["published_revision"] == 1
    assert p1["sop"]["current_revision"] == 1
    assert p1["sop"]["status"] == "published"
    assert p1["sop"]["draft_revision_id"] != sop["draft_revision_id"]

    # 新草稿已複製步驟與自檢項目（不同 step id，但內容一致）
    draft_after_v1 = client.get(f"/api/sops/{sop['id']}").get_json()
    assert len(draft_after_v1["steps"]) == 1
    new_draft_step = draft_after_v1["steps"][0]
    assert new_draft_step["id"] != st1["id"]
    assert new_draft_step["title_zh"] == "第一步"
    assert len(new_draft_step["check_items"]) == 1
    assert new_draft_step["check_items"][0]["label_zh"] == "檢查水平"

    # 修改新草稿 → 不應影響已發佈 v1
    client.put(f"/api/steps/{new_draft_step['id']}", json={"title_zh": "第一步（修訂二）"})

    # 第二次發佈 → v2
    r2 = client.post(f"/api/sops/{sop['id']}/publish", json={"note": "第二版調整"})
    assert r2.status_code == 200
    assert r2.get_json()["published_revision"] == 2
    assert r2.get_json()["sop"]["current_revision"] == 2

    # 修訂列表（降序、含 created_by_name，不含草稿 0）
    revs = client.get(f"/api/sops/{sop['id']}/revisions").get_json()
    assert [r["revision"] for r in revs] == [2, 1]
    assert revs[0]["note"] == "第二版調整"
    assert revs[1]["note"] == "初版發佈"
    assert revs[0]["created_by_name"] == "ralf"

    # 唯讀檢視 v1：保留原始標題與自檢項目
    rev1 = client.get(f"/api/sops/{sop['id']}/revisions/1").get_json()
    assert rev1["revision"] == 1
    assert rev1["sop"]["id"] == sop["id"]
    assert len(rev1["steps"]) == 1
    assert rev1["steps"][0]["title_zh"] == "第一步"
    assert len(rev1["steps"][0]["check_items"]) == 1
    assert rev1["steps"][0]["check_items"][0]["label_zh"] == "檢查水平"

    # 唯讀檢視 v2：反映第二版內容
    rev2 = client.get(f"/api/sops/{sop['id']}/revisions/2").get_json()
    assert rev2["steps"][0]["title_zh"] == "第一步（修訂二）"

    # revision=0 或不存在 → 404
    assert client.get(f"/api/sops/{sop['id']}/revisions/0").status_code == 404
    assert client.get(f"/api/sops/{sop['id']}/revisions/99").status_code == 404


def test_translate_step_success_with_fenced_json(client, monkeypatch):
    _login(client)
    _, steps = _create_sop_with_steps(client, ("鎖緊主軸螺絲",))
    sid = steps[0]["id"]
    client.put(
        f"/api/steps/{sid}",
        json={"content_zh": "以 12 N·m 鎖緊 M4 螺絲", "warnings_zh": "請依對角順序鎖附"},
    )
    client.put(
        f"/api/steps/{sid}/check-items",
        json={
            "items": [
                {"label_zh": "扭力確認", "type": "number", "unit": "N·m"},
                {"label_zh": "外觀無刮傷", "type": "bool"},
            ]
        },
    )

    captured = {}

    def fake_call_llm(payload, timeout=None):
        captured["payload"] = payload
        return (
            "```json\n"
            + json.dumps(
                {
                    "title_en": "Tighten Spindle Screws",
                    "content_en": "Tighten M4 screws to 12 N·m",
                    "warnings_en": "Tighten in diagonal sequence",
                    "check_labels_en": ["Torque verification", "No surface scratches"],
                },
                ensure_ascii=False,
            )
            + "\n```"
        )

    monkeypatch.setattr(tc, "call_llm", fake_call_llm)

    r = client.post(f"/api/steps/{sid}/translate")
    assert r.status_code == 200
    st = r.get_json()
    assert captured["payload"]["reasoning_effort"] == "low"
    assert st["title_en"] == "Tighten Spindle Screws"
    assert st["content_en"] == "Tighten M4 screws to 12 N·m"
    assert st["warnings_en"] == "Tighten in diagonal sequence"
    assert [ci["label_en"] for ci in st["check_items"]] == [
        "Torque verification",
        "No surface scratches",
    ]


def test_translate_step_empty_warnings_preserves_warnings_en(client, monkeypatch):
    _login(client)
    _, steps = _create_sop_with_steps(client, ("清潔檯面",))
    sid = steps[0]["id"]
    client.put(f"/api/steps/{sid}", json={"warnings_zh": "", "warnings_en": "Existing EN warning"})

    monkeypatch.setattr(
        tc,
        "call_llm",
        lambda payload, timeout=None: json.dumps(
            {
                "title_en": "Clean Table",
                "content_en": "Desc 1",
                "warnings_en": "Should NOT overwrite",
                "check_labels_en": [],
            }
        ),
    )

    r = client.post(f"/api/steps/{sid}/translate")
    assert r.status_code == 200
    st = r.get_json()
    assert st["title_en"] == "Clean Table"
    assert st["warnings_en"] == "Existing EN warning"


def test_translate_step_unreachable_returns_503_and_preserves_en(client, monkeypatch):
    _login(client)
    _, steps = _create_sop_with_steps(client, ("步驟一",))
    sid = steps[0]["id"]
    client.put(f"/api/steps/{sid}", json={"title_en": "Original EN"})

    def boom(payload, timeout=None):
        raise ConnectionError("VPN unreachable")

    monkeypatch.setattr(tc, "call_llm", boom)

    r = client.post(f"/api/steps/{sid}/translate")
    assert r.status_code == 503
    body = r.get_json()
    assert body["status"] == "pending"
    assert "error" in body

    # en 欄位維持原樣
    detail = client.get(f"/api/sops/{steps[0]['sop_id']}").get_json()
    assert detail["steps"][0]["title_en"] == "Original EN"


def test_translate_step_mismatched_check_labels_fails(client, monkeypatch):
    _login(client)
    _, steps = _create_sop_with_steps(client, ("步驟一",))
    sid = steps[0]["id"]
    client.put(
        f"/api/steps/{sid}/check-items",
        json={"items": [{"label_zh": "項一", "type": "bool"}, {"label_zh": "項二", "type": "bool"}]},
    )

    monkeypatch.setattr(
        tc,
        "call_llm",
        lambda payload, timeout=None: json.dumps(
            {"title_en": "Step 1", "content_en": "Desc", "warnings_en": "", "check_labels_en": ["Only one"]}
        ),
    )

    r = client.post(f"/api/steps/{sid}/translate")
    assert r.status_code == 503
    assert r.get_json()["status"] == "pending"
    st = client.get(f"/api/sops/{steps[0]['sop_id']}").get_json()["steps"][0]
    assert st["title_en"] is None
    assert all(ci["label_en"] is None for ci in st["check_items"])


def test_translate_all_partial_failure(client, monkeypatch):
    _login(client)
    sop, steps = _create_sop_with_steps(client, ("步驟一", "步驟二", "步驟三"))
    call_count = {"n": 0}

    def fake_llm(payload, timeout=None):
        call_count["n"] += 1
        user_data = json.loads(payload["messages"][1]["content"])
        if user_data["title_zh"] == "步驟二":
            raise TimeoutError("vLLM timeout")
        return json.dumps(
            {
                "title_en": f"EN {user_data['title_zh']}",
                "content_en": f"EN {user_data['content_zh']}",
                "warnings_en": "",
                "check_labels_en": [],
            }
        )

    monkeypatch.setattr(tc, "call_llm", fake_llm)

    r = client.post(f"/api/sops/{sop['id']}/translate-all")
    assert r.status_code == 200
    res = r.get_json()
    assert res["translated"] == 2
    assert res["failed"] == 1
    assert len(res["errors"]) == 1
    assert res["errors"][0]["step_id"] == steps[1]["id"]

    # 驗證第 1、3 步已寫入英文，第 2 步維持未翻譯
    after = client.get(f"/api/sops/{sop['id']}").get_json()["steps"]
    assert after[0]["title_en"] == "EN 步驟一"
    assert after[1]["title_en"] is None
    assert after[2]["title_en"] == "EN 步驟三"


def test_translate_status_endpoint(client, monkeypatch):
    _login(client)

    class _DummyResp:
        status = 200

        def read(self):
            return b'{"data":[]}'

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    monkeypatch.setattr(tc.urllib.request, "urlopen", lambda req, timeout=3.0: _DummyResp())
    r_ok = client.get("/api/translate/status")
    assert r_ok.status_code == 200
    assert r_ok.get_json()["ok"] is True
    assert r_ok.get_json()["model"] == config.TRANSLATION_MODEL

    def fail_open(req, timeout=3.0):
        raise OSError("connection refused")

    monkeypatch.setattr(tc.urllib.request, "urlopen", fail_open)
    r_down = client.get("/api/translate/status")
    assert r_down.status_code == 200
    assert r_down.get_json()["ok"] is False
    assert "detail" in r_down.get_json()


def test_step_photos_manage_annotate_and_revision_safety(client, tmp_path):
    import os

    _login(client)
    sop = client.post("/api/sops", json={"title_zh": "照片編輯測試"}).get_json()

    # 1. 快速加步驟支援一次選多張相簿圖
    st = client.post(
        f"/api/sops/{sop['id']}/steps",
        data={
            "title": "安裝感測器",
            "content": "確認間隙",
            "photo": [
                (io.BytesIO(b"img-a"), "a.jpg"),
                (io.BytesIO(b"img-b"), "b.png"),
            ],
        },
        content_type="multipart/form-data",
    ).get_json()
    assert len(st["photo_names"]) == 2
    p_a, p_b = st["photo_names"]
    media_dir = tmp_path / "media"
    assert os.path.isfile(media_dir / p_a)
    assert os.path.isfile(media_dir / p_b)

    # 2. 發佈 v1（鎖定 p_a, p_b 為歷史修訂引用）
    pub = client.post(f"/api/sops/{sop['id']}/publish", json={"note": "v1"}).get_json()
    assert pub["published_revision"] == 1

    # 取得發佈後的新草稿步驟 id
    detail = client.get(f"/api/sops/{sop['id']}").get_json()
    draft_step_id = detail["steps"][0]["id"]
    assert draft_step_id != st["id"]

    # 3. 禁止直接改動已發佈歷史修訂的舊 step_id → 400
    res_frozen = client.delete(f"/api/steps/{st['id']}/photos/{p_a}")
    assert res_frozen.status_code == 400

    # 4. 在新草稿補傳第 3 張照片
    r_add = client.post(
        f"/api/steps/{draft_step_id}/photos",
        data={"photo": (io.BytesIO(b"img-c"), "c.jpg")},
        content_type="multipart/form-data",
    )
    assert r_add.status_code == 201
    names3 = r_add.get_json()["photo_names"]
    assert len(names3) == 3
    p_c = names3[2]

    # 5. 將 p_c 設為主圖（排第 1 張）
    r_ord = client.put(
        f"/api/steps/{draft_step_id}/photos/order",
        json={"photo_names": [p_c, p_a, p_b]},
    )
    assert r_ord.status_code == 200
    assert r_ord.get_json()["photo_names"] == [p_c, p_a, p_b]

    # 6. 標註另存新圖（mode=copy）：保留 p_c 並在後方插入新圖 p_c_copy
    r_copy = client.put(
        f"/api/steps/{draft_step_id}/photos/{p_c}",
        data={"mode": "copy", "photo": (io.BytesIO(b"img-c-ann"), "annotated.jpg")},
        content_type="multipart/form-data",
    )
    assert r_copy.status_code == 200
    names4 = r_copy.get_json()["photo_names"]
    assert len(names4) == 4
    p_c_copy = names4[1]
    assert names4[0] == p_c and p_c_copy != p_c

    # 7. 標註覆蓋 p_a（mode=replace）：因為 v1 仍引用 p_a，實體檔 p_a 必須保留！
    r_rep_a = client.put(
        f"/api/steps/{draft_step_id}/photos/{p_a}",
        data={"mode": "replace", "photo": (io.BytesIO(b"img-a-ann"), "annotated.jpg")},
        content_type="multipart/form-data",
    )
    assert r_rep_a.status_code == 200
    assert p_a not in r_rep_a.get_json()["photo_names"]
    assert os.path.isfile(media_dir / p_a)  # v1 快照保護生效

    # 8. 標註覆蓋僅草稿擁有的 p_c（mode=replace）：舊檔 p_c 無其他修訂引用，自動清除！
    r_rep_c = client.put(
        f"/api/steps/{draft_step_id}/photos/{p_c}",
        data={"mode": "replace", "photo": (io.BytesIO(b"img-c-v2"), "annotated.jpg")},
        content_type="multipart/form-data",
    )
    assert r_rep_c.status_code == 200
    assert not os.path.isfile(media_dir / p_c)

    # 9. 刪除單張照片：刪除 v1 仍引用的 p_b（保留檔案）與僅草稿擁有的 p_c_copy（清除檔案）
    r_del_b = client.delete(f"/api/steps/{draft_step_id}/photos/{p_b}")
    assert r_del_b.status_code == 200
    assert os.path.isfile(media_dir / p_b)

    r_del_copy = client.delete(f"/api/steps/{draft_step_id}/photos/{p_c_copy}")
    assert r_del_copy.status_code == 200
    assert not os.path.isfile(media_dir / p_c_copy)


def test_persistent_annotation_layers_reopen_and_gc(client, tmp_path):
    import os

    _login(client)
    sop = client.post("/api/sops", json={"title_zh": "跨次圖層記憶測試"}).get_json()
    st = client.post(
        f"/api/sops/{sop['id']}/steps",
        data={"title": "定位鎖固", "photo": (io.BytesIO(b"clean-orig"), "orig.jpg")},
        content_type="multipart/form-data",
    ).get_json()
    sid = st["id"]
    orig_name = st["photo_names"][0]
    media_dir = tmp_path / "media"

    # 1. 初次讀取標註圖層 → has_layers=False，底圖指向 orig_name
    r0 = client.get(f"/api/steps/{sid}/photos/{orig_name}/annotation")
    assert r0.status_code == 200
    assert r0.get_json()["has_layers"] is False

    # 2. 第一次存檔標註（2 個物件：箭頭 + 文字）
    ann1 = {
        "shapes": [
            {"type": "arrow", "x1": 10, "y1": 20, "x2": 100, "y2": 120, "color": "#ef4444", "size": "md"},
            {"type": "text", "x": 50, "y": 60, "text": "M4 螺絲", "color": "#facc15", "size": "lg"},
        ],
        "next_callout": 3,
        "canvas_w": 800,
        "canvas_h": 600,
    }
    r1 = client.put(
        f"/api/steps/{sid}/photos/{orig_name}",
        data={
            "mode": "replace",
            "annotation": json.dumps(ann1, ensure_ascii=False),
            "photo": (io.BytesIO(b"baked-v1"), "annotated.jpg"),
        },
        content_type="multipart/form-data",
    )
    assert r1.status_code == 200
    baked1 = r1.get_json()["photo_names"][0]
    assert baked1 != orig_name
    # 乾淨底圖 orig_name 必須被保留供日後重開編輯！
    assert os.path.isfile(media_dir / orig_name)
    assert os.path.isfile(media_dir / f"{baked1}.ann.json")
    # 禁止由公開 /media/ 直接下載 .ann.json 側車檔
    assert client.get(f"/media/{baked1}.ann.json").status_code == 404

    # 3. 模擬日後重開：讀取圖層應還原 orig_name 底圖與 2 個物件
    r_reopen = client.get(f"/api/steps/{sid}/photos/{baked1}/annotation")
    assert r_reopen.status_code == 200
    loaded = r_reopen.get_json()
    assert loaded["has_layers"] is True
    assert loaded["base_photo"] == orig_name
    assert loaded["base_url"] == f"/media/{orig_name}"
    assert len(loaded["shapes"]) == 2
    assert loaded["shapes"][1]["text"] == "M4 螺絲"
    assert loaded["next_callout"] == 3

    # 4. 單獨刪掉箭頭（只剩 1 個文字物件）後再次儲存覆蓋
    ann2 = {
        "shapes": [loaded["shapes"][1]],
        "next_callout": 3,
        "canvas_w": 800,
        "canvas_h": 600,
    }
    r2 = client.put(
        f"/api/steps/{sid}/photos/{baked1}",
        data={
            "mode": "replace",
            "annotation": json.dumps(ann2, ensure_ascii=False),
            "photo": (io.BytesIO(b"baked-v2"), "annotated.jpg"),
        },
        content_type="multipart/form-data",
    )
    assert r2.status_code == 200
    baked2 = r2.get_json()["photo_names"][0]
    # 舊合成圖 baked1 與其側車檔應已回收，但底圖 orig_name 仍保留
    assert not os.path.isfile(media_dir / baked1)
    assert not os.path.isfile(media_dir / f"{baked1}.ann.json")
    assert os.path.isfile(media_dir / orig_name)

    # 5. 刪除步驟照片 baked2 → 連同側車檔與不再被引用的底圖 orig_name 一併清除，零孤兒檔
    r_del = client.delete(f"/api/steps/{sid}/photos/{baked2}")
    assert r_del.status_code == 200
    assert not os.path.isfile(media_dir / baked2)
    assert not os.path.isfile(media_dir / f"{baked2}.ann.json")
    assert not os.path.isfile(media_dir / orig_name)


def test_glossary_context_and_sop_title_sync_in_translate(client, monkeypatch):
    _login(client)
    sop, steps = _create_sop_with_steps(client, ("安裝主軸與止付螺絲", "量錶檢測偏擺"))
    sid = steps[0]["id"]
    client.put(
        f"/api/steps/{sid}",
        json={"content_zh": "套入華司後以扭力扳手對角鎖附", "tool": "扭力扳手", "spec": "12 N·m"},
    )

    captured_payloads = []

    def fake_llm(payload, timeout=None):
        captured_payloads.append(payload)
        user_obj = json.loads(payload["messages"][1]["content"])
        assert payload["temperature"] == pytest.approx(0.1)
        glossary = user_obj["context"]["glossary_zh_to_en"]
        assert glossary["主軸"] == "spindle"
        assert glossary["止付螺絲"] == "set screw"
        assert glossary["華司"] == "flat washer"
        assert glossary["對角鎖附"] == "tighten in a diagonal (cross) pattern"
        assert user_obj["context"]["machine_model"] == "PD-200"
        assert user_obj["sop_title_zh"] == "主軸裝配"
        return json.dumps(
            {
                "title_en": "Install Spindle and Set Screw",
                "content_en": "1. Place the flat washer and tighten in a diagonal pattern.",
                "warnings_en": "",
                "check_labels_en": [],
                "sop_title_en": "Spindle Assembly SOP",
            }
        )

    monkeypatch.setattr(tc, "call_llm", fake_llm)
    r = client.post(f"/api/steps/{sid}/translate")
    assert r.status_code == 200
    assert r.get_json()["title_en"] == "Install Spindle and Set Screw"

    # 驗證空白的 SOP 英文主標題已同步自動補齊
    sop_after = client.get(f"/api/sops/{sop['id']}").get_json()["sop"]
    assert sop_after["title_en"] == "Spindle Assembly SOP"


def test_polish_step_auto_extract_and_polish_translate_pipeline(client, monkeypatch):
    _login(client)
    sop = client.post("/api/sops", json={"title_zh": "底座組裝", "machine_model": "PD-300"}).get_json()
    st = client.post(
        f"/api/sops/{sop['id']}/steps",
        data={
            "title": "那個先把主軸軸成裝上去",
            "content": "用內六腳扳手鎖到十二牛頓米千萬不要用鐵鎚敲",
            # 測試快速加步驟當下即拍即標註一併帶入圖層
            "photo": (io.BytesIO(b"cap-baked"), "cap.jpg"),
            "photo_base_0": (io.BytesIO(b"cap-raw"), "raw.jpg"),
            "photo_ann_0": json.dumps(
                {
                    "shapes": [{"type": "callout", "x": 40, "y": 40, "num": 1, "color": "#ef4444", "size": "md"}],
                    "next_callout": 2,
                    "canvas_w": 640,
                    "canvas_h": 480,
                }
            ),
        },
        content_type="multipart/form-data",
    ).get_json()
    sid = st["id"]
    cap_photo = st["photo_names"][0]

    # 驗證快速加步驟預覽標註的圖層在步驟建立後可立即讀回重編
    ann_resp = client.get(f"/api/steps/{sid}/photos/{cap_photo}/annotation").get_json()
    assert ann_resp["has_layers"] is True
    assert len(ann_resp["shapes"]) == 1
    assert ann_resp["shapes"][0]["num"] == 1

    # 先手動設定既有 tool，驗證潤飾時不會覆蓋使用者已填的欄位，只自動提煉空白的 warnings_zh 與 spec
    client.put(f"/api/steps/{sid}", json={"tool": "M5 內六角扳手"})

    def fake_llm(payload, timeout=None):
        sys_prompt = payload["messages"][0]["content"]
        if "製程工程師" in sys_prompt:
            return json.dumps(
                {
                    "title_zh": "安裝主軸軸承並依扭力鎖固",
                    "content_zh": "1. 將主軸軸承對準軸承座裝入。\n2. 使用內六角扳手鎖固至 12 N·m。",
                    "warnings_zh": "嚴禁使用鐵鎚直接敲擊軸承。",
                    "tool": "AI 猜的工具（不應覆蓋既有值）",
                    "spec": "扭力 12 N·m",
                },
                ensure_ascii=False,
            )
        return json.dumps(
            {
                "title_en": "Install Spindle Bearing and Tighten to Torque",
                "content_en": "1. Align and insert the spindle bearing into the housing.\n2. Tighten to 12 N·m with a hex key.",
                "warnings_en": "Do not strike the bearing directly with a hammer.",
                "check_labels_en": [],
                "sop_title_en": "Base Assembly",
            }
        )

    monkeypatch.setattr(tc, "call_llm", fake_llm)

    r = client.post(
        f"/api/steps/{sid}/polish",
        json={
            "title_zh": "那個先把主軸軸成裝上去",
            "content_zh": "用內六腳扳手鎖到十二牛頓米千萬不要用鐵鎚敲",
            "warnings_zh": "",
            "tool": "M5 內六角扳手",
            "spec": "",
            "also_translate": True,
        },
    )
    assert r.status_code == 200
    body = r.get_json()
    assert body["title_zh"] == "安裝主軸軸承並依扭力鎖固"
    assert "12 N·m" in body["content_zh"]
    assert body["warnings_zh"] == "嚴禁使用鐵鎚直接敲擊軸承。"
    assert body["tool"] == "M5 內六角扳手"  # 保留使用者原值
    assert body["spec"] == "扭力 12 N·m"    # 自動提煉填入
    assert set(body["auto_filled"]) == {"warnings_zh", "spec"}
    assert body["title_en"] == "Install Spindle Bearing and Tighten to Torque"
    assert body["warnings_en"] == "Do not strike the bearing directly with a hammer."


def test_translate_check_items_bulk_with_and_without_unsaved_items(client, monkeypatch):
    _login(client)
    _, steps = _create_sop_with_steps(client, ("量測主軸偏擺",))
    sid = steps[0]["id"]

    # 尚無任何自檢項目時 → 400
    r_empty = client.post(f"/api/steps/{sid}/check-items/translate", json={})
    assert r_empty.status_code == 400

    captured = []

    def fake_llm(payload, timeout=None):
        user_obj = json.loads(payload["messages"][1]["content"])
        captured.append(user_obj)
        assert user_obj["context"]["glossary_zh_to_en"].get("偏擺") == "runout"
        return json.dumps(
            {
                "check_labels_en": [
                    "Spindle runout",
                    "Visual scratch inspection",
                    "Torque verification",
                ]
            },
            ensure_ascii=False,
        )

    monkeypatch.setattr(tc, "call_llm", fake_llm)

    # 直接帶入尚未儲存的整張自檢表，一次完成翻譯並寫入 DB
    unsaved_items = [
        {"label_zh": "主軸偏擺量測", "type": "number", "unit": "mm", "min_value": 0, "max_value": 0.01, "required": 1},
        {"label_zh": "外觀無刮傷", "type": "bool", "required": 1},
        {"label_zh": "扭力確認", "type": "number", "unit": "N·m", "min_value": 10, "max_value": 12, "required": 1},
    ]
    r = client.post(f"/api/steps/{sid}/check-items/translate", json={"items": unsaved_items})
    assert r.status_code == 200
    saved = r.get_json()["items"]
    assert len(saved) == 3
    assert [it["label_en"] for it in saved] == [
        "Spindle runout",
        "Visual scratch inspection",
        "Torque verification",
    ]
    assert saved[0]["max_value"] == pytest.approx(0.01)

    # 不帶 items 則直接翻譯 DB 既有檢查表
    r2 = client.post(f"/api/steps/{sid}/check-items/translate", json={})
    assert r2.status_code == 200
    assert len(r2.get_json()["items"]) == 3

    # LLM 回傳長度不符 → 503 pending，且不破壞既有 DB 資料
    monkeypatch.setattr(
        tc,
        "call_llm",
        lambda payload, timeout=None: json.dumps({"check_labels_en": ["Only one"]}),
    )
    r_bad = client.post(f"/api/steps/{sid}/check-items/translate", json={})
    assert r_bad.status_code == 503
    assert r_bad.get_json()["status"] == "pending"
    after = client.get(f"/api/sops/{steps[0]['sop_id']}").get_json()["steps"][0]["check_items"]
    assert [it["label_en"] for it in after] == [
        "Spindle runout",
        "Visual scratch inspection",
        "Torque verification",
    ]


def test_foreign_author_english_only_sop_and_bidirectional_translation(client, monkeypatch):
    _login(client)

    # 1. 外籍同仁僅填英文標題建立 SOP
    r_sop = client.post("/api/sops", json={"title_en": "Spindle Bearing Assembly", "machine_model": "PD-800"})
    assert r_sop.status_code == 201
    sop = r_sop.get_json()
    assert sop["title_zh"] == ""
    assert sop["title_en"] == "Spindle Bearing Assembly"

    # 2. 英文介面快速新增步驟（lang=en）
    r_st = client.post(
        f"/api/sops/{sop['id']}/steps",
        data={"title": "Install spindle bearing", "content": "Tighten set screw to 12 N·m.", "lang": "en"},
        content_type="multipart/form-data",
    )
    assert r_st.status_code == 201
    st = r_st.get_json()
    assert st["title_zh"] == ""
    assert st["title_en"] == "Install spindle bearing"
    assert st["content_en"] == "Tighten set screw to 12 N·m."

    # 3. 儲存僅有英文名稱的自檢項目
    r_ci = client.put(
        f"/api/steps/{st['id']}/check-items",
        json={
            "items": [
                {"label_en": "Spindle runout", "type": "number", "unit": "mm", "max_value": 0.01},
                {"label_zh": "外觀檢查", "type": "bool"},
            ]
        },
    )
    assert r_ci.status_code == 200
    assert r_ci.get_json()["items"][0]["label_zh"] == ""
    assert r_ci.get_json()["items"][0]["label_en"] == "Spindle runout"

    # 4. 單步自動反向翻譯（EN → ZH）＋反向術語庫＋自動補齊空白 SOP 中文主標題
    captured = {}

    def fake_step_llm(payload, timeout=None):
        user_obj = json.loads(payload["messages"][1]["content"])
        captured["step_user"] = user_obj
        rev_gloss = user_obj["context"]["glossary_en_to_zh"]
        assert rev_gloss.get("spindle") == "主軸"
        assert rev_gloss.get("set screw") == "止付螺絲"
        assert user_obj["sop_title_en"] == "Spindle Bearing Assembly"
        return json.dumps(
            {
                "title_zh": "安裝主軸軸承",
                "content_zh": "將止付螺絲鎖固至 12 N·m。",
                "warnings_zh": "",
                "check_labels_zh": ["主軸偏擺", "外觀檢查"],
                "sop_title_zh": "主軸軸承裝配",
            },
            ensure_ascii=False,
        )

    monkeypatch.setattr(tc, "call_llm", fake_step_llm)
    r_tr = client.post(f"/api/steps/{st['id']}/translate", json={"ui_lang": "en"})
    assert r_tr.status_code == 200
    st_after = r_tr.get_json()
    assert st_after["title_zh"] == "安裝主軸軸承"
    assert st_after["content_zh"] == "將止付螺絲鎖固至 12 N·m。"
    assert st_after["check_items"][0]["label_zh"] == "主軸偏擺"
    sop_after = client.get(f"/api/sops/{sop['id']}").get_json()["sop"]
    assert sop_after["title_zh"] == "主軸軸承裝配"

    # 5. 中英混填檢查表一鍵雙向翻譯（第 1 列缺英文、第 2 列缺中文）
    def fake_mixed_ci_llm(payload, timeout=None):
        sys_p = payload["messages"][0]["content"]
        if "英文→繁體中文" in sys_p:
            return json.dumps({"check_labels_zh": ["孔徑量測"]}, ensure_ascii=False)
        return json.dumps({"check_labels_en": ["Visual inspection"]}, ensure_ascii=False)

    monkeypatch.setattr(tc, "call_llm", fake_mixed_ci_llm)
    r_mix = client.post(
        f"/api/steps/{st['id']}/check-items/translate",
        json={
            "items": [
                {"label_zh": "外觀檢查", "type": "bool"},
                {"label_en": "Hole diameter measurement", "type": "number", "unit": "mm"},
            ]
        },
    )
    assert r_mix.status_code == 200
    mixed_items = r_mix.get_json()["items"]
    assert mixed_items[0]["label_zh"] == "外觀檢查"
    assert mixed_items[0]["label_en"] == "Visual inspection"
    assert mixed_items[1]["label_zh"] == "孔徑量測"
    assert mixed_items[1]["label_en"] == "Hole diameter measurement"

    # 6. 英文介面 AI 發佈說明
    def fake_en_note(payload, timeout=None):
        assert "English release note" in payload["messages"][0]["content"]
        return json.dumps({"note": "Initial release covering spindle bearing installation and runout check."})

    monkeypatch.setattr(tc, "call_llm", fake_en_note)
    r_note = client.post(f"/api/sops/{sop['id']}/ai-release-note", json={"lang": "en"})
    assert r_note.status_code == 200
    assert "Initial release" in r_note.get_json()["note"]





