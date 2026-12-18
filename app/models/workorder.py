"""裝配工單 Model（M3：開工單鎖版、步驟門控、自檢容差判定、冪等、結案與 CSV 資料）。"""
import base64
import binascii
import csv
import io
import json
import os
import re
import uuid
from datetime import datetime, timezone

from .database import get_db

ALLOWED_IMG_EXTS = (".jpg", ".jpeg", ".png", ".webp", ".gif")
VALID_WO_STATUSES = ("in_progress", "passed", "failed")


def now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def sanitize_photo_name(raw_name: str) -> str:
    """消毒照片檔名並加上時間戳與 UUID，避免路徑穿越與撞名。"""
    normalized = str(raw_name or "").replace("\\", "/")
    base_name = os.path.basename(normalized)
    stem, ext = os.path.splitext(base_name)
    ext = (ext or "").lower()
    if ext not in ALLOWED_IMG_EXTS:
        ext = ".jpg"
    safe_stem = re.sub(r"[^A-Za-z0-9_-]", "_", stem).strip("._")[:40]
    stamp = datetime.now().strftime("%Y%m%d%H%M%S")
    token = uuid.uuid4().hex[:8]
    if safe_stem:
        return f"wo_{stamp}_{token}_{safe_stem}{ext}"
    return f"wo_{stamp}_{token}{ext}"


def _decode_and_save_photo(photo_obj: dict, media_dir: str) -> str:
    """將 {name, data_base64} 解碼並寫入 sop_media/，回傳磁碟檔名。"""
    if not isinstance(photo_obj, dict):
        raise ValueError("照片項目格式錯誤")
    b64 = photo_obj.get("data_base64")
    if not isinstance(b64, str) or not b64.strip():
        raise ValueError("照片缺少 data_base64 內容")
    raw = b64.strip()
    if raw.startswith("data:") and "," in raw:
        raw = raw.split(",", 1)[1]
    raw = re.sub(r"\s+", "", raw)
    try:
        content = base64.b64decode(raw, validate=True)
    except (binascii.Error, ValueError) as e:
        raise ValueError("照片 base64 格式錯誤") from e

    os.makedirs(media_dir, exist_ok=True)
    saved_name = sanitize_photo_name(photo_obj.get("name") or "photo.jpg")
    dest = os.path.join(media_dir, saved_name)
    with open(dest, "wb") as f:
        f.write(content)
    return saved_name


def _remove_files(media_dir: str, names: list) -> None:
    for n in names or []:
        try:
            os.remove(os.path.join(media_dir, os.path.basename(str(n))))
        except OSError:
            pass


def _parse_json_list(text) -> list:
    try:
        val = json.loads(text or "[]")
        return val if isinstance(val, list) else []
    except (TypeError, ValueError):
        return []


def _format_step_result(conn, wos_row) -> dict:
    """整理單一工單步驟核對結果（供 check_step 回傳）。"""
    st_row = conn.execute("SELECT seq FROM sop_steps WHERE id = ?", (wos_row["step_id"],)).fetchone()
    cv_rows = conn.execute(
        "SELECT * FROM work_order_check_values WHERE work_order_step_id = ? ORDER BY id",
        (wos_row["id"],),
    ).fetchall()
    return {
        "id": wos_row["id"],
        "work_order_id": wos_row["work_order_id"],
        "step_id": wos_row["step_id"],
        "seq": st_row["seq"] if st_row else None,
        "status": wos_row["status"],
        "checked_at": wos_row["checked_at"],
        "photo_names": _parse_json_list(wos_row["photo_names"]),
        "client_uuid": wos_row["client_uuid"],
        "check_values": [dict(r) for r in cv_rows],
    }


