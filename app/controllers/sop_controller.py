"""SOP 與步驟（M1 現場捕捉 + M2 編輯、排序、自檢項目與修訂發佈）。"""
import json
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


def _ann_sidecar_path(photo_name: str) -> str:
    safe = os.path.basename(str(photo_name or ""))
    return os.path.join(config.MEDIA_DIR, f"{safe}.ann.json")


def read_annotation_sidecar(photo_name: str):
    path = _ann_sidecar_path(photo_name)
    if not os.path.isfile(path):
        return None
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else None
    except (OSError, ValueError, TypeError):
        return None


def write_annotation_sidecar(photo_name: str, payload: dict) -> None:
    os.makedirs(config.MEDIA_DIR, exist_ok=True)
    path = _ann_sidecar_path(photo_name)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False)


def delete_media(names) -> None:
    for n in names or []:
        safe = os.path.basename(str(n))
        for p in (os.path.join(config.MEDIA_DIR, safe), _ann_sidecar_path(safe)):
            try:
                os.remove(p)
            except OSError:
                pass


def cleanup_step_photo_files(candidates) -> None:
    """清理不再被任何步驟或活躍標註側車檔（base_photo）引用的媒體檔與 .ann.json。"""
    cand_set = {os.path.basename(str(n)) for n in (candidates or []) if n}
    if not cand_set:
        return
    # 若候選照片本身帶有側車檔，將其 base_photo 一併納入候選檢查，避免孤兒底圖殘留
    extra_bases = set()
    for c in list(cand_set):
        meta = read_annotation_sidecar(c)
        if meta and isinstance(meta.get("base_photo"), str) and meta["base_photo"]:
            extra_bases.add(os.path.basename(meta["base_photo"]))
    cand_set |= extra_bases

    active_photos = sop_model.get_all_referenced_step_photos(_db())
    protected = set(active_photos)
    for ap in active_photos:
        meta = read_annotation_sidecar(ap)
        if meta and isinstance(meta.get("base_photo"), str) and meta["base_photo"]:
            protected.add(os.path.basename(meta["base_photo"]))

    removable = [c for c in cand_set if c not in protected]
    delete_media(removable)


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
    extra_bases = []
    pending_sidecars = []
    raw_files = [f for f in request.files.getlist("photo") if f is not None and f.filename]
    for idx, f in enumerate(raw_files):
        saved_name = save_upload(f)
        photo_names.append(saved_name)
        ann_str = request.form.get(f"photo_ann_{idx}")
        if ann_str:
            try:
                ann_obj = json.loads(ann_str)
            except ValueError:
                ann_obj = None
            if isinstance(ann_obj, dict) and isinstance(ann_obj.get("shapes"), list) and ann_obj["shapes"]:
                bf = request.files.get(f"photo_base_{idx}")
                base_name = save_upload(bf) if (bf is not None and bf.filename) else saved_name
                if base_name != saved_name:
                    extra_bases.append(base_name)
                pending_sidecars.append((
                    saved_name,
                    {
                        "version": 1,
                        "base_photo": base_name,
                        "shapes": ann_obj["shapes"],
                        "next_callout": int(ann_obj.get("next_callout") or 1),
                        "canvas_w": ann_obj.get("canvas_w"),
                        "canvas_h": ann_obj.get("canvas_h"),
                    },
                ))
    try:
        step_id, existed = sop_model.add_step_to_draft(
            _db(), sop_id, title, content,
            photo_names, client_uuid,
        )
    except ValueError as e:
        delete_media(photo_names + extra_bases)
        return jsonify(error=str(e)), 404
    if existed:
        if photo_names or extra_bases:
            delete_media(photo_names + extra_bases)  # 重傳多存的照片不保留
    else:
        for s_name, s_meta in pending_sidecars:
            write_annotation_sidecar(s_name, s_meta)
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
    cleanup_step_photo_files(names)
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


