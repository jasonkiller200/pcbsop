"""SOP 主檔、修訂、步驟與自檢項目 Model（M1 現場捕捉 + M2 編輯與發佈）。"""
import json
from datetime import datetime, timezone

from .database import get_db

SOP_UPDATE_FIELDS = ("title_zh", "title_en", "machine_model")
STEP_UPDATE_FIELDS = (
    "title_zh",
    "title_en",
    "content_zh",
    "content_en",
    "warnings_zh",
    "warnings_en",
    "tool",
    "spec",
    "duration_min",
)
VALID_CHECK_ITEM_TYPES = ("bool", "number", "text", "photo")


def now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def _step_dict(row) -> dict:
    d = dict(row)
    try:
        d["photo_names"] = json.loads(d.get("photo_names") or "[]")
    except (TypeError, ValueError):
        d["photo_names"] = []
    d.setdefault("check_items", [])
    return d


def _attach_check_items(conn, steps: list) -> list:
    """批次查詢並附加各步驟的自檢項目清單（依 seq 排序）。"""
    if not steps:
        return steps
    step_ids = [s["id"] for s in steps]
    placeholders = ",".join("?" for _ in step_ids)
    rows = conn.execute(
        f"SELECT * FROM sop_check_items WHERE step_id IN ({placeholders}) ORDER BY step_id, seq",
        step_ids,
    ).fetchall()
    by_step = {sid: [] for sid in step_ids}
    for r in rows:
        by_step[r["step_id"]].append(dict(r))
    for s in steps:
        s["check_items"] = by_step.get(s["id"], [])
    return steps


def create_sop(db_path: str, title_zh: str, machine_model, created_by) -> int:
    """建立 SOP + 初始草稿修訂（revision=0 表示未編號草稿）。"""
    with get_db(db_path) as conn:
        now = now_iso()
        cur = conn.execute(
            "INSERT INTO sops (title_zh, machine_model, current_revision, status, created_at, updated_at) "
            "VALUES (?, ?, 0, 'draft', ?, ?)",
            (title_zh, machine_model, now, now),
        )
        sop_id = cur.lastrowid
        cur = conn.execute(
            "INSERT INTO sop_revisions (sop_id, revision, note, created_by, created_at) "
            "VALUES (?, 0, '初始草稿', ?, ?)",
            (sop_id, created_by, now),
        )
        rev_id = cur.lastrowid
        conn.execute("UPDATE sops SET draft_revision_id = ? WHERE id = ?", (rev_id, sop_id))
        return sop_id


def list_sops(db_path: str, published_only: bool = False):
    with get_db(db_path) as conn:
        if published_only:
            rows = conn.execute(
                "SELECT s.*, "
                "(SELECT COUNT(*) FROM sop_steps st "
                " JOIN sop_revisions r ON r.id = st.revision_id "
                " WHERE r.sop_id = s.id AND r.revision = s.current_revision) AS step_count "
                "FROM sops s WHERE s.current_revision > 0 ORDER BY s.updated_at DESC"
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT s.*, (SELECT COUNT(*) FROM sop_steps st WHERE st.revision_id = s.draft_revision_id) AS step_count "
                "FROM sops s ORDER BY s.updated_at DESC"
            ).fetchall()
        return [dict(r) for r in rows]


def get_sop(db_path: str, sop_id: int):
    with get_db(db_path) as conn:
        row = conn.execute("SELECT * FROM sops WHERE id = ?", (sop_id,)).fetchone()
        return dict(row) if row else None


def update_sop(db_path: str, sop_id: int, fields: dict) -> bool:
    """更新 SOP 主檔（title_zh / title_en / machine_model）。"""
    sets, args = [], []
    for k in SOP_UPDATE_FIELDS:
        if k in fields:
            sets.append(f"{k} = ?")
            args.append(fields[k])
    if not sets:
        return False
    with get_db(db_path) as conn:
        cur = conn.execute(
            f"UPDATE sops SET {', '.join(sets)}, updated_at = ? WHERE id = ?",
            args + [now_iso(), sop_id],
        )
        return cur.rowcount > 0