def _get_detail_in_conn(conn, work_order_id: int):
    wo_row = conn.execute(
        "SELECT wo.*, s.title_zh AS sop_title_zh, s.title_en AS sop_title_en, "
        "s.machine_model, r.revision, "
        "COALESCE(u.display_name, u.username, '') AS operator_name, "
        "u.username AS operator_username "
        "FROM work_orders wo "
        "JOIN sops s ON s.id = wo.sop_id "
        "JOIN sop_revisions r ON r.id = wo.revision_id "
        "JOIN users u ON u.id = wo.operator_id "
        "WHERE wo.id = ?",
        (work_order_id,),
    ).fetchone()
    if not wo_row:
        return None

    step_rows = conn.execute(
        "SELECT wos.id AS wos_id, wos.status AS wos_status, wos.checked_at, "
        "wos.photo_names AS wos_photo_names, wos.client_uuid AS wos_client_uuid, "
        "st.id AS step_id, st.seq, st.title_zh, st.title_en, st.content_zh, st.content_en, "
        "st.warnings_zh, st.warnings_en, st.tool, st.spec, st.duration_min, "
        "st.photo_names AS sop_photo_names "
        "FROM work_order_steps wos "
        "JOIN sop_steps st ON st.id = wos.step_id "
        "WHERE wos.work_order_id = ? "
        "ORDER BY st.seq ASC",
        (work_order_id,),
    ).fetchall()

    step_ids = [r["step_id"] for r in step_rows]
    wos_ids = [r["wos_id"] for r in step_rows]

    ci_by_step = {sid: [] for sid in step_ids}
    if step_ids:
        ph = ",".join("?" for _ in step_ids)
        for r in conn.execute(
            f"SELECT * FROM sop_check_items WHERE step_id IN ({ph}) ORDER BY step_id, seq",
            step_ids,
        ).fetchall():
            ci_by_step[r["step_id"]].append(dict(r))

    cv_by_wos = {wid: [] for wid in wos_ids}
    if wos_ids:
        ph = ",".join("?" for _ in wos_ids)
        for r in conn.execute(
            f"SELECT * FROM work_order_check_values WHERE work_order_step_id IN ({ph}) ORDER BY id",
            wos_ids,
        ).fetchall():
            cv_by_wos[r["work_order_step_id"]].append(dict(r))

    steps = []
    for r in step_rows:
        steps.append({
            "work_order_step_id": r["wos_id"],
            "step_id": r["step_id"],
            "seq": r["seq"],
            "title_zh": r["title_zh"],
            "title_en": r["title_en"],
            "content_zh": r["content_zh"],
            "content_en": r["content_en"],
            "warnings_zh": r["warnings_zh"],
            "warnings_en": r["warnings_en"],
            "tool": r["tool"],
            "spec": r["spec"],
            "duration_min": r["duration_min"],
            "sop_photo_names": _parse_json_list(r["sop_photo_names"]),
            "status": r["wos_status"],
            "checked_at": r["checked_at"],
            "photo_names": _parse_json_list(r["wos_photo_names"]),
            "client_uuid": r["wos_client_uuid"],
            "check_items": ci_by_step.get(r["step_id"], []),
            "check_values": cv_by_wos.get(r["wos_id"], []),
        })

    wo = dict(wo_row)
    wo["steps"] = steps
    return wo


def create_work_order(db_path: str, sop_id: int, operator_id: int, unit_serial: str = None):
    """開立工單並鎖定 SOP 目前發佈修訂版。回 (work_order_detail, status_code, error_msg)。"""
    with get_db(db_path) as conn:
        sop = conn.execute("SELECT * FROM sops WHERE id = ?", (sop_id,)).fetchone()
        if not sop:
            return None, 404, "SOP 不存在"
        current_rev = int(sop["current_revision"] or 0)
        if current_rev <= 0:
            return None, 400, "SOP 尚未發佈，無法開立工單"
        rev = conn.execute(
            "SELECT * FROM sop_revisions WHERE sop_id = ? AND revision = ?",
            (sop_id, current_rev),
        ).fetchone()
        if not rev:
            return None, 400, "找不到已發佈修訂版本"
        step_rows = conn.execute(
            "SELECT id FROM sop_steps WHERE revision_id = ? ORDER BY seq ASC",
            (rev["id"],),
        ).fetchall()

        now = now_iso()
        serial = str(unit_serial).strip() if unit_serial is not None else None
        if serial == "":
            serial = None

        cur = conn.execute(
            "INSERT INTO work_orders (sop_id, revision_id, unit_serial, operator_id, status, started_at) "
            "VALUES (?, ?, ?, ?, 'in_progress', ?)",
            (sop_id, rev["id"], serial, operator_id, now),
        )
        wo_id = cur.lastrowid

        for st in step_rows:
            conn.execute(
                "INSERT INTO work_order_steps (work_order_id, step_id, status) VALUES (?, ?, 'pending')",
                (wo_id, st["id"]),
            )
        detail = _get_detail_in_conn(conn, wo_id)
        return detail, 201, None


