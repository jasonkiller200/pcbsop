"""頁面路由：主頁面 + 媒體檔案。"""
import os

from flask import Blueprint, abort, render_template, send_from_directory

import config

bp = Blueprint("pages", __name__)


@bp.get("/")
def index():
    return render_template("index.html")


@bp.get("/login")
def login_page():
    return render_template("index.html")


@bp.get("/media/<path:filename>")
def media(filename):
    """本機照片（sop_media/）；basename 防路徑穿越。"""
    safe = os.path.basename(filename)
    if not safe or safe.startswith("."):
        abort(404)
    return send_from_directory(config.MEDIA_DIR, safe)