@bp.get("/api/steps/<int:step_id>/photos/<string:photo_name>/annotation")
@admin_required
def get_step_photo_annotation(step_id, photo_name):
    """讀取指定步驟照片的非破壞性標註圖層與乾淨底圖路徑。"""
    step = sop_model.get_step(_db(), step_id)
    if not step:
        return jsonify(error="步驟不存在"), 404
    safe_target = os.path.basename(photo_name)
    if safe_target not in (step.get("photo_names") or []):
        return jsonify(error="找不到指定的步驟照片"), 404

    meta = read_annotation_sidecar(safe_target)
    if meta and isinstance(meta.get("base_photo"), str):
        base_name = os.path.basename(meta["base_photo"])
        if os.path.isfile(os.path.join(config.MEDIA_DIR, base_name)):
            return jsonify(
                has_layers=True,
                base_photo=base_name,
                base_url=f"/media/{base_name}",
                shapes=meta.get("shapes") if isinstance(meta.get("shapes"), list) else [],
                next_callout=int(meta.get("next_callout") or 1),
                canvas_w=meta.get("canvas_w"),
                canvas_h=meta.get("canvas_h"),
            )

    return jsonify(
        has_layers=False,
        base_photo=safe_target,
        base_url=f"/media/{safe_target}",
        shapes=[],
        next_callout=1,
        canvas_w=None,
        canvas_h=None,
    )


@bp.put("/api/steps/<int:step_id>/photos/<string:photo_name>")
@admin_required
def replace_step_photo(step_id, photo_name):
    """以標註後的新圖片替換或另存步驟照片（Copy-on-Write + 保存可重編 .ann.json 圖層）。"""
    safe_target = os.path.basename(photo_name)
    f = request.files.get("photo")
    if f is None or not f.filename:
        return jsonify(error="請提供標註後的圖片檔"), 400
    copy_mode = str(request.form.get("mode", "replace")).strip().lower() == "copy"

    # 解析前端傳來的圖層 JSON（若有）
    ann_raw = request.form.get("annotation")
    ann_data = None
    if ann_raw:
        try:
            parsed = json.loads(ann_raw)
            if isinstance(parsed, dict):
                ann_data = parsed
        except ValueError:
            return jsonify(error="annotation 圖層格式錯誤"), 400

    old_meta = read_annotation_sidecar(safe_target)
    uploaded_base_name = None
    base_f = request.files.get("base_photo")
    if base_f is not None and base_f.filename:
        uploaded_base_name = save_upload(base_f)

    new_name = save_upload(f)
    try:
        updated, removable = sop_model.replace_or_copy_step_photo(
            _db(), step_id, safe_target, new_name, copy_mode=copy_mode
        )
    except LookupError as e:
        delete_media([new_name] + ([uploaded_base_name] if uploaded_base_name else []))
        return jsonify(error=str(e)), 404
    except KeyError as e:
        delete_media([new_name] + ([uploaded_base_name] if uploaded_base_name else []))
        return jsonify(error=str(e.args[0])), 404
    except ValueError as e:
        delete_media([new_name] + ([uploaded_base_name] if uploaded_base_name else []))
        return jsonify(error=str(e)), 400

    # 寫入新圖的標註圖層側車檔（必先於 cleanup_step_photo_files 以保護引用的 base_photo）
    if ann_data is not None:
        shapes = ann_data.get("shapes") if isinstance(ann_data.get("shapes"), list) else []
        if shapes:
            if uploaded_base_name:
                resolved_base = uploaded_base_name
            elif (
                old_meta
                and isinstance(old_meta.get("base_photo"), str)
                and os.path.isfile(os.path.join(config.MEDIA_DIR, os.path.basename(old_meta["base_photo"])))
            ):
                resolved_base = os.path.basename(old_meta["base_photo"])
            else:
                resolved_base = safe_target
            write_annotation_sidecar(
                new_name,
                {
                    "version": 1,
                    "base_photo": resolved_base,
                    "shapes": shapes,
                    "next_callout": int(ann_data.get("next_callout") or 1),
                    "canvas_w": ann_data.get("canvas_w"),
                    "canvas_h": ann_data.get("canvas_h"),
                },
            )
        elif uploaded_base_name:
            # 無標註物件時 new_name 本身即為乾淨新圖，多傳的 base_photo 不需留存
            delete_media([uploaded_base_name])
    elif uploaded_base_name:
        delete_media([uploaded_base_name])

    cleanup_step_photo_files(removable + [safe_target])
    return jsonify(updated)


@bp.delete("/api/steps/<int:step_id>/photos/<string:photo_name>")
@admin_required
def delete_step_photo(step_id, photo_name):
    """從草稿步驟刪除指定照片（若無其他修訂與側車檔引用才刪除磁碟檔）。"""
    safe_target = os.path.basename(photo_name)
    try:
        updated, removable = sop_model.remove_step_photo(_db(), step_id, safe_target)
    except LookupError as e:
        return jsonify(error=str(e)), 404
    except KeyError as e:
        return jsonify(error=str(e.args[0])), 404
    except ValueError as e:
        return jsonify(error=str(e)), 400
    cleanup_step_photo_files(removable)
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