def get_work_order_owner(db_path: str, work_order_id: int):
    """取得工單簡要資訊（id, operator_id, status），不存在回 None。"""
    with get_db(db_path) as conn:
        row = conn.execute(
            "SELECT id, operator_id, status FROM work_orders WHERE id = ?",
            (work_order_id,),
        ).fetchone()
        return dict(row) if row else None


def get_work_order_detail(db_path: str, work_order_id: int):
    """取得工單完整資訊（含逐步狀態、SOP 內容、自檢項目與自檢值）。"""
    with get_db(db_path) as conn:
        return _get_detail_in_conn(conn, work_order_id)


def list_work_orders(db_path: str, operator_id: int = None, status: str = None) -> list:
    """列出工單（可依 operator_id 與 status 篩選）。"""
    where = []
    args = []
    if operator_id is not None:
        where.append("wo.operator_id = ?")
        args.append(operator_id)
    if status:
        where.append("wo.status = ?")
        args.append(status)
    where_sql = ("WHERE " + " AND ".join(where)) if where else ""
    with get_db(db_path) as conn:
        rows = conn.execute(
            "SELECT wo.*, s.title_zh AS sop_title_zh, s.title_en AS sop_title_en, "
            "s.machine_model, r.revision, "
            "COALESCE(u.display_name, u.username, '') AS operator_name, "
            "u.username AS operator_username, "
            "(SELECT COUNT(*) FROM work_order_steps wos WHERE wos.work_order_id = wo.id) AS total_steps, "
            "(SELECT COUNT(*) FROM work_order_steps wos WHERE wos.work_order_id = wo.id AND wos.status = 'checked') AS checked_steps "
            "FROM work_orders wo "
            "JOIN sops s ON s.id = wo.sop_id "
            "JOIN sop_revisions r ON r.id = wo.revision_id "
            "JOIN users u ON u.id = wo.operator_id "
            f"{where_sql} "
            "ORDER BY wo.started_at DESC, wo.id DESC",
            args,
        ).fetchall()
        return [dict(r) for r in rows]


def _normalize_bool(raw) -> str:
    if isinstance(raw, bool):
        return "1" if raw else "0"
    s = str(raw).strip().lower()
    if s in ("1", "true"):
        return "1"
    if s in ("0", "false"):
        return "0"
    raise ValueError("布林自檢值須為 0 或 1")


