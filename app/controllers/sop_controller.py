"""SOP 與步驟控制器（多人分權隔離、共同編輯樂觀鎖、SOP 刪除防呆、Git 結構化 Diff 與版本還原）。"""
import json
import os
import re
import uuid
from datetime import datetime

from flask import Blueprint, g, jsonify, request

import config
from app.decorators import admin_required, check_write_quota, login_required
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


def _require_sop_edit(sop_id: int, check_quota: bool = True):
    """確認目前登入者對 sop_id 具備編輯權限（admin / owner / edit）且未過期。"""
    if g.user["role"] == "operator":
        return None, (jsonify(error="需要管理員或編輯權限"), 403)
    if check_quota:
        ok_q, err_q = check_write_quota(g.user)
        if not ok_q:
            return None, (jsonify(error=err_q, code="license_expired"), 403)
    access = sop_model.get_user_sop_access(_db(), sop_id, g.user)
    if access is None:
        return None, (jsonify(error="SOP 不存在"), 404)
    if not sop_model.can_edit_access(access):
        return None, (jsonify(error="無權限編輯此 SOP"), 403)
    return access, None


def _require_step_edit(step_id: int, check_quota: bool = True):
    """確認目前登入者對 step_id 所屬 SOP 具備編輯權限。"""
    if g.user["role"] == "operator":
        return None, (jsonify(error="需要管理員或編輯權限"), 403)
    if check_quota:
        ok_q, err_q = check_write_quota(g.user)
        if not ok_q:
            return None, (jsonify(error=err_q, code="license_expired"), 403)
    sop_id = sop_model.get_step_sop_id(_db(), step_id)
    if sop_id is None:
        return None, (jsonify(error="步驟不存在"), 404)
    access = sop_model.get_user_sop_access(_db(), sop_id, g.user)
    if access is None:
        return None, (jsonify(error="步驟不存在"), 404)
    if not sop_model.can_edit_access(access):
        return None, (jsonify(error="無權限編輯此步驟"), 403)
    return sop_id, None


@bp.get("/api/sops")
@login_required
def list_sops():
    """SOP 清單：依角色與授權矩陣回傳可見 SOP（預設私有）。"""
    return jsonify(sop_model.list_sops_for_user(_db(), g.user))


@bp.post("/api/sops")
@login_required
def create_sop():
    """建立新 SOP（admin 與 author 可建；預設私有 owner_id = g.user['id']；檢查效期與數量配額）。"""
    if g.user["role"] not in ("admin", "author"):
        return jsonify(error="需要管理員或 SOP 建立權限"), 403
    ok_q, err_q = check_write_quota(g.user)
    if not ok_q:
        return jsonify(error=err_q, code="license_expired"), 403

    if g.user["role"] != "admin" and g.user["max_sops"] is not None:
        max_limit = int(g.user["max_sops"])
        cur_cnt = sop_model.count_user_sops(_db(), g.user["id"])
        if cur_cnt >= max_limit:
            return (
                jsonify(
                    error=f"已達帳號 SOP 建立數量上限（{cur_cnt}/{max_limit}），請聯絡管理員擴充配額",
                    code="quota_exceeded",
                    current=cur_cnt,
                    max_sops=max_limit,
                ),
                403,
            )

    data = request.get_json(silent=True) or {}
    title_zh = str(data.get("title_zh", "") or "").strip()
    title_en = str(data.get("title_en", "") or "").strip() or None
    machine_model = str(data.get("machine_model", "") or "").strip() or None
    if not title_zh and not title_en:
        return jsonify(error="請輸入 SOP 標題"), 400
    sop_id = sop_model.create_sop(_db(), title_zh, machine_model, g.user["id"], title_en=title_en)
    created = sop_model.get_sop(_db(), sop_id)
    created["my_access"] = sop_model.get_user_sop_access(_db(), sop_id, g.user)
    return jsonify(created), 201


