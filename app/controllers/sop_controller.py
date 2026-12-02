"""SOP 與步驟（M1 現場捕捉：草稿修訂）。"""
import os
import re
import uuid
from datetime import datetime

from flask import Blueprint, jsonify, request, session

import config
from app.models import sop as sop_model
from app.models import user as user_model

bp = Blueprint("sops", __name__)

ALLOWED_IMG_EXTS = (".jpg", ".jpeg", ".png", ".webp", ".gif")


def _db() -> str:
    return config.DB_PATH


def _require_admin():
    """回 (user_row, None) 或 (None, error_response)。"""
    uid = session.get("user_id")
    if not uid:
        return None, (jsonify(error="尚未登入"), 401)
    row = user_model.get_user_by_id(_db(), uid)
    if not row or row["role"] != "admin":
        return None, (jsonify(error="需要管理員權限"), 403)
    return row, None


def _clean_name(name: str) -> str:
    name = os.path.basename(name or "")
    name = re.sub(r"[^\w.\-]", "_", name, flags=re.UNICODE)
    return name or "file"


def save_upload(file_storage) -> str:
    """照片存 sop_media/（檔名消毒 + 時間戳 + uuid 防撞名），回檔名。"""
    media_dir = config.MEDIA_DIR
    os.makedirs(media_dir, exist_ok=True)
    base, ext = os.path.splitext(_clean_name(file_storage.filename))
    ext = (ext or "").lower()
    if ext not in ALLOWED_IMG_EXTS:
        ext = ".jpg"
    stamp = datetime.now().strftime("%Y%m%d%H%M%S")
    name = f"step_{stamp}_{uuid.uuid4().hex[:8]}{ext}"
    file_storage.save(os.path.join(media_dir, name))
    return name


def delete_media(names) -> None:
    for n in names or []:
        try:
            os.remove(os.path.join(config.MEDIA_DIR, os.path.basename(str(n))))
        except OSError:
            pass


@bp.get("/api/sops")
def list_sops():
    _, err = _require_admin()
    if err:
        return err
    return jsonify(sop_model.list_sops(_db()))


@bp.post("/api/sops")
def create_sop():
    row, err = _require_admin()
    if err:
        return err
    data = request.get_json(silent=True) or {}
    title = str(data.get("title_zh", "")).strip()
    machine_model = str(data.get("machine_model", "")).strip() or None
    if not title:
        return jsonify(error="請輸入 SOP 標題"), 400
    sop_id = sop_model.create_sop(_db(), title, machine_model, row["id"])
    return jsonify(sop_model.get_sop(_db(), sop_id)), 201


@bp.get("/api/sops/<int:sop_id>")
def get_sop(sop_id):
    _, err = _require_admin()
    if err:
        return err
    data = sop_model.get_sop_detail(_db(), sop_id)
    if not data:
        return jsonify(error="SOP 不存在"), 404
    return jsonify(data)


@bp.post("/api/sops/<int:sop_id>/steps")
def add_step(sop_id):
    """新增步驟到草稿（multipart：title / content / photo / client_uuid）。

    client_uuid 冪等：離線重傳同一筆回 200 與既有 id。
    """
    _, err = _require_admin()
    if err:
        return err
    title = str(request.form.get("title", "")).strip()
    content = str(request.form.get("content", "")).strip()
    client_uuid = str(request.form.get("client_uuid", "")).strip() or None
    if not title:
        return jsonify(error="請輸入步驟標題"), 400
    photo_name = None
    f = request.files.get("photo")
    if f is not None and f.filename:
        photo_name = save_upload(f)
    try:
        step_id, existed = sop_model.add_step_to_draft(
            _db(), sop_id, title, content,
            [photo_name] if photo_name else [], client_uuid,
        )
    except ValueError as e:
        return jsonify(error=str(e)), 404
    if existed and photo_name:
        delete_media([photo_name])  # 重傳多存的照片不保留
    return jsonify(sop_model.get_step(_db(), step_id)), (200 if existed else 201)


@bp.put("/api/steps/<int:step_id>")
def update_step(step_id):
    _, err = _require_admin()
    if err:
        return err
    data = request.get_json(silent=True) or {}
    ok = sop_model.update_step(
        _db(), step_id,
        title_zh=str(data["title_zh"]).strip() if "title_zh" in data else None,
        content_zh=data.get("content_zh") if "content_zh" in data else None,
    )
    if not ok:
        return jsonify(error="步驟不存在或無更新內容"), 404
    return jsonify(sop_model.get_step(_db(), step_id))


@bp.delete("/api/steps/<int:step_id>")
def delete_step(step_id):
    _, err = _require_admin()
    if err:
        return err
    deleted, names = sop_model.delete_step(_db(), step_id)
    if not deleted:
        return jsonify(error="步驟不存在"), 404
    delete_media(names)
    return jsonify(ok=True)