def check_step(db_path: str, work_order_id: int, step_id: int, values: list,
               photos: list, client_uuid: str, media_dir: str):
    """核對工單步驟（門控、冪等、自檢值容差判定、base64 存證照片）。

    回 (step_result_dict, status_code, error_msg)。
    """
    uuid_str = str(client_uuid).strip() if client_uuid else None
    if uuid_str == "":
        uuid_str = None

    raw_values = values if isinstance(values, list) else []
    raw_photos = photos if isinstance(photos, list) else []

    with get_db(db_path) as conn:
        # 1. 冪等：client_uuid 已存在 → 直接回既有結果，不重寫 DB 或照片
        if uuid_str:
            existing = conn.execute(
                "SELECT * FROM work_order_steps WHERE client_uuid = ?", (uuid_str,)
            ).fetchone()
            if existing:
                if existing["work_order_id"] != work_order_id or existing["step_id"] != step_id:
                    return None, 409, "client_uuid 已被其他步驟使用"
                return _format_step_result(conn, existing), 200, None

        # 2. 檢查工單與步驟是否存在
        wo = conn.execute("SELECT * FROM work_orders WHERE id = ?", (work_order_id,)).fetchone()
        if not wo:
            return None, 404, "工單不存在"
        if wo["status"] != "in_progress":
            return None, 409, "工單已結案，無法再核對步驟"

        wos = conn.execute(
            "SELECT wos.*, st.seq FROM work_order_steps wos "
            "JOIN sop_steps st ON st.id = wos.step_id "
            "WHERE wos.work_order_id = ? AND wos.step_id = ?",
            (work_order_id, step_id),
        ).fetchone()
        if not wos:
            return None, 404, "工單中找不到此步驟"

        # 3. 門控：前序步驟有任何未 checked → 409
        prev_unchecked = conn.execute(
            "SELECT wos.id FROM work_order_steps wos "
            "JOIN sop_steps st ON st.id = wos.step_id "
            "WHERE wos.work_order_id = ? AND st.seq < ? AND wos.status != 'checked' "
            "LIMIT 1",
            (work_order_id, wos["seq"]),
        ).fetchone()
        if prev_unchecked:
            return None, 409, "前一步未完成"

        # 4. 整理提交的自檢值與照片對應
        check_items = conn.execute(
            "SELECT * FROM sop_check_items WHERE step_id = ? ORDER BY seq ASC",
            (step_id,),
        ).fetchall()

        submitted_by_ci = {}
        for item in raw_values:
            if not isinstance(item, dict):
                return None, 400, "自檢值格式錯誤"
            cid = item.get("check_item_id")
            if isinstance(cid, bool) or not isinstance(cid, int):
                try:
                    cid = int(cid)
                except (TypeError, ValueError):
                    return None, 400, "check_item_id 格式錯誤"
            submitted_by_ci[cid] = item

        # 先檢查每個自檢項目的必填與型別（寫磁碟前驗證，避免殘留孤兒檔）
        photos_by_ci = {}
        for idx, p in enumerate(raw_photos):
            if not isinstance(p, dict):
                return None, 400, "照片項目格式錯誤"
            cid = p.get("check_item_id")
            if cid is not None:
                try:
                    photos_by_ci[int(cid)] = idx
                except (TypeError, ValueError):
                    pass

        evaluated = []
        for ci in check_items:
            cid = ci["id"]
            ctype = ci["type"]
            req = bool(ci["required"])
            sub = submitted_by_ci.get(cid)
            raw_val = None if sub is None else sub.get("value_text")
            val_str = "" if raw_val is None else str(raw_val).strip()

            if ctype == "photo":
                has_inline_b64 = bool(sub and isinstance(sub.get("data_base64"), str) and sub.get("data_base64").strip())
                has_tagged_photo = cid in photos_by_ci
                has_any_photo = len(raw_photos) > 0
                has_photo_ref = bool(val_str or (sub and sub.get("photo_name")))
                if req and not (has_inline_b64 or has_tagged_photo or has_any_photo or has_photo_ref):
                    return None, 400, "缺少必填自檢值"
                evaluated.append({
                    "check_item_id": cid,
                    "type": ctype,
                    "value_text": val_str or None,
                    "photo_idx": photos_by_ci.get(cid),
                    "inline_photo": sub if has_inline_b64 else None,
                    "photo_name": (sub.get("photo_name") if sub else None) or None,
                    "passed": None,
                })
            elif ctype == "bool":
                if val_str == "":
                    if req:
                        return None, 400, "缺少必填自檢值"
                    evaluated.append({
                        "check_item_id": cid,
                        "type": ctype,
                        "value_text": None,
                        "photo_name": None,
                        "passed": None,
                    })
                else:
                    try:
                        norm = _normalize_bool(raw_val)
                    except ValueError as e:
                        return None, 400, str(e)
                    evaluated.append({
                        "check_item_id": cid,
                        "type": ctype,
                        "value_text": norm,
                        "photo_name": None,
                        "passed": 1 if norm == "1" else 0,
                    })
            elif ctype == "number":
                if val_str == "":
                    if req:
                        return None, 400, "缺少必填自檢值"
                    evaluated.append({
                        "check_item_id": cid,
                        "type": ctype,
                        "value_text": None,
                        "photo_name": None,
                        "passed": None,
                    })
                else:
                    try:
                        num = float(val_str)
                    except ValueError:
                        return None, 400, f"自檢項目「{ci['label_zh']}」須為數值"
                    if not (num == num and abs(num) != float("inf")):
                        return None, 400, f"自檢項目「{ci['label_zh']}」須為有限數值"
                    min_v = ci["min_value"]
                    max_v = ci["max_value"]
                    if min_v is not None or max_v is not None:
                        ok_min = (min_v is None) or (num >= min_v)
                        ok_max = (max_v is None) or (num <= max_v)
                        passed = 1 if (ok_min and ok_max) else 0
                    else:
                        passed = None
                    evaluated.append({
                        "check_item_id": cid,
                        "type": ctype,
                        "value_text": val_str,
                        "photo_name": None,
                        "passed": passed,
                    })
            else:  # text
                if val_str == "":
                    if req:
                        return None, 400, "缺少必填自檢值"
                    evaluated.append({
                        "check_item_id": cid,
                        "type": ctype,
                        "value_text": None,
                        "photo_name": None,
                        "passed": None,
                    })
                else:
                    evaluated.append({
                        "check_item_id": cid,
                        "type": ctype,
                        "value_text": val_str,
                        "photo_name": None,
                        "passed": None,
                    })

        # 5. 儲存 base64 照片到磁碟（若途中出錯則清理已寫檔）
        saved_photos = []
        saved_by_idx = {}
        try:
            for idx, p in enumerate(raw_photos):
                fname = _decode_and_save_photo(p, media_dir)
                saved_photos.append(fname)
                saved_by_idx[idx] = fname

            for ev in evaluated:
                if ev["type"] == "photo":
                    if ev.get("inline_photo"):
                        fname = _decode_and_save_photo(ev["inline_photo"], media_dir)
                        saved_photos.append(fname)
                        ev["photo_name"] = fname
                        if not ev["value_text"]:
                            ev["value_text"] = fname
                    elif ev.get("photo_idx") is not None and ev["photo_idx"] in saved_by_idx:
                        fname = saved_by_idx[ev["photo_idx"]]
                        ev["photo_name"] = fname
                        if not ev["value_text"]:
                            ev["value_text"] = fname
                    elif not ev.get("photo_name") and saved_photos:
                        ev["photo_name"] = saved_photos[0]
                        if not ev["value_text"]:
                            ev["value_text"] = saved_photos[0]
        except ValueError as e:
            _remove_files(media_dir, saved_photos)
            return None, 400, str(e)

        # 6. 寫入 work_order_steps 與 work_order_check_values
        now = now_iso()
        existing_photos = _parse_json_list(wos["photo_names"])
        merged_photos = existing_photos + saved_photos

        conn.execute(
            "UPDATE work_order_steps "
            "SET status = 'checked', checked_at = ?, photo_names = ?, client_uuid = COALESCE(?, client_uuid) "
            "WHERE id = ?",
            (
                now,
                json.dumps(merged_photos, ensure_ascii=False) if merged_photos else None,
                uuid_str,
                wos["id"],
            ),
        )
        conn.execute(
            "DELETE FROM work_order_check_values WHERE work_order_step_id = ?",
            (wos["id"],),
        )
        for ev in evaluated:
            conn.execute(
                "INSERT INTO work_order_check_values "
                "(work_order_step_id, check_item_id, value_text, photo_name, passed) "
                "VALUES (?, ?, ?, ?, ?)",
                (
                    wos["id"],
                    ev["check_item_id"],
                    ev["value_text"],
                    ev.get("photo_name"),
                    ev["passed"],
                ),
            )

        updated_wos = conn.execute(
            "SELECT * FROM work_order_steps WHERE id = ?", (wos["id"],)
        ).fetchone()
        return _format_step_result(conn, updated_wos), 200, None