@bp.get("/api/sops/<int:sop_id>")
@login_required
def get_sop(sop_id):
    """取得 SOP 草稿詳情（僅具備編輯權限者可看草稿；operator 或無權限者回 404）。"""
    access = sop_model.get_user_sop_access(_db(), sop_id, g.user)
    if access is None or not sop_model.can_edit_access(access):
        return jsonify(error="SOP 不存在"), 404
    data = sop_model.get_sop_detail(_db(), sop_id)
    if not data:
        return jsonify(error="SOP 不存在"), 404
    data["sop"]["my_access"] = access
    return jsonify(data)


@bp.put("/api/sops/<int:sop_id>")
@login_required
def update_sop(sop_id):
    """更新 SOP 主檔標題（中/英）與機型。"""
    access, err = _require_sop_edit(sop_id)
    if err:
        return err

    data = request.get_json(silent=True) or {}
    existing_sop = sop_model.get_sop(_db(), sop_id)
    if not existing_sop:
        return jsonify(error="SOP 不存在"), 404
    fields = {}
    if "title_zh" in data:
        fields["title_zh"] = str(data["title_zh"] or "").strip()
    if "title_en" in data:
        val = data["title_en"]
        fields["title_en"] = None if val is None else (str(val).strip() or None)
    if "machine_model" in data:
        val = data["machine_model"]
        fields["machine_model"] = None if val is None else (str(val).strip() or None)
    if not fields:
        return jsonify(error="請提供至少一個更新欄位"), 400
    final_zh = fields["title_zh"] if "title_zh" in fields else (existing_sop.get("title_zh") or "").strip()
    final_en = fields["title_en"] if "title_en" in fields else (existing_sop.get("title_en") or "").strip()
    if not final_zh and not final_en:
        return jsonify(error="SOP 標題不可為空"), 400
    ok = sop_model.update_sop(_db(), sop_id, fields, user_id=g.user["id"])
    if not ok:
        return jsonify(error="SOP 不存在"), 404
    updated = sop_model.get_sop(_db(), sop_id)
    updated["my_access"] = access
    return jsonify(updated)


@bp.delete("/api/sops/<int:sop_id>")
@login_required
def delete_sop(sop_id):
    """刪除整份 SOP（僅建立者 owner 或 admin 可刪除；有歷史工單預設 409，admin 傳 ?force=1 可強制連同工單刪除）。"""
    if g.user["role"] == "operator":
        return jsonify(error="需要管理員或擁有者權限"), 403
    if g.user["role"] != "admin":
        ok_q, err_q = check_write_quota(g.user)
        if not ok_q:
            return jsonify(error=err_q, code="license_expired"), 403

    access = sop_model.get_user_sop_access(_db(), sop_id, g.user)
    if access is None:
        return jsonify(error="SOP 不存在"), 404
    if access not in ("admin", "owner"):
        return jsonify(error="僅 SOP 建立者或系統管理員可刪除整份 SOP"), 403

    force = request.args.get("force") == "1"
    if force and g.user["role"] != "admin":
        return jsonify(error="此 SOP 含有歷史工單紀錄，僅系統管理員可執行強制刪除"), 403

    ok, code, wo_cnt, rem_steps, rem_wo_photos = sop_model.delete_sop(
        _db(), sop_id, force_with_workorders=force
    )
    if not ok:
        if code == 404:
            return jsonify(error="SOP 不存在"), 404
        return (
            jsonify(
                error=f"此 SOP 已有 {wo_cnt} 筆歷史工單紀錄，預設禁止刪除以保護生產稽核軌跡",
                code="has_work_orders",
                work_order_count=wo_cnt,
                can_force=(g.user["role"] == "admin"),
            ),
            409,
        )

    cleanup_step_photo_files(rem_steps)
    delete_media(rem_wo_photos)
    return jsonify(ok=True, deleted_work_orders=wo_cnt)