def get_sop_detail(db_path: str, sop_id: int):
    """回 {sop, steps}：steps 為目前草稿修訂的步驟（依 seq，含 check_items）。"""
    with get_db(db_path) as conn:
        sop_row = conn.execute("SELECT * FROM sops WHERE id = ?", (sop_id,)).fetchone()
        if not sop_row:
            return None
        sop = dict(sop_row)
        steps = []
        rev_id = sop.get("draft_revision_id")
        if rev_id:
            rows = conn.execute(
                "SELECT * FROM sop_steps WHERE revision_id = ? ORDER BY seq", (rev_id,)
            ).fetchall()
            steps = _attach_check_items(conn, [_step_dict(r) for r in rows])
        return {"sop": sop, "steps": steps}


def get_step(db_path: str, step_id: int):
    with get_db(db_path) as conn:
        row = conn.execute("SELECT * FROM sop_steps WHERE id = ?", (step_id,)).fetchone()
        if not row:
            return None
        step = _step_dict(row)
        _attach_check_items(conn, [step])
        return step


def add_step_to_draft(db_path: str, sop_id: int, title_zh: str, content_zh: str,
                      photo_names, client_uuid):
    """加步驟到草稿修訂。

    回 (step_id, existed)：client_uuid 已存在時回 (既有 id, True)（離線重傳冪等）。
    """
    with get_db(db_path) as conn:
        if client_uuid:
            existing = conn.execute(
                "SELECT id FROM sop_steps WHERE client_uuid = ?", (client_uuid,)
            ).fetchone()
            if existing:
                return existing["id"], True
        sop = conn.execute("SELECT * FROM sops WHERE id = ?", (sop_id,)).fetchone()
        if not sop:
            raise ValueError("SOP 不存在")
        rev_id = sop["draft_revision_id"]
        if not rev_id:
            raise ValueError("SOP 沒有草稿修訂")
        now = now_iso()
        seq = conn.execute(
            "SELECT COALESCE(MAX(seq), 0) + 1 FROM sop_steps WHERE revision_id = ?", (rev_id,)
        ).fetchone()[0]
        cur = conn.execute(
            "INSERT INTO sop_steps (sop_id, revision_id, seq, title_zh, content_zh, photo_names, "
            "client_uuid, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (sop_id, rev_id, seq, title_zh, content_zh,
             json.dumps(photo_names, ensure_ascii=False) if photo_names else None,
             client_uuid, now, now),
        )
        conn.execute("UPDATE sops SET updated_at = ? WHERE id = ?", (now, sop_id))
        return cur.lastrowid, False


def update_step(db_path: str, step_id: int, title_zh=None, content_zh=None,
                fields: dict = None) -> bool:
    """更新步驟欄位（相容 M1 參數與 M2 全欄位字典）。"""
    merged = {}
    if title_zh is not None:
        merged["title_zh"] = title_zh
    if content_zh is not None:
        merged["content_zh"] = content_zh
    if fields:
        for k in STEP_UPDATE_FIELDS:
            if k in fields:
                merged[k] = fields[k]
    if not merged:
        return False
    sets = [f"{k} = ?" for k in merged]
    args = list(merged.values())
    with get_db(db_path) as conn:
        row = conn.execute("SELECT sop_id FROM sop_steps WHERE id = ?", (step_id,)).fetchone()
        if not row:
            return False
        now = now_iso()
        cur = conn.execute(
            f"UPDATE sop_steps SET {', '.join(sets)}, updated_at = ? WHERE id = ?",
            args + [now, step_id],
        )
        conn.execute("UPDATE sops SET updated_at = ? WHERE id = ?", (now, row["sop_id"]))
        return cur.rowcount > 0


def get_all_referenced_step_photos(db_path: str) -> set:
    """回傳目前資料庫所有 sop_steps（含草稿與歷史修訂）引用的照片檔名集合。"""
    with get_db(db_path) as conn:
        rows = conn.execute(
            "SELECT photo_names FROM sop_steps WHERE photo_names IS NOT NULL"
        ).fetchall()
        referenced = set()
        for r in rows:
            try:
                for p in json.loads(r["photo_names"] or "[]"):
                    if p:
                        referenced.add(p)
            except (TypeError, ValueError):
                pass
        return referenced


