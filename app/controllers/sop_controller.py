"""SOP 與步驟（M1 現場捕捉 + M2 編輯、排序、自檢項目與修訂發佈）。"""
import os
import re
import uuid
from datetime import datetime

from flask import Blueprint, g, jsonify, request

import config
from app.decorators import admin_required, login_required
from app.models import sop as sop_model

bp = Blueprint("sops", __name__)

ALLOWED_IMG_EXTS = (".jpg", ".jpeg", ".png", ".webp", ".gif")


def _db() -> str:
    return config.DB_PATH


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


def _parse_optional_float(value, field_name: str):
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        raise ValueError(f"{field_name} 須為數值")
    try:
        return float(value)
    except (TypeError, ValueError):
        raise ValueError(f"{field_name} 須為數值")


@bp.get("/api/sops")
@login_required
def list_sops():
    """SOP 清單：admin 看全部，operator 只看已發佈 SOP。"""
    published_only = g.user["role"] != "admin"
    return jsonify(sop_model.list_sops(_db(), published_only=published_only))


@bp.post("/api/sops")
@admin_required
def create_sop():
    data = request.get_json(silent=True) or {}
    title = str(data.get("title_zh", "")).strip()
    machine_model = str(data.get("machine_model", "")).strip() or None
    if not title:
        return jsonify(error="請輸入 SOP 標題"), 400
    sop_id = sop_model.create_sop(_db(), title, machine_model, g.user["id"])
    return jsonify(sop_model.get_sop(_db(), sop_id)), 201


@bp.get("/api/sops/<int:sop_id>")
@login_required
def get_sop(sop_id):
    """取得 SOP 草稿詳情（僅 admin 可看；operator 回 404）。"""
    if g.user["role"] != "admin":
        return jsonify(error="SOP 不存在"), 404
    data = sop_model.get_sop_detail(_db(), sop_id)
    if not data:
        return jsonify(error="SOP 不存在"), 404
    return jsonify(data)


@bp.put("/api/sops/<int:sop_id>")
@admin_required
def update_sop(sop_id):
    """更新 SOP 主檔標題（中/英）與機型。"""
    data = request.get_json(silent=True) or {}
    fields = {}
    if "title_zh" in data:
        title_zh = str(data["title_zh"] or "").strip()
        if not title_zh:
            return jsonify(error="SOP 標題不可為空"), 400
        fields["title_zh"] = title_zh
    if "title_en" in data:
        val = data["title_en"]
        fields["title_en"] = None if val is None else (str(val).strip() or None)
    if "machine_model" in data:
        val = data["machine_model"]
        fields["machine_model"] = None if val is None else (str(val).strip() or None)
    if not fields:
        return jsonify(error="請提供至少一個更新欄位"), 400
    ok = sop_model.update_sop(_db(), sop_id, fields)
    if not ok:
        return jsonify(error="SOP 不存在"), 404
    return jsonify(sop_model.get_sop(_db(), sop_id))


@bp.post("/api/sops/<int:sop_id>/steps")
@admin_required
def add_step(sop_id):
    """新增步驟到草稿（multipart：title / content / photo / client_uuid）。

    client_uuid 冪等：離線重傳同一筆回 200 與既有 id。
    """
    title = str(request.form.get("title", "")).strip()
    content = str(request.form.get("content", "")).strip()
    client_uuid = str(request.form.get("client_uuid", "")).strip() or None
    if not title:
        return jsonify(error="請輸入步驟標題"), 400
    photo_names = []
    for f in request.files.getlist("photo"):
        if f is not None and f.filename:
            photo_names.append(save_upload(f))
    try:
        step_id, existed = sop_model.add_step_to_draft(
            _db(), sop_id, title, content,
            photo_names, client_uuid,
        )
    except ValueError as e:
        delete_media(photo_names)
        return jsonify(error=str(e)), 404
    if existed and photo_names:
        delete_media(photo_names)  # 重傳多存的照片不保留
    return jsonify(sop_model.get_step(_db(), step_id)), (200 if existed else 201)