@bp.get("/api/sops/<int:sop_id>/permissions")
@admin_required
def get_sop_permissions(sop_id):
    """讀取 SOP 開放權限設定（admin 專用）。"""
    perms = sop_model.get_sop_permissions(_db(), sop_id)
    if perms is None:
        return jsonify(error="SOP 不存在"), 404
    return jsonify(perms)


@bp.put("/api/sops/<int:sop_id>/permissions")
@admin_required
def update_sop_permissions(sop_id):
    """整批設定 SOP 開放權限（admin 專用：is_public + grants[{user_id, access_level}]）。"""
    data = request.get_json(silent=True) or {}
    is_public = bool(data.get("is_public"))
    grants = data.get("grants")
    if grants is not None and not isinstance(grants, list):
        return jsonify(error="grants 須為陣列"), 400
    try:
        updated = sop_model.set_sop_permissions(
            _db(), sop_id, is_public=is_public, grants=grants or [], granted_by=g.user["id"]
        )
    except LookupError as e:
        return jsonify(error=str(e)), 404
    except (ValueError, KeyError, TypeError) as e:
        return jsonify(error=str(e)), 400
    return jsonify(updated)


@bp.post("/api/sops/<int:sop_id>/steps")
@login_required
def add_step(sop_id):
    """新增步驟到草稿（multipart：title / content / photo / client_uuid）。"""
    _access, err = _require_sop_edit(sop_id)
    if err:
        return err

    title = str(request.form.get("title", "")).strip()
    content = str(request.form.get("content", "")).strip()
    lang = str(request.form.get("lang", "zh")).strip().lower()
    client_uuid = str(request.form.get("client_uuid", "")).strip() or None
    if not title:
        return jsonify(error="請輸入步驟標題"), 400
    if lang == "en":
        title_zh, content_zh = "", None
        title_en, content_en = title, (content or None)
    else:
        title_zh, content_zh = title, content
        title_en, content_en = None, None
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
            _db(), sop_id, title_zh, content_zh,
            photo_names, client_uuid, user_id=g.user["id"],
            title_en=title_en, content_en=content_en,
        )
    except sop_model.ConflictError as e:
        delete_media(photo_names + extra_bases)
        return jsonify(error=str(e)), 409
    except ValueError as e:
        delete_media(photo_names + extra_bases)
        return jsonify(error=str(e)), 404
    if existed:
        if photo_names or extra_bases:
            delete_media(photo_names + extra_bases)
    else:
        for s_name, s_meta in pending_sidecars:
            write_annotation_sidecar(s_name, s_meta)
    return jsonify(sop_model.get_step(_db(), step_id)), (200 if existed else 201)


@bp.put("/api/steps/<int:step_id>")
@login_required
def update_step(step_id):
    """更新步驟欄位（支援 expected_updated_at 共同編輯樂觀鎖，衝突回 409）。"""
    _sop_id, err = _require_step_edit(step_id)
    if err:
        return err

    data = request.get_json(silent=True) or {}
    existing_step = sop_model.get_step(_db(), step_id)
    if not existing_step:
        return jsonify(error="步驟不存在"), 404
    fields = {}
    if "title_zh" in data:
        fields["title_zh"] = str(data["title_zh"] or "").strip()
    for key in ("title_en", "tool", "spec"):
        if key in data:
            val = data[key]
            fields[key] = None if val is None else str(val).strip()
    for key in ("content_zh", "content_en", "warnings_zh", "warnings_en"):
        if key in data:
            val = data[key]
            fields[key] = None if val is None else str(val)
    if "title_zh" in fields or "title_en" in fields:
        final_zh = fields["title_zh"] if "title_zh" in fields else (existing_step.get("title_zh") or "").strip()
        final_en = (fields["title_en"] or "").strip() if "title_en" in fields else (existing_step.get("title_en") or "").strip()
        if not final_zh and not final_en:
            return jsonify(error="步驟標題不可為空"), 400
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

    expected_updated_at = (
        str(data["expected_updated_at"]).strip()
        if data.get("expected_updated_at")
        else None
    )
    try:
        ok = sop_model.update_step(
            _db(),
            step_id,
            fields=fields,
            user_id=g.user["id"],
            expected_updated_at=expected_updated_at,
        )
    except sop_model.ConflictError as e:
        latest = sop_model.get_step(_db(), step_id)
        return (
            jsonify(
                error=str(e),
                code="conflict",
                latest_step=latest,
            ),
            409,
        )
    except ValueError as e:
        return jsonify(error=str(e)), 409
    if not ok:
        return jsonify(error="步驟不存在"), 404
    return jsonify(sop_model.get_step(_db(), step_id))