def _collect_unreferenced_photos(conn, candidates: list) -> list:
    """回傳 candidates 中已不再被任何 sop_steps 列引用的照片檔名。"""
    if not candidates:
        return []
    other_rows = conn.execute(
        "SELECT photo_names FROM sop_steps WHERE photo_names IS NOT NULL"
    ).fetchall()
    referenced = set()
    for r in other_rows:
        try:
            for p in json.loads(r["photo_names"] or "[]"):
                referenced.add(p)
        except (TypeError, ValueError):
            pass
    return [n for n in candidates if n not in referenced]


def _get_editable_draft_step(conn, step_id: int):
    """取得可編輯的草稿步驟列；不存在拋 LookupError，非草稿修訂拋 ValueError。"""
    row = conn.execute("SELECT * FROM sop_steps WHERE id = ?", (step_id,)).fetchone()
    if not row:
        raise LookupError("步驟不存在")
    sop = conn.execute(
        "SELECT draft_revision_id FROM sops WHERE id = ?", (row["sop_id"],)
    ).fetchone()
    if not sop or sop["draft_revision_id"] != row["revision_id"]:
        raise ValueError("僅可編輯草稿修訂的步驟照片")
    return row


def delete_step(db_path: str, step_id: int):
    """回 (deleted, photo_names)：僅回傳不再被其他修訂步驟引用的照片檔名。"""
    with get_db(db_path) as conn:
        row = conn.execute("SELECT * FROM sop_steps WHERE id = ?", (step_id,)).fetchone()
        if not row:
            return False, []
        sop_id = row["sop_id"]
        try:
            names = json.loads(row["photo_names"] or "[]")
        except (TypeError, ValueError):
            names = []
        conn.execute("DELETE FROM sop_steps WHERE id = ?", (step_id,))
        conn.execute("UPDATE sops SET updated_at = ? WHERE id = ?", (now_iso(), sop_id))
        # 若有其他修訂快照仍引用同一張照片，保留磁碟檔避免破壞已發佈修訂
        removable = _collect_unreferenced_photos(conn, names)
        return True, removable


def append_step_photos(db_path: str, step_id: int, new_names: list) -> dict:
    """於草稿步驟附加一張或多張照片，回更新後的 step dict。"""
    with get_db(db_path) as conn:
        row = _get_editable_draft_step(conn, step_id)
        try:
            names = json.loads(row["photo_names"] or "[]")
        except (TypeError, ValueError):
            names = []
        for n in new_names or []:
            if n and n not in names:
                names.append(n)
        now = now_iso()
        conn.execute(
            "UPDATE sop_steps SET photo_names = ?, updated_at = ? WHERE id = ?",
            (json.dumps(names, ensure_ascii=False) if names else None, now, step_id),
        )
        conn.execute("UPDATE sops SET updated_at = ? WHERE id = ?", (now, row["sop_id"]))
    return get_step(db_path, step_id)


def replace_or_copy_step_photo(
    db_path: str, step_id: int, target_name: str, new_name: str, copy_mode: bool = False
):
    """替換（或另存緊鄰副本）草稿步驟中的指定照片。

    回 (updated_step_dict, removable_old_files)。
    """
    with get_db(db_path) as conn:
        row = _get_editable_draft_step(conn, step_id)
        try:
            names = json.loads(row["photo_names"] or "[]")
        except (TypeError, ValueError):
            names = []
        if target_name not in names:
            raise KeyError("找不到指定的步驟照片")
        idx = names.index(target_name)
        if copy_mode:
            names.insert(idx + 1, new_name)
            candidates = []
        else:
            names[idx] = new_name
            candidates = [target_name] if target_name != new_name else []
        now = now_iso()
        conn.execute(
            "UPDATE sop_steps SET photo_names = ?, updated_at = ? WHERE id = ?",
            (json.dumps(names, ensure_ascii=False) if names else None, now, step_id),
        )
        conn.execute("UPDATE sops SET updated_at = ? WHERE id = ?", (now, row["sop_id"]))
        removable = _collect_unreferenced_photos(conn, candidates)
    return get_step(db_path, step_id), removable