@bp.put("/api/steps/<int:step_id>")
@admin_required
def update_step(step_id):
    """更新步驟欄位（中英雙語標題/說明/警告、工具、規格、預估時間）。"""
    data = request.get_json(silent=True) or {}
    fields = {}
    if "title_zh" in data:
        title_zh = str(data["title_zh"] or "").strip()
        if not title_zh:
            return jsonify(error="步驟標題不可為空"), 400
        fields["title_zh"] = title_zh
    for key in ("title_en", "tool", "spec"):
        if key in data:
            val = data[key]
            fields[key] = None if val is None else str(val).strip()
    for key in ("content_zh", "content_en", "warnings_zh", "warnings_en"):
        if key in data:
            val = data[key]
            fields[key] = None if val is None else str(val)
    if "duration_min" in data:
        val = data["duration_min"]
        if val is None or val == "":
            fields["duration_min"] = None
        elif isinstance(val, bool):
            return jsonify(error="預估時間須為非負整數"), 400
        else:
            try:
                num = int(val)
            except (TypeError, ValueError):
                return jsonify(error="預估時間須為非負整數"), 400
            if num < 0:
                return jsonify(error="預估時間不可為負數"), 400
            fields["duration_min"] = num

    if not fields:
        if not sop_model.get_step(_db(), step_id):
            return jsonify(error="步驟不存在"), 404
        return jsonify(error="無更新內容"), 400
    ok = sop_model.update_step(_db(), step_id, fields=fields)
    if not ok:
        return jsonify(error="步驟不存在"), 404
    return jsonify(sop_model.get_step(_db(), step_id))


@bp.delete("/api/steps/<int:step_id>")
@admin_required
def delete_step(step_id):
    deleted, names = sop_model.delete_step(_db(), step_id)
    if not deleted:
        return jsonify(error="步驟不存在"), 404
    delete_media(names)
    return jsonify(ok=True)


@bp.post("/api/steps/<int:step_id>/photos")
@admin_required
def add_step_photos(step_id):
    """補傳一張或多張照片至草稿步驟（multipart: photo）。"""
    files = [f for f in request.files.getlist("photo") if f is not None and f.filename]
    if not files:
        return jsonify(error="請選擇要上傳的照片"), 400
    saved_names = [save_upload(f) for f in files]
    try:
        updated = sop_model.append_step_photos(_db(), step_id, saved_names)
    except LookupError as e:
        delete_media(saved_names)
        return jsonify(error=str(e)), 404
    except ValueError as e:
        delete_media(saved_names)
        return jsonify(error=str(e)), 400
    return jsonify(updated), 201


@bp.put("/api/steps/<int:step_id>/photos/order")
@admin_required
def reorder_step_photos(step_id):
    """重排步驟照片順序（例如將指定照片移至第一張主圖）。"""
    data = request.get_json(silent=True) or {}
    names = data.get("photo_names")
    if not isinstance(names, list) or any(not isinstance(x, str) or not x.strip() for x in names):
        return jsonify(error="photo_names 須為字串陣列"), 400
    clean = [os.path.basename(x.strip()) for x in names]
    try:
        updated = sop_model.reorder_step_photos(_db(), step_id, clean)
    except LookupError as e:
        return jsonify(error=str(e)), 404
    except ValueError as e:
        return jsonify(error=str(e)), 400
    return jsonify(updated)


@bp.put("/api/steps/<int:step_id>/photos/<string:photo_name>")
@admin_required
def replace_step_photo(step_id, photo_name):
    """以標註後的新圖片替換或另存步驟照片（Copy-on-Write，保護歷史修訂原圖）。"""
    safe_target = os.path.basename(photo_name)
    f = request.files.get("photo")
    if f is None or not f.filename:
        return jsonify(error="請提供標註後的圖片檔"), 400
    copy_mode = str(request.form.get("mode", "replace")).strip().lower() == "copy"
    new_name = save_upload(f)
    try:
        updated, removable = sop_model.replace_or_copy_step_photo(
            _db(), step_id, safe_target, new_name, copy_mode=copy_mode
        )
    except LookupError as e:
        delete_media([new_name])
        return jsonify(error=str(e)), 404
    except KeyError as e:
        delete_media([new_name])
        return jsonify(error=str(e.args[0])), 404
    except ValueError as e:
        delete_media([new_name])
        return jsonify(error=str(e)), 400
    delete_media(removable)
    return jsonify(updated)


