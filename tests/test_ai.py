"""M4 AI 助手測試：vLLM mock、session 建置/複用、對話 round-trip、歷史讀取、權限與 503 不存訊息。"""
import json
import urllib.error
import urllib.request

import pytest

import config
from app import create_app


class _DummyResp:
    def __init__(self, body_dict: dict, status: int = 200):
        self._raw = json.dumps(body_dict, ensure_ascii=False).encode("utf-8")
        self.status = status

    def read(self):
        return self._raw

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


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
        json={
            "username": username,
            "password": password,
            "display_name": username,
            "role": "operator",
            "preferred_lang": "zh",
        },
    )
    assert r.status_code == 201
    return r.get_json()


def _create_published_sop(c):
    sop = c.post(
        "/api/sops", json={"title_zh": "主軸組裝 SOP", "machine_model": "PD-200"}
    ).get_json()
    c.put(f"/api/sops/{sop['id']}", json={"title_en": "Spindle Assembly SOP"})
    st = c.post(
        f"/api/sops/{sop['id']}/steps",
        data={"title": "安裝軸承", "content": "使用壓床壓入軸承", "client_uuid": f"ai-s1-{sop['id']}"},
        content_type="multipart/form-data",
    ).get_json()
    c.put(
        f"/api/steps/{st['id']}",
        json={
            "title_en": "Install Bearing",
            "content_en": "Press bearing with hydraulic press",
            "warnings_zh": "禁止鐵鎚敲擊",
            "warnings_en": "Do not strike with hammer",
            "tool": "M4 內六角扳手",
            "spec": "孔徑 0.8mm",
            "duration_min": 5,
        },
    )
    c.put(
        f"/api/steps/{st['id']}/check-items",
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
                }
            ]
        },
    )
    pub = c.post(f"/api/sops/{sop['id']}/publish", json={"note": "初版發佈"})
    assert pub.status_code == 200
    return sop


def test_ai_session_and_roundtrip_vllm(client, monkeypatch):
    _login(client)
    sop = _create_published_sop(client)
    _create_operator(client, "op1")

    # 切 operator 登入（§9 操作者在工位求助）
    _login(client, "op1", "oppass123")

    # 建立 session
    r1 = client.post("/api/ai/sessions", json={"sop_id": sop["id"]})
    assert r1.status_code == 201
    sess = r1.get_json()
    assert sess["sop_id"] == sop["id"]
    assert sess["engine"] == "vllm"
    assert sess["model"] == config.TRANSLATION_MODEL

    # 重複 POST 應取回既有 session
    r2 = client.post("/api/ai/sessions", json={"sop_id": sop["id"]})
    assert r2.status_code == 200
    assert r2.get_json()["id"] == sess["id"]

    # Mock vLLM HTTP 回覆並檢驗送出 payload
    captured = {}

    def fake_urlopen(req, timeout=None):
        captured["url"] = req.full_url
        captured["timeout"] = timeout
        captured["payload"] = json.loads(req.data.decode("utf-8"))
        return _DummyResp({
            "choices": [
                {"message": {"content": "第一步請使用 M4 內六角扳手，注意禁止鐵鎚敲擊。"}}
            ]
        })

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)

    r_msg = client.post(
        f"/api/ai/sessions/{sess['id']}/messages",
        json={"content": "第一步要用什麼工具？"},
    )
    assert r_msg.status_code == 200
    body = r_msg.get_json()
    assert body["role"] == "assistant"
    assert "M4 內六角扳手" in body["content"]

    # 檢驗送給 vLLM 的 payload 符合規範
    assert captured["url"] == config.TRANSLATION_API_URL
    assert captured["timeout"] == config.TRANSLATION_TIMEOUT
    payload = captured["payload"]
    assert payload["model"] == config.TRANSLATION_MODEL
    assert payload["reasoning_effort"] == "low"
    sys_msg = payload["messages"][0]
    assert sys_msg["role"] == "system"
    assert "主軸組裝 SOP" in sys_msg["content"]
    assert "PD-200" in sys_msg["content"]
    assert "M4 內六角扳手" in sys_msg["content"]
    assert "Install Bearing" in sys_msg["content"]
    assert "禁止鐵鎚敲擊" in sys_msg["content"]
    assert "孔徑 0.8mm" in sys_msg["content"]
    assert "Hole diameter" in sys_msg["content"]
    assert payload["messages"][-1] == {"role": "user", "content": "第一步要用什麼工具？"}

    # 讀取歷史訊息（user + assistant 都已存）
    r_hist = client.get(f"/api/ai/sessions/{sess['id']}/messages")
    assert r_hist.status_code == 200
    hist = r_hist.get_json()
    assert len(hist) == 2
    assert hist[0]["role"] == "user"
    assert hist[0]["content"] == "第一步要用什麼工具？"
    assert hist[1]["role"] == "assistant"
    assert "M4 內六角扳手" in hist[1]["content"]