def remove_step_photo(db_path: str, step_id: int, target_name: str):
    """從草稿步驟移除單張照片，回 (updated_step_dict, removable_files)。"""
    with get_db(db_path) as conn:
        row = _get_editable_draft_step(conn, step_id)
        try:
            names = json.loads(row["photo_names"] or "[]")
        except (TypeError, ValueError):
            names = []
        if target_name not in names:
            raise KeyError("找不到指定的步驟照片")
        names = [n for n in names if n != target_name]
        now = now_iso()
        conn.execute(
            "UPDATE sop_steps SET photo_names = ?, updated_at = ? WHERE id = ?",
            (json.dumps(names, ensure_ascii=False) if names else None, now, step_id),
        )
        conn.execute("UPDATE sops SET updated_at = ? WHERE id = ?", (now, row["sop_id"]))
        removable = _collect_unreferenced_photos(conn, [target_name])
    return get_step(db_path, step_id), removable


def reorder_step_photos(db_path: str, step_id: int, ordered_names: list) -> dict:
    """重排草稿步驟的照片順序（例如將某張設為首張主圖）。"""
    with get_db(db_path) as conn:
        row = _get_editable_draft_step(conn, step_id)
        try:
            current = json.loads(row["photo_names"] or "[]")
        except (TypeError, ValueError):
            current = []
        if (
            len(ordered_names) != len(current)
            or len(set(ordered_names)) != len(ordered_names)
            or set(ordered_names) != set(current)
        ):
            raise ValueError("照片排序清單必須與步驟現有照片一致")
        now = now_iso()
        conn.execute(
            "UPDATE sop_steps SET photo_names = ?, updated_at = ? WHERE id = ?",
            (json.dumps(ordered_names, ensure_ascii=False) if ordered_names else None, now, step_id),
        )
        conn.execute("UPDATE sops SET updated_at = ? WHERE id = ?", (now, row["sop_id"]))
    return get_step(db_path, step_id)


def reorder_draft_steps(db_path: str, sop_id: int, order: list) -> None:
    """依序重排目前草稿修訂全部步驟的 seq（1..n）。

    清單必須與草稿步驟 id 集合完全一致，否則拋 ValueError。
    """
    with get_db(db_path) as conn:
        sop = conn.execute("SELECT * FROM sops WHERE id = ?", (sop_id,)).fetchone()
        if not sop:
            raise LookupError("SOP 不存在")
        rev_id = sop["draft_revision_id"]
        rows = conn.execute(
            "SELECT id FROM sop_steps WHERE revision_id = ?", (rev_id,)
        ).fetchall()
        draft_ids = [r["id"] for r in rows]
        if len(order) != len(draft_ids) or len(set(order)) != len(order) or set(order) != set(draft_ids):
            raise ValueError("步驟排序清單必須與草稿現有步驟完全一致")
        now = now_iso()
        for seq, sid in enumerate(order, 1):
            conn.execute(
                "UPDATE sop_steps SET seq = ?, updated_at = ? WHERE id = ? AND revision_id = ?",
                (seq, now, sid, rev_id),
            )
        conn.execute("UPDATE sops SET updated_at = ? WHERE id = ?", (now, sop_id))


def replace_check_items(db_path: str, step_id: int, items: list) -> list:
    """整批取代步驟的自檢項目（刪舊建新，seq 重排 1..n）。"""
    with get_db(db_path) as conn:
        step = conn.execute("SELECT id, sop_id FROM sop_steps WHERE id = ?", (step_id,)).fetchone()
        if not step:
            raise LookupError("步驟不存在")
        conn.execute("DELETE FROM sop_check_items WHERE step_id = ?", (step_id,))
        for seq, item in enumerate(items, 1):
            conn.execute(
                "INSERT INTO sop_check_items "
                "(step_id, seq, label_zh, label_en, type, unit, min_value, max_value, required) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    step_id,
                    seq,
                    item["label_zh"],
                    item.get("label_en"),
                    item["type"],
                    item.get("unit"),
                    item.get("min_value"),
                    item.get("max_value"),
                    item.get("required", 1),
                ),
            )
        now = now_iso()
        conn.execute("UPDATE sop_steps SET updated_at = ? WHERE id = ?", (now, step_id))
        conn.execute("UPDATE sops SET updated_at = ? WHERE id = ?", (now, step["sop_id"]))
        rows = conn.execute(
            "SELECT * FROM sop_check_items WHERE step_id = ? ORDER BY seq", (step_id,)
        ).fetchall()
        return [dict(r) for r in rows]