@bp.delete("/api/steps/<int:step_id>/photos/<string:photo_name>")
@admin_required
def delete_step_photo(step_id, photo_name):
    """從草稿步驟刪除指定照片（若無其他修訂引用才刪除磁碟檔）。"""
    safe_target = os.path.basename(photo_name)
    try:
        updated, removable = sop_model.remove_step_photo(_db(), step_id, safe_target)
    except LookupError as e:
        return jsonify(error=str(e)), 404
    except KeyError as e:
        return jsonify(error=str(e.args[0])), 404
    except ValueError as e:
        return jsonify(error=str(e)), 400
    delete_media(removable)
    return jsonify(updated)


@bp.put("/api/sops/<int:sop_id>/steps/order")
@admin_required
def reorder_steps(sop_id):
    """重排目前草稿修訂的全部步驟順序（seq 1..n）。"""
    data = request.get_json(silent=True) or {}
    order = data.get("order")
    if not isinstance(order, list) or any(isinstance(x, bool) or not isinstance(x, int) for x in order):
        return jsonify(error="order 須為步驟 ID 整數清單"), 400
    try:
        sop_model.reorder_draft_steps(_db(), sop_id, order)
    except LookupError as e:
        return jsonify(error=str(e)), 404
    except ValueError as e:
        return jsonify(error=str(e)), 400
    return jsonify(ok=True)


@bp.put("/api/steps/<int:step_id>/check-items")
@admin_required
def replace_check_items(step_id):
    """整批取代步驟的自檢項目清單（seq 1..n）。"""
    data = request.get_json(silent=True) or {}
    raw_items = data.get("items")
    if not isinstance(raw_items, list):
        return jsonify(error="items 須為陣列"), 400

    cleaned = []
    for raw in raw_items:
        if not isinstance(raw, dict):
            return jsonify(error="自檢項目格式錯誤"), 400
        label_zh = str(raw.get("label_zh", "")).strip()
        if not label_zh:
            return jsonify(error="自檢項目中文名稱不可為空"), 400
        item_type = raw.get("type")
        if item_type not in sop_model.VALID_CHECK_ITEM_TYPES:
            return jsonify(error=f"不支援的自檢項目類型：{item_type}"), 400
        label_en_raw = raw.get("label_en")
        label_en = None if label_en_raw is None else (str(label_en_raw).strip() or None)
        unit_raw = raw.get("unit")
        unit = None if unit_raw is None else (str(unit_raw).strip() or None)
        try:
            min_value = _parse_optional_float(raw.get("min_value"), "min_value")
            max_value = _parse_optional_float(raw.get("max_value"), "max_value")
        except ValueError as e:
            return jsonify(error=str(e)), 400
        required = 1 if "required" not in raw else (1 if bool(raw["required"]) else 0)
        cleaned.append({
            "label_zh": label_zh,
            "label_en": label_en,
            "type": item_type,
            "unit": unit,
            "min_value": min_value,
            "max_value": max_value,
            "required": required,
        })

    try:
        saved = sop_model.replace_check_items(_db(), step_id, cleaned)
    except LookupError as e:
        return jsonify(error=str(e)), 404
    return jsonify(items=saved)


@bp.post("/api/sops/<int:sop_id>/publish")
@admin_required
def publish_sop(sop_id):
    """發佈目前草稿修訂為正式版本，並複製建立新草稿。"""
    data = request.get_json(silent=True) or {}
    note = str(data.get("note", "")).strip() or None
    try:
        updated_sop, pub_rev = sop_model.publish_sop(_db(), sop_id, note, g.user["id"])
    except LookupError as e:
        return jsonify(error=str(e)), 404
    except ValueError as e:
        return jsonify(error=str(e)), 400
    return jsonify(sop=updated_sop, published_revision=pub_rev)


@bp.get("/api/sops/<int:sop_id>/revisions")
@admin_required
def list_revisions(sop_id):
    """列出已發佈修訂歷史（revision 降序）。"""
    revs = sop_model.list_revisions(_db(), sop_id)
    if revs is None:
        return jsonify(error="SOP 不存在"), 404
    return jsonify(revs)


@bp.get("/api/sops/<int:sop_id>/revisions/<int:rev>")
@admin_required
def get_revision(sop_id, rev):
    """取得指定已發佈修訂的唯讀內容。"""
    detail = sop_model.get_revision_detail(_db(), sop_id, rev)
    if detail is None:
        return jsonify(error="修訂版本不存在"), 404
    return jsonify(detail)