@bp.delete("/api/steps/<int:step_id>")
@login_required
def delete_step(step_id):
    _sop_id, err = _require_step_edit(step_id)
    if err:
        return err
    try:
        deleted, names = sop_model.delete_step(_db(), step_id, user_id=g.user["id"])
    except ValueError as e:
        return jsonify(error=str(e)), 409
    if not deleted:
        return jsonify(error="步驟不存在"), 404
    cleanup_step_photo_files(names)
    return jsonify(ok=True)


@bp.post("/api/steps/<int:step_id>/photos")
@login_required
def add_step_photos(step_id):
    """補傳一張或多張照片至草稿步驟（multipart: photo）。"""
    _sop_id, err = _require_step_edit(step_id)
    if err:
        return err
    files = [f for f in request.files.getlist("photo") if f is not None and f.filename]
    if not files:
        return jsonify(error="請選擇要上傳的照片"), 400
    saved_names = [save_upload(f) for f in files]
    try:
        updated = sop_model.append_step_photos(
            _db(), step_id, saved_names, user_id=g.user["id"]
        )
    except LookupError as e:
        delete_media(saved_names)
        return jsonify(error=str(e)), 404
    except ValueError as e:
        delete_media(saved_names)
        return jsonify(error=str(e)), 400
    return jsonify(updated), 201


@bp.put("/api/steps/<int:step_id>/photos/order")
@login_required
def reorder_step_photos(step_id):
    """重排步驟照片順序（例如將指定照片移至第一張主圖）。"""
    _sop_id, err = _require_step_edit(step_id)
    if err:
        return err
    data = request.get_json(silent=True) or {}
    names = data.get("photo_names")
    if not isinstance(names, list) or any(not isinstance(x, str) or not x.strip() for x in names):
        return jsonify(error="photo_names 須為字串陣列"), 400
    clean = [os.path.basename(x.strip()) for x in names]
    try:
        updated = sop_model.reorder_step_photos(
            _db(), step_id, clean, user_id=g.user["id"]
        )
    except LookupError as e:
        return jsonify(error=str(e)), 404
    except ValueError as e:
        return jsonify(error=str(e)), 400
    return jsonify(updated)


@bp.get("/api/steps/<int:step_id>/photos/<string:photo_name>/annotation")
@login_required
def get_step_photo_annotation(step_id, photo_name):
    """讀取指定步驟照片的非破壞性標註圖層與乾淨底圖路徑。"""
    _sop_id, err = _require_step_edit(step_id, check_quota=False)
    if err:
        return err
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
@login_required
def replace_step_photo(step_id, photo_name):
    """以標註後的新圖片替換或另存步驟照片（Copy-on-Write + 保存可重編 .ann.json 圖層）。"""
    _sop_id, err = _require_step_edit(step_id)
    if err:
        return err
    safe_target = os.path.basename(photo_name)
    f = request.files.get("photo")
    if f is None or not f.filename:
        return jsonify(error="請提供標註後的圖片檔"), 400
    copy_mode = str(request.form.get("mode", "replace")).strip().lower() == "copy"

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
            _db(), step_id, safe_target, new_name, copy_mode=copy_mode, user_id=g.user["id"]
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
            delete_media([uploaded_base_name])
    elif uploaded_base_name:
        delete_media([uploaded_base_name])

    cleanup_step_photo_files(removable + [safe_target])
    return jsonify(updated)