def complete_work_order(db_path: str, work_order_id: int, result: str, note: str = None):
    """工單結案。result='passed' 須所有步驟已 checked；'failed' 可提前結案；已結案再結案回 409。"""
    if result not in ("passed", "failed"):
        return None, 400, "結案結果須為 passed 或 failed"
    with get_db(db_path) as conn:
        wo = conn.execute("SELECT * FROM work_orders WHERE id = ?", (work_order_id,)).fetchone()
        if not wo:
            return None, 404, "工單不存在"
        if wo["status"] != "in_progress":
            return None, 409, "工單已結案"
        if result == "passed":
            pending = conn.execute(
                "SELECT 1 FROM work_order_steps WHERE work_order_id = ? AND status != 'checked' LIMIT 1",
                (work_order_id,),
            ).fetchone()
            if pending:
                return None, 409, "尚有未完成核對的步驟，無法標記通過"

        now = now_iso()
        note_clean = str(note).strip() if note is not None else None
        if note_clean == "":
            note_clean = None
        conn.execute(
            "UPDATE work_orders SET status = ?, finished_at = ?, note = ? WHERE id = ?",
            (result, now, note_clean, work_order_id),
        )
        return _get_detail_in_conn(conn, work_order_id), 200, None


def _format_check_cell(ci: dict, cv: dict) -> str:
    """格式化 CSV 單一自檢欄位：「項目名: 值」或「項目名: 值 (NG)」。"""
    ctype = ci["type"]
    val = cv.get("value_text")
    photo_name = cv.get("photo_name")
    passed = cv.get("passed")

    if ctype == "bool":
        if val == "1":
            disp = "OK"
        elif val == "0":
            disp = "不合格"
        else:
            disp = val or ""
    elif ctype == "number":
        unit = ci.get("unit") or ""
        disp = f"{val}{unit}" if val not in (None, "") else ""
    elif ctype == "photo":
        disp = photo_name or val or ""
    else:
        disp = val or ""

    if disp == "" and passed is None:
        return ""
    text = f"{ci['label_zh']}: {disp}"
    if passed == 0:
        text += " (NG)"
    return text