def apply_step_translation(db_path: str, step_id: int, title_en, content_en,
                           warnings_en, check_item_updates: list) -> bool:
    """同一個交易內寫回步驟英文翻譯與各自檢項目的 label_en。"""
    with get_db(db_path) as conn:
        step = conn.execute("SELECT id, sop_id FROM sop_steps WHERE id = ?", (step_id,)).fetchone()
        if not step:
            return False
        sets, args = [], []
        if title_en is not None:
            sets.append("title_en = ?")
            args.append(title_en)
        if content_en is not None:
            sets.append("content_en = ?")
            args.append(content_en)
        if warnings_en is not None:
            sets.append("warnings_en = ?")
            args.append(warnings_en)
        now = now_iso()
        if sets:
            conn.execute(
                f"UPDATE sop_steps SET {', '.join(sets)}, updated_at = ? WHERE id = ?",
                args + [now, step_id],
            )
        for item_id, label_en in check_item_updates or []:
            conn.execute(
                "UPDATE sop_check_items SET label_en = ? WHERE id = ? AND step_id = ?",
                (label_en, item_id, step_id),
            )
        conn.execute("UPDATE sops SET updated_at = ? WHERE id = ?", (now, step["sop_id"]))
        return True


def publish_sop(db_path: str, sop_id: int, note, user_id: int):
    """發佈目前草稿修訂為下一版號，並建立複製的新草稿修訂（單一交易）。

    回 (updated_sop_dict, published_revision_number)。
    """
    with get_db(db_path) as conn:
        sop = conn.execute("SELECT * FROM sops WHERE id = ?", (sop_id,)).fetchone()
        if not sop:
            raise LookupError("SOP 不存在")
        draft_rev_id = sop["draft_revision_id"]
        if not draft_rev_id:
            raise ValueError("SOP 沒有草稿修訂")
        draft_steps = conn.execute(
            "SELECT * FROM sop_steps WHERE revision_id = ? ORDER BY seq", (draft_rev_id,)
        ).fetchall()
        if not draft_steps:
            raise ValueError("不能發佈空草稿")

        n = int(sop["current_revision"]) + 1
        now = now_iso()

        # 1-2. 草稿修訂列轉正式發佈版號（保留原 created_at）
        conn.execute(
            "UPDATE sop_revisions SET revision = ?, note = ?, created_by = ? WHERE id = ?",
            (n, note, user_id, draft_rev_id),
        )
        # 3. 更新主檔版號與狀態
        conn.execute(
            "UPDATE sops SET current_revision = ?, status = 'published', updated_at = ? WHERE id = ?",
            (n, now, sop_id),
        )
        # 4. 建立新的草稿修訂（revision=0）並複製全部步驟與自檢項目
        cur = conn.execute(
            "INSERT INTO sop_revisions (sop_id, revision, note, created_by, created_at) "
            "VALUES (?, 0, '初始草稿', ?, ?)",
            (sop_id, user_id, now),
        )
        new_draft_id = cur.lastrowid

        for st in draft_steps:
            step_cur = conn.execute(
                "INSERT INTO sop_steps "
                "(sop_id, revision_id, seq, title_zh, title_en, content_zh, content_en, "
                "warnings_zh, warnings_en, tool, spec, photo_names, duration_min, "
                "client_uuid, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)",
                (
                    sop_id,
                    new_draft_id,
                    st["seq"],
                    st["title_zh"],
                    st["title_en"],
                    st["content_zh"],
                    st["content_en"],
                    st["warnings_zh"],
                    st["warnings_en"],
                    st["tool"],
                    st["spec"],
                    st["photo_names"],
                    st["duration_min"],
                    now,
                    now,
                ),
            )
            new_step_id = step_cur.lastrowid
            check_rows = conn.execute(
                "SELECT * FROM sop_check_items WHERE step_id = ? ORDER BY seq", (st["id"],)
            ).fetchall()
            for ci in check_rows:
                conn.execute(
                    "INSERT INTO sop_check_items "
                    "(step_id, seq, label_zh, label_en, type, unit, min_value, max_value, required) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        new_step_id,
                        ci["seq"],
                        ci["label_zh"],
                        ci["label_en"],
                        ci["type"],
                        ci["unit"],
                        ci["min_value"],
                        ci["max_value"],
                        ci["required"],
                    ),
                )

        # 5. 指向新草稿修訂
        conn.execute(
            "UPDATE sops SET draft_revision_id = ? WHERE id = ?", (new_draft_id, sop_id)
        )
        updated_sop = dict(conn.execute("SELECT * FROM sops WHERE id = ?", (sop_id,)).fetchone())
        return updated_sop, n