@bp.delete("/api/steps/<int:step_id>/photos/<string:photo_name>")
@login_required
def delete_step_photo(step_id, photo_name):
    """從草稿步驟刪除指定照片（若無其他修訂與側車檔引用才刪除磁碟檔）。"""
    _sop_id, err = _require_step_edit(step_id)
    if err:
        return err
    safe_target = os.path.basename(photo_name)
    try:
        updated, removable = sop_model.remove_step_photo(
            _db(), step_id, safe_target, user_id=g.user["id"]
        )
    except LookupError as e:
        return jsonify(error=str(e)), 404
    except KeyError as e:
        return jsonify(error=str(e.args[0])), 404
    except ValueError as e:
        return jsonify(error=str(e)), 400
    cleanup_step_photo_files(removable)
    return jsonify(updated)


@bp.put("/api/sops/<int:sop_id>/steps/order")
@login_required
def reorder_steps(sop_id):
    """重排目前草稿修訂的全部步驟順序（seq 1..n）。"""
    _access, err = _require_sop_edit(sop_id)
    if err:
        return err
    data = request.get_json(silent=True) or {}
    order = data.get("order")
    if not isinstance(order, list) or any(isinstance(x, bool) or not isinstance(x, int) for x in order):
        return jsonify(error="order 須為步驟 ID 整數清單"), 400
    try:
        sop_model.reorder_draft_steps(_db(), sop_id, order, user_id=g.user["id"])
    except LookupError as e:
        return jsonify(error=str(e)), 404
    except ValueError as e:
        return jsonify(error=str(e)), 400
    return jsonify(ok=True)


@bp.put("/api/steps/<int:step_id>/check-items")
@login_required
def replace_check_items(step_id):
    """整批取代步驟的自檢項目清單（seq 1..n）。"""
    _sop_id, err = _require_step_edit(step_id)
    if err:
        return err
    data = request.get_json(silent=True) or {}
    raw_items = data.get("items")
    if not isinstance(raw_items, list):
        return jsonify(error="items 須為陣列"), 400

    cleaned = []
    for raw in raw_items:
        if not isinstance(raw, dict):
            return jsonify(error="自檢項目格式錯誤"), 400
        label_zh = str(raw.get("label_zh", "") or "").strip()
        label_en_raw = raw.get("label_en")
        label_en = None if label_en_raw is None else (str(label_en_raw).strip() or None)
        if not label_zh and not label_en:
            return jsonify(error="自檢項目中文或英文名稱至少須填寫一項"), 400
        item_type = raw.get("type")
        if item_type not in sop_model.VALID_CHECK_ITEM_TYPES:
            return jsonify(error=f"不支援的自檢項目類型：{item_type}"), 400
        unit_raw = raw.get("unit")
        unit = None if unit_raw is None else (str(unit_raw).strip() or None)
        try:
            min_value = _parse_optional_float(raw.get("min_value"), "min_value")
            max_value = _parse_optional_float(raw.get("max_value"), "max_value")
        except ValueError as e:
            return jsonify(error=str(e)), 400
        if min_value is not None and not (min_value == min_value and abs(min_value) != float("inf")):
            return jsonify(error="min_value 須為有限數值"), 400
        if max_value is not None and not (max_value == max_value and abs(max_value) != float("inf")):
            return jsonify(error="max_value 須為有限數值"), 400
        if min_value is not None and max_value is not None and min_value > max_value:
            return jsonify(error="容差下限不可大於上限"), 400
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
        saved = sop_model.replace_check_items(
            _db(), step_id, cleaned, user_id=g.user["id"]
        )
    except LookupError as e:
        return jsonify(error=str(e)), 404
    except ValueError as e:
        return jsonify(error=str(e)), 409
    return jsonify(items=saved)


