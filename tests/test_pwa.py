"""M4 PWA 測試：/sw.js 注入雜湊與 precache 清單、/manifest.webmanifest、icon.svg、index.html meta。"""
import json
import re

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


def test_sw_js_injects_hash_and_precache(client):
    r = client.get("/sw.js")
    assert r.status_code == 200
    assert "javascript" in r.mimetype
    body = r.get_data(as_text=True)

    # 佔位符必須已被實際內容替換
    assert "__CACHE_VERSION__" not in body
    assert "__PRECACHE_URLS__" not in body

    # 驗證注入了 12 碼 hex 雜湊
    m = re.search(r'const CACHE_VERSION = "([0-9a-f]{12})";', body)
    assert m is not None

    # 驗證 PRECACHE_URLS 包含核心 app shell 檔案
    assert '"/static/js/main.js"' in body
    assert '"/static/js/pwa.js"' in body
    assert '"/static/css/base.css"' in body
    assert '"/manifest.webmanifest"' in body


def test_manifest_and_icon(client):
    r = client.get("/manifest.webmanifest")
    assert r.status_code == 200
    data = json.loads(r.get_data(as_text=True))
    assert data["name"] == "PCB 裝配 SOP"
    assert data["start_url"] == "/"
    assert data["display"] == "standalone"
    assert data["theme_color"]
    icons = data["icons"]
    srcs = [i["src"] for i in icons]
    # 可安裝 PWA：192/512 PNG 列在最前（Chrome 要求），含 maskable，SVG 保留
    assert icons[0]["src"] == "/static/icons/icon-192.png"
    assert "/static/icons/icon-512.png" in srcs
    assert any(i.get("purpose") == "maskable" for i in icons)
    assert "/static/icon.svg" in srcs

    icon_resp = client.get("/static/icon.svg")
    assert icon_resp.status_code == 200
    assert "<svg" in icon_resp.get_data(as_text=True)


def test_index_html_has_pwa_tags(client):
    r = client.get("/")
    assert r.status_code == 200
    html = r.get_data(as_text=True)
    assert '<link rel="manifest" href="/manifest.webmanifest">' in html
    assert 'name="theme-color"' in html
    assert 'name="apple-mobile-web-app-capable"' in html
