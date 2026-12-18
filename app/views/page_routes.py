"""頁面路由：主頁面、媒體檔案、可列印工單/SOP、PWA（manifest / sw.js）。"""
import hashlib
import json
import os

from flask import Blueprint, Response, abort, g, render_template, request, send_from_directory

import config
from app.decorators import login_required
from app.models import sop as sop_model
from app.models import workorder as wo_model

bp = Blueprint("pages", __name__)

APP_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATIC_DIR = os.path.join(APP_DIR, "static")
INDEX_TEMPLATE = os.path.join(APP_DIR, "templates", "index.html")
SW_TEMPLATE = os.path.join(STATIC_DIR, "sw.js")
MANIFEST_FILE = os.path.join(STATIC_DIR, "manifest.webmanifest")
PRECACHE_DIRS = ("css", "js", "icons")


def _shell_files() -> list:
    """列出 App Shell 的 static 相對路徑清單（posix 格式，已排序）。"""
    files = []
    for sub in PRECACHE_DIRS:
        base = os.path.join(STATIC_DIR, sub)
        if not os.path.isdir(base):
            continue
        for root, _dirs, names in os.walk(base):
            for name in names:
                rel = os.path.relpath(os.path.join(root, name), STATIC_DIR).replace(os.sep, "/")
                files.append(rel)
    if os.path.isfile(os.path.join(STATIC_DIR, "icon.svg")):
        files.append("icon.svg")
    return sorted(files)


def _shell_version(files: list) -> str:
    """依 App Shell 檔案（含 index.html、sw.js、manifest）的實際內容計算 SHA-1 雜湊。"""
    h = hashlib.sha1()
    paths = [os.path.join(STATIC_DIR, f) for f in files] + [
        INDEX_TEMPLATE,
        SW_TEMPLATE,
        MANIFEST_FILE,
    ]
    for p in paths:
        if not os.path.isfile(p):
            continue
        h.update(os.path.relpath(p, APP_DIR).replace(os.sep, "/").encode("utf-8"))
        h.update(b"\0")
        with open(p, "rb") as f:
            h.update(f.read())
        h.update(b"\0")
    return h.hexdigest()[:12]


@bp.get("/")
def index():
    return render_template("index.html")


@bp.get("/login")
def login_page():
    return render_template("index.html")


@bp.get("/media/<path:filename>")
@login_required
def media(filename):
    """本機照片（sop_media/）；basename 防路徑穿越、不公開 .ann.json，並驗證多租戶存取權限。"""
    safe = os.path.basename(filename)
    if not safe or safe.startswith(".") or safe.endswith(".json"):
        abort(404)
    if not sop_model.can_user_access_media(config.DB_PATH, g.user, safe, config.MEDIA_DIR):
        abort(403)
    return send_from_directory(config.MEDIA_DIR, safe)


@bp.get("/manifest.webmanifest")
def manifest():
    """PWA Web App Manifest。"""
    with open(MANIFEST_FILE, "r", encoding="utf-8") as f:
        body = f.read()
    resp = Response(body, mimetype="application/manifest+json")
    resp.headers["Cache-Control"] = "no-cache"
    return resp


@bp.get("/sw.js")
def service_worker():
    """Service Worker（伺服器端注入 __CACHE_VERSION__ 與 __PRECACHE_URLS__）。"""
    files = _shell_files()
    precache = ["/", "/manifest.webmanifest"] + [f"/static/{f}" for f in files]
    with open(SW_TEMPLATE, "r", encoding="utf-8") as f:
        src = f.read()
    src = src.replace("__CACHE_VERSION__", _shell_version(files)).replace(
        "__PRECACHE_URLS__", json.dumps(precache, ensure_ascii=False)
    )
    resp = Response(src, mimetype="application/javascript")
    resp.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
    resp.headers["Service-Worker-Allowed"] = "/"
    return resp


@bp.get("/print/workorder/<int:wo_id>")
@login_required
def print_workorder(wo_id):
    """可列印工單單（僅工單擁有者或 admin 可存取）。"""
    owner = wo_model.get_work_order_owner(config.DB_PATH, wo_id)
    if not owner:
        abort(404)
    if g.user["role"] != "admin" and owner["operator_id"] != g.user["id"]:
        abort(403)
    wo = wo_model.get_work_order_detail(config.DB_PATH, wo_id)
    if not wo:
        abort(404)
    return render_template("print_workorder.html", wo=wo)


@bp.get("/print/sop/<int:sop_id>")
@login_required
def print_sop(sop_id):
    """可列印 SOP 工作指示單（需具檢視權限；預設 current_revision；未發佈或指定版號不存在回 404）。"""
    sop = sop_model.get_sop(config.DB_PATH, sop_id)
    if not sop:
        abort(404)
    access = sop_model.get_user_sop_access(config.DB_PATH, sop_id, g.user)
    if not sop_model.can_execute_access(access):
        if int(sop.get("current_revision") or 0) <= 0:
            abort(404)
        abort(403)
    rev_param = request.args.get("revision")
    if rev_param is not None and rev_param != "":
        try:
            rev = int(rev_param)
        except ValueError:
            abort(404)
    else:
        rev = int(sop.get("current_revision") or 0)
    if rev <= 0:
        abort(404)
    detail = sop_model.get_revision_detail(config.DB_PATH, sop_id, rev)
    if not detail:
        abort(404)
    return render_template("print_sop.html", detail=detail)