@bp.post("/api/sops/<int:sop_id>/publish")
@login_required
def publish_sop(sop_id):
    """發佈目前草稿修訂為正式版本，並複製建立新草稿。"""
    access, err = _require_sop_edit(sop_id)
    if err:
        return err
    data = request.get_json(silent=True) or {}
    note = str(data.get("note", "")).strip() or None
    try:
        updated_sop, pub_rev = sop_model.publish_sop(_db(), sop_id, note, g.user["id"])
    except LookupError as e:
        return jsonify(error=str(e)), 404
    except ValueError as e:
        return jsonify(error=str(e)), 400
    updated_sop["my_access"] = access
    return jsonify(sop=updated_sop, published_revision=pub_rev)


@bp.get("/api/sops/<int:sop_id>/revisions")
@login_required
def list_revisions(sop_id):
    """列出已發佈修訂歷史（revision 降序）。"""
    _access, err = _require_sop_edit(sop_id, check_quota=False)
    if err:
        return err
    revs = sop_model.list_revisions(_db(), sop_id)
    if revs is None:
        return jsonify(error="SOP 不存在"), 404
    return jsonify(revs)


@bp.get("/api/sops/<int:sop_id>/revisions/<int:rev>")
@login_required
def get_revision(sop_id, rev):
    """取得指定已發佈修訂的唯讀內容。"""
    _access, err = _require_sop_edit(sop_id, check_quota=False)
    if err:
        return err
    detail = sop_model.get_revision_detail(_db(), sop_id, rev)
    if detail is None:
        return jsonify(error="修訂版本不存在"), 404
    return jsonify(detail)


def _parse_rev_ref(raw):
    if raw is None or str(raw).strip() == "":
        return None
    s = str(raw).strip()
    if s == "draft":
        return "draft"
    val = int(s)
    if val < 0:
        raise ValueError("版本號不可為負數")
    return val


@bp.get("/api/sops/<int:sop_id>/diff")
@login_required
def diff_sop(sop_id):
    """Git 風格結構化差異比對（預設 current_revision vs draft，亦支援任意兩版號比對）。"""
    _access, err = _require_sop_edit(sop_id, check_quota=False)
    if err:
        return err
    try:
        base_ref = _parse_rev_ref(request.args.get("base"))
        target_ref = _parse_rev_ref(request.args.get("target"))
        diff = sop_model.compute_sop_diff(_db(), sop_id, base=base_ref, target=target_ref)
    except LookupError as e:
        return jsonify(error=str(e)), 404
    except ValueError as e:
        return jsonify(error=str(e)), 400
    return jsonify(diff)


@bp.post("/api/sops/<int:sop_id>/draft/restore")
@login_required
def restore_draft(sop_id):
    """以指定歷史發佈版本（預設目前正式版 current_revision）覆蓋重置目前草稿（Git reset/checkout）。"""
    access, err = _require_sop_edit(sop_id, check_quota=True)
    if err:
        return err
    data = request.get_json(silent=True) or {}
    rev_raw = data.get("revision")
    if rev_raw is None or rev_raw == "":
        sop_hdr = sop_model.get_sop(_db(), sop_id)
        if not sop_hdr:
            return jsonify(error="SOP 不存在"), 404
        rev = int(sop_hdr.get("current_revision") or 0)
        if rev <= 0:
            return jsonify(error="此 SOP 尚未發佈過正式版，無可還原的基準版本"), 400
    else:
        if isinstance(rev_raw, bool):
            return jsonify(error="無效的版本號"), 400
        try:
            rev = int(rev_raw)
        except (TypeError, ValueError):
            return jsonify(error="無效的版本號"), 400
        if rev <= 0:
            return jsonify(error="請指定大於 0 的已發佈版本號"), 400

    try:
        detail, removable = sop_model.restore_draft_from_revision(
            _db(), sop_id, rev, user_id=g.user["id"]
        )
    except LookupError as e:
        return jsonify(error=str(e)), 404
    except ValueError as e:
        return jsonify(error=str(e)), 400

    cleanup_step_photo_files(removable)
    detail["sop"]["my_access"] = access
    return jsonify(detail)