def list_revisions(db_path: str, sop_id: int):
    """列出已發佈的修訂歷史（revision 降序），含建立者顯示名稱。"""
    with get_db(db_path) as conn:
        if not conn.execute("SELECT 1 FROM sops WHERE id = ?", (sop_id,)).fetchone():
            return None
        rows = conn.execute(
            "SELECT r.revision, r.note, r.created_at, "
            "COALESCE(u.display_name, u.username, '') AS created_by_name "
            "FROM sop_revisions r "
            "LEFT JOIN users u ON u.id = r.created_by "
            "WHERE r.sop_id = ? AND r.revision > 0 "
            "ORDER BY r.revision DESC",
            (sop_id,),
        ).fetchall()
        return [dict(r) for r in rows]


def get_revision_detail(db_path: str, sop_id: int, revision: int):
    """取得指定已發佈修訂的唯讀快照（{sop, revision, note, created_at, steps}）。"""
    if revision <= 0:
        return None
    with get_db(db_path) as conn:
        sop_row = conn.execute("SELECT * FROM sops WHERE id = ?", (sop_id,)).fetchone()
        if not sop_row:
            return None
        rev_row = conn.execute(
            "SELECT * FROM sop_revisions WHERE sop_id = ? AND revision = ?",
            (sop_id, revision),
        ).fetchone()
        if not rev_row:
            return None
        rows = conn.execute(
            "SELECT * FROM sop_steps WHERE revision_id = ? ORDER BY seq",
            (rev_row["id"],),
        ).fetchall()
        steps = _attach_check_items(conn, [_step_dict(r) for r in rows])
        return {
            "sop": dict(sop_row),
            "revision": revision,
            "note": rev_row["note"],
            "created_at": rev_row["created_at"],
            "steps": steps,
        }


def get_published_sop(db_path: str, sop_id: int):
    """取得已發佈的最新修訂快照（未發佈回 None）。"""
    with get_db(db_path) as conn:
        sop_row = conn.execute("SELECT * FROM sops WHERE id = ?", (sop_id,)).fetchone()
        if not sop_row or int(sop_row["current_revision"] or 0) <= 0:
            return None
        rev_num = int(sop_row["current_revision"])
        rev_row = conn.execute(
            "SELECT * FROM sop_revisions WHERE sop_id = ? AND revision = ?",
            (sop_id, rev_num),
        ).fetchone()
        if not rev_row:
            return None
        rows = conn.execute(
            "SELECT * FROM sop_steps WHERE revision_id = ? ORDER BY seq",
            (rev_row["id"],),
        ).fetchall()
        steps = _attach_check_items(conn, [_step_dict(r) for r in rows])
        return {
            "sop": dict(sop_row),
            "revision_id": rev_row["id"],
            "revision": rev_num,
            "note": rev_row["note"],
            "created_at": rev_row["created_at"],
            "steps": steps,
        }