def test_ai_permissions_and_not_found(client, monkeypatch):
    _login(client)
    sop = _create_published_sop(client)
    _create_operator(client, "op1")
    _create_operator(client, "op2")

    # op1 建 session
    _login(client, "op1", "oppass123")
    sess = client.post("/api/ai/sessions", json={"sop_id": sop["id"]}).get_json()

    # op2 不能讀取或發訊息到 op1 的 session
    _login(client, "op2", "oppass123")
    assert client.get(f"/api/ai/sessions/{sess['id']}/messages").status_code == 403
    assert client.post(
        f"/api/ai/sessions/{sess['id']}/messages", json={"content": "偷看"}
    ).status_code == 403

    # 不存在的 session → 404
    assert client.get("/api/ai/sessions/9999/messages").status_code == 404
    assert client.post("/api/ai/sessions/9999/messages", json={"content": "hi"}).status_code == 404

    # admin 可以讀取 op1 的 session 歷史
    _login(client, "ralf", "testpass123")
    assert client.get(f"/api/ai/sessions/{sess['id']}/messages").status_code == 200


def test_ai_vllm_unavailable_returns_503_and_saves_nothing(client, monkeypatch):
    _login(client)
    sop = _create_published_sop(client)
    sess = client.post("/api/ai/sessions", json={"sop_id": sop["id"]}).get_json()

    def failing_urlopen(req, timeout=None):
        raise urllib.error.URLError("connection refused")

    monkeypatch.setattr(urllib.request, "urlopen", failing_urlopen)

    r = client.post(
        f"/api/ai/sessions/{sess['id']}/messages",
        json={"content": "請問注意事項？"},
    )
    assert r.status_code == 503
    assert r.get_json()["error"] == "AI 引擎暫時不可用"

    # 確認沒有任何訊息被存入資料庫
    hist = client.get(f"/api/ai/sessions/{sess['id']}/messages").get_json()
    assert hist == []


def test_ai_editor_mode_reads_draft_focus_step_lang_and_clear(client, monkeypatch):
    _login(client)
    sop = _create_published_sop(client)

    # 在草稿新增第二步驟（尚未發佈，v1 裡面沒有這個步驟）
    draft_step2 = client.post(
        f"/api/sops/{sop['id']}/steps",
        data={"title": "打千分表量測偏擺", "content": "偏擺不得大於 0.01 mm"},
        content_type="multipart/form-data",
    ).get_json()

    sess = client.post("/api/ai/sessions", json={"sop_id": sop["id"]}).get_json()
    captured = {}

    class _FakeResp:
        def __init__(self, body):
            self._body = body

        def read(self):
            return self._body

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    def fake_urlopen(req, timeout=None):
        payload = json.loads(req.data.decode("utf-8"))
        captured["messages"] = payload["messages"]
        return _FakeResp(
            json.dumps({
                "choices": [{
                    "message": {
                        "content": "Internal reasoning here...\n</think>\n\nStep 2 looks clear."
                    }
                }]
            }).encode("utf-8")
        )

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)

    # 編輯模式 + 英文介面 + 指定焦點步驟 2 → 應讀到草稿（含未發佈步驟 2）、標註焦點步驟並要求英文回答
    r = client.post(
        f"/api/ai/sessions/{sess['id']}/messages",
        json={
            "content": "Audit this step",
            "mode": "editor",
            "lang": "en",
            "step_id": draft_step2["id"],
        },
    )
    assert r.status_code == 200
    body = r.get_json()
    assert body["content"] == "Step 2 looks clear."
    assert "</think>" not in body["content"]
    assert body["source_revision"] == 0
    sys_prompt = captured["messages"][0]["content"]
    assert "Draft (Editing)" in sys_prompt
    assert "Respond in clear, professional English" in sys_prompt
    assert "打千分表量測偏擺" in sys_prompt
    assert "★CURRENT" in sys_prompt

    # 清空對話紀錄
    assert len(client.get(f"/api/ai/sessions/{sess['id']}/messages").get_json()) == 2
    r_del = client.delete(f"/api/ai/sessions/{sess['id']}/messages")
    assert r_del.status_code == 200
    assert client.get(f"/api/ai/sessions/{sess['id']}/messages").get_json() == []