def _csv_safe(val) -> str:
    """防止 Excel CSV 公式注入（= / + / - / @ / Tab / CR 開頭加單引號前綴）。"""
    s = "" if val is None else str(val)
    if s and s[0] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + s
    return s


def build_work_order_csv(detail: dict) -> bytes:
    """產出 UTF-8 帶 BOM 的工單 CSV（每步一列、動態自檢欄、NG 標記）。"""
    # 收集該修訂全部自檢項目（依步驟 seq、項目 seq 順序）
    all_check_items = []
    for st in detail.get("steps") or []:
        for ci in st.get("check_items") or []:
            all_check_items.append(ci)

    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\r\n")

    header = [
        "工單號",
        "機台編號",
        "SOP標題",
        "修訂版",
        "操作者",
        "步驟序",
        "步驟標題",
        "核對時間",
        *[_csv_safe(ci["label_zh"]) for ci in all_check_items],
        "結論",
        "備註",
    ]
    writer.writerow(header)

    for st in detail.get("steps") or []:
        cv_map = {cv["check_item_id"]: cv for cv in (st.get("check_values") or [])}
        dynamic_cells = []
        for ci in all_check_items:
            cv = cv_map.get(ci["id"])
            dynamic_cells.append(_csv_safe(_format_check_cell(ci, cv)) if cv else "")

        writer.writerow([
            detail["id"],
            _csv_safe(detail.get("unit_serial") or ""),
            _csv_safe(detail.get("sop_title_zh") or ""),
            f"v{detail.get('revision', '')}",
            _csv_safe(detail.get("operator_name") or ""),
            st["seq"],
            _csv_safe(st.get("title_zh") or ""),
            st.get("checked_at") or "",
            *dynamic_cells,
            _csv_safe(detail.get("status") or ""),
            _csv_safe(detail.get("note") or ""),
        ])

    return ("\ufeff" + buf.getvalue()).encode("utf-8")
