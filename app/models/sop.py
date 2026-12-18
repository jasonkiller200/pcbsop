"""SOP 主檔、修訂、權限矩陣、共同編輯軌跡、類 Git Diff/回滾與步驟 Model。"""
import json
import os
import uuid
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
VALID_ACCESS_LEVELS = ("execute", "edit")


class ConflictError(Exception):
    """共同編輯樂觀鎖衝突（步驟已被其他協作者更新）。"""


def now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="microseconds")


def _new_step_uid() -> str:
    return uuid.uuid4().hex[:12]


def _step_dict(row) -> dict:
    d = dict(row)
    try:
        d["photo_names"] = json.loads(d.get("photo_names") or "[]")
    except (TypeError, ValueError):
        d["photo_names"] = []
    d.setdefault("check_items", [])
    return d


def _attach_check_items(conn, steps: list) -> list:
    """批次查詢並附加各步驟的自檢項目清單與最後修改者名稱。"""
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

    updater_ids = list({s.get("updated_by") for s in steps if s.get("updated_by")})
    user_names = {}
    if updater_ids:
        uph = ",".join("?" for _ in updater_ids)
        for u in conn.execute(
            f"SELECT id, COALESCE(display_name, username) AS name FROM users WHERE id IN ({uph})",
            updater_ids,
        ).fetchall():
            user_names[u["id"]] = u["name"]

    for s in steps:
        s["check_items"] = by_step.get(s["id"], [])
        s["updated_by_name"] = user_names.get(s.get("updated_by"))
    return steps


def _enrich_sop_row(conn, sop_row) -> dict:
    d = dict(sop_row)
    d["is_public"] = bool(d.get("is_public"))
    uid_set = {x for x in (d.get("owner_id"), d.get("updated_by")) if x}
    names = {}
    if uid_set:
        ph = ",".join("?" for _ in uid_set)
        for u in conn.execute(
            f"SELECT id, COALESCE(display_name, username) AS name FROM users WHERE id IN ({ph})",
            list(uid_set),
        ).fetchall():
            names[u["id"]] = u["name"]
    d["owner_name"] = names.get(d.get("owner_id"))
    d["updated_by_name"] = names.get(d.get("updated_by"))
    return d


# ==================== 權限檢查與授權矩陣 ====================

def get_user_sop_access(db_path: str, sop_id: int, user_row):
    """計算使用者對指定 SOP 的最高權限：
    - None       : SOP 不存在
    - 'admin'    : 系統管理員
    - 'owner'    : SOP 建立者本人
    - 'edit'     : 被管理員授權共同編輯（且角色非純 operator）
    - 'execute'  : 被授權檢視/執行工單、全站公開、或傳統 operator 存取管理員發佈之 SOP
    - 'none'     : 無任何權限
    """
    if not user_row:
        return "none"
    with get_db(db_path) as conn:
        sop = conn.execute(
            "SELECT s.id, s.owner_id, s.is_public, u.role AS owner_role "
            "FROM sops s LEFT JOIN users u ON u.id = s.owner_id WHERE s.id = ?",
            (sop_id,),
        ).fetchone()
        if not sop:
            return None
        role = user_row["role"]
        uid = user_row["id"]
        if role == "admin":
            return "admin"
        if sop["owner_id"] is not None and sop["owner_id"] == uid:
            return "owner"

        perm = conn.execute(
            "SELECT access_level FROM sop_permissions WHERE sop_id = ? AND user_id = ?",
            (sop_id, uid),
        ).fetchone()
        if perm:
            if perm["access_level"] == "edit" and role != "operator":
                return "edit"
            return "execute"

        if sop["is_public"]:
            return "execute"

        # 向下相容：純產線 operator 可執行由 admin 建立且未設限的 SOP；author 建立之私有 SOP 則嚴格隔離
        if role == "operator" and (sop["owner_role"] == "admin" or sop["owner_id"] is None):
            return "execute"

        return "none"


def can_edit_access(access: str) -> bool:
    return access in ("admin", "owner", "edit")


def can_execute_access(access: str) -> bool:
    return access in ("admin", "owner", "edit", "execute")


def get_step_sop_id(db_path: str, step_id: int):
    with get_db(db_path) as conn:
        row = conn.execute("SELECT sop_id FROM sop_steps WHERE id = ?", (step_id,)).fetchone()
        return row["sop_id"] if row else None


def count_user_sops(db_path: str, owner_id: int) -> int:
    with get_db(db_path) as conn:
        row = conn.execute(
            "SELECT COUNT(*) FROM sops WHERE owner_id = ?", (owner_id,)
        ).fetchone()
        return int(row[0]) if row else 0


def get_sop_permissions(db_path: str, sop_id: int):
    """取得 SOP 的公開狀態與已授權使用者清單（Admin 後台用）。"""
    with get_db(db_path) as conn:
        sop = conn.execute(
            "SELECT s.id, s.title_zh, s.owner_id, s.is_public, "
            "COALESCE(u.display_name, u.username) AS owner_name "
            "FROM sops s LEFT JOIN users u ON u.id = s.owner_id WHERE s.id = ?",
            (sop_id,),
        ).fetchone()
        if not sop:
            return None
        grants = conn.execute(
            "SELECT p.user_id, p.access_level, p.created_at, "
            "u.username, u.display_name, u.org_name, u.role, u.status "
            "FROM sop_permissions p "
            "JOIN users u ON u.id = p.user_id "
            "WHERE p.sop_id = ? ORDER BY u.id ASC",
            (sop_id,),
        ).fetchall()
        return {
            "sop_id": sop["id"],
            "title_zh": sop["title_zh"],
            "owner_id": sop["owner_id"],
            "owner_name": sop["owner_name"],
            "is_public": bool(sop["is_public"]),
            "grants": [dict(r) for r in grants],
        }


def set_sop_permissions(
    db_path: str, sop_id: int, is_public: bool, grants: list, granted_by: int
) -> dict:
    """整批設定 SOP 開放權限（is_public + [{user_id, access_level}]）。"""
    with get_db(db_path) as conn:
        sop = conn.execute("SELECT id, owner_id FROM sops WHERE id = ?", (sop_id,)).fetchone()
        if not sop:
            raise LookupError("SOP 不存在")
        now = now_iso()
        conn.execute(
            "UPDATE sops SET is_public = ?, updated_at = ? WHERE id = ?",
            (1 if is_public else 0, now, sop_id),
        )
        conn.execute("DELETE FROM sop_permissions WHERE sop_id = ?", (sop_id,))
        seen = set()
        for g_item in grants or []:
            uid = int(g_item["user_id"])
            lvl = str(g_item.get("access_level") or "execute").strip()
            if lvl not in VALID_ACCESS_LEVELS:
                raise ValueError(f"不支援的權限等級：{lvl}")
            if uid == sop["owner_id"] or uid in seen:
                continue
            if not conn.execute("SELECT 1 FROM users WHERE id = ?", (uid,)).fetchone():
                continue
            seen.add(uid)
            conn.execute(
                "INSERT INTO sop_permissions (sop_id, user_id, access_level, granted_by, created_at) "
                "VALUES (?, ?, ?, ?, ?)",
                (sop_id, uid, lvl, granted_by, now),
            )
    return get_sop_permissions(db_path, sop_id)


# ==================== SOP 主檔與步驟 CRUD ====================

def create_sop(db_path: str, title_zh: str, machine_model, created_by, title_en: str = None) -> int:
    """建立 SOP + 初始草稿修訂（預設私有 is_public=0，owner_id=created_by；支援僅填英文標題）。"""
    with get_db(db_path) as conn:
        now = now_iso()
        cur = conn.execute(
            "INSERT INTO sops (title_zh, title_en, machine_model, owner_id, is_public, updated_by, "
            "current_revision, status, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, 0, ?, 0, 'draft', ?, ?)",
            (title_zh or "", title_en, machine_model, created_by, created_by, now, now),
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


def list_sops_for_user(db_path: str, user_row) -> list:
    """依目前登入者角色與授權清單過濾可見的 SOP 清單。"""
    role = user_row["role"]
    uid = user_row["id"]
    with get_db(db_path) as conn:
        rows = conn.execute(
            "SELECT s.*, "
            "u.role AS owner_role, "
            "COALESCE(u.display_name, u.username) AS owner_name, "
            "COALESCE(ub.display_name, ub.username) AS updated_by_name, "
            "(SELECT COUNT(*) FROM sop_steps st WHERE st.revision_id = s.draft_revision_id) AS draft_step_count, "
            "(SELECT COUNT(*) FROM sop_steps st JOIN sop_revisions r ON r.id = st.revision_id "
            " WHERE r.sop_id = s.id AND r.revision = s.current_revision) AS pub_step_count, "
            "(SELECT COUNT(*) FROM sop_permissions sp WHERE sp.sop_id = s.id) AS shared_count, "
            "(SELECT COUNT(*) FROM work_orders wo WHERE wo.sop_id = s.id) AS work_order_count, "
            "p.access_level AS perm_level "
            "FROM sops s "
            "LEFT JOIN users u ON u.id = s.owner_id "
            "LEFT JOIN users ub ON ub.id = s.updated_by "
            "LEFT JOIN sop_permissions p ON p.sop_id = s.id AND p.user_id = ? "
            "ORDER BY s.updated_at DESC",
            (uid,),
        ).fetchall()

        result = []
        for r in rows:
            d = dict(r)
            d["is_public"] = bool(d.get("is_public"))
            perm_lvl = d.pop("perm_level", None)
            owner_role = d.pop("owner_role", None)
            draft_cnt = d.pop("draft_step_count", 0)
            pub_cnt = d.pop("pub_step_count", 0)

            if role == "admin":
                access = "admin"
            elif d.get("owner_id") == uid:
                access = "owner"
            elif perm_lvl == "edit" and role != "operator":
                access = "edit"
            elif perm_lvl == "execute" or d["is_public"]:
                access = "execute"
            elif role == "operator" and (owner_role == "admin" or d.get("owner_id") is None):
                access = "execute"
            else:
                continue

            # 僅具 execute 權限者只顯示已發佈的 SOP（避免看到他人未發佈草稿標題）
            if access == "execute" and int(d.get("current_revision") or 0) <= 0:
                continue

            d["my_access"] = access
            d["step_count"] = draft_cnt if can_edit_access(access) else pub_cnt
            result.append(d)
        return result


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
        return _enrich_sop_row(conn, row) if row else None


def update_sop(db_path: str, sop_id: int, fields: dict, user_id: int = None) -> bool:
    """更新 SOP 主檔（title_zh / title_en / machine_model）。"""
    sets, args = [], []
    for k in SOP_UPDATE_FIELDS:
        if k in fields:
            sets.append(f"{k} = ?")
            args.append(fields[k])
    if not sets:
        return False
    if user_id is not None:
        sets.append("updated_by = ?")
        args.append(user_id)
    with get_db(db_path) as conn:
        cur = conn.execute(
            f"UPDATE sops SET {', '.join(sets)}, updated_at = ? WHERE id = ?",
            args + [now_iso(), sop_id],
        )
        return cur.rowcount > 0


def delete_sop(db_path: str, sop_id: int, force_with_workorders: bool = False):
    """刪除整份 SOP。

    回傳 (ok, status_code, wo_count, removable_step_photos, wo_photos)。
    若有工單且 force_with_workorders=False，回 (False, 409, wo_count, [], [])。
    """
    with get_db(db_path) as conn:
        sop = conn.execute("SELECT id FROM sops WHERE id = ?", (sop_id,)).fetchone()
        if not sop:
            return False, 404, 0, [], []

        wo_count = conn.execute(
            "SELECT COUNT(*) FROM work_orders WHERE sop_id = ?", (sop_id,)
        ).fetchone()[0]
        if wo_count > 0 and not force_with_workorders:
            return False, 409, wo_count, [], []

        # 收集所有步驟照片與（若強制刪除）關聯工單照片
        step_photo_candidates = []
        for r in conn.execute(
            "SELECT photo_names FROM sop_steps WHERE sop_id = ? AND photo_names IS NOT NULL",
            (sop_id,),
        ).fetchall():
            try:
                step_photo_candidates.extend(json.loads(r["photo_names"] or "[]"))
            except (TypeError, ValueError):
                pass

        wo_photos = []
        if wo_count > 0:
            for r in conn.execute(
                "SELECT wos.photo_names FROM work_order_steps wos "
                "JOIN work_orders wo ON wo.id = wos.work_order_id "
                "WHERE wo.sop_id = ? AND wos.photo_names IS NOT NULL",
                (sop_id,),
            ).fetchall():
                try:
                    wo_photos.extend(json.loads(r["photo_names"] or "[]"))
                except (TypeError, ValueError):
                    pass
            for r in conn.execute(
                "SELECT cv.photo_name FROM work_order_check_values cv "
                "JOIN work_order_steps wos ON wos.id = cv.work_order_step_id "
                "JOIN work_orders wo ON wo.id = wos.work_order_id "
                "WHERE wo.sop_id = ? AND cv.photo_name IS NOT NULL",
                (sop_id,),
            ).fetchall():
                if r["photo_name"]:
                    wo_photos.append(r["photo_name"])

            conn.execute("DELETE FROM work_orders WHERE sop_id = ?", (sop_id,))

        conn.execute("DELETE FROM ai_sessions WHERE sop_id = ?", (sop_id,))
        conn.execute("DELETE FROM sop_permissions WHERE sop_id = ?", (sop_id,))
        conn.execute("UPDATE sops SET draft_revision_id = NULL WHERE id = ?", (sop_id,))
        conn.execute("DELETE FROM sops WHERE id = ?", (sop_id,))

        removable_steps = _collect_unreferenced_photos(conn, step_photo_candidates)
        return True, 200, wo_count, removable_steps, wo_photos


def get_sop_detail(db_path: str, sop_id: int):
    """回 {sop, steps}：steps 為目前草稿修訂的步驟（依 seq，含 check_items 與修改者名稱）。"""
    with get_db(db_path) as conn:
        sop_row = conn.execute("SELECT * FROM sops WHERE id = ?", (sop_id,)).fetchone()
        if not sop_row:
            return None
        sop = _enrich_sop_row(conn, sop_row)
        sop["shared_count"] = conn.execute(
            "SELECT COUNT(*) FROM sop_permissions WHERE sop_id = ?", (sop_id,)
        ).fetchone()[0]
        sop["work_order_count"] = conn.execute(
            "SELECT COUNT(*) FROM work_orders WHERE sop_id = ?", (sop_id,)
        ).fetchone()[0]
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


def add_step_to_draft(
    db_path: str,
    sop_id: int,
    title_zh: str,
    content_zh: str,
    photo_names,
    client_uuid,
    user_id: int = None,
    title_en: str = None,
    content_en: str = None,
):
    """加步驟到草稿修訂；回 (step_id, existed)。支援外籍同仁直接以英文建立步驟。"""
    with get_db(db_path, immediate=True) as conn:
        if client_uuid:
            existing = conn.execute(
                "SELECT id, sop_id FROM sop_steps WHERE client_uuid = ?", (client_uuid,)
            ).fetchone()
            if existing:
                if existing["sop_id"] != sop_id:
                    raise ConflictError("client_uuid 已屬於其他 SOP")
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
            "INSERT INTO sop_steps (sop_id, revision_id, step_uid, seq, title_zh, title_en, content_zh, content_en, "
            "photo_names, updated_by, client_uuid, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                sop_id,
                rev_id,
                _new_step_uid(),
                seq,
                title_zh or "",
                title_en,
                content_zh,
                content_en,
                json.dumps(photo_names, ensure_ascii=False) if photo_names else None,
                user_id,
                client_uuid,
                now,
                now,
            ),
        )
        if user_id is not None:
            conn.execute("UPDATE sops SET updated_at = ?, updated_by = ? WHERE id = ?", (now, user_id, sop_id))
        else:
            conn.execute("UPDATE sops SET updated_at = ? WHERE id = ?", (now, sop_id))
        return cur.lastrowid, False


def update_step(
    db_path: str,
    step_id: int,
    title_zh=None,
    content_zh=None,
    fields: dict = None,
    user_id: int = None,
    expected_updated_at: str = None,
) -> bool:
    """更新步驟欄位（支援 expected_updated_at 樂觀鎖防覆蓋與 updated_by 記錄）。"""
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
    if user_id is not None:
        merged["updated_by"] = user_id

    sets = [f"{k} = ?" for k in merged]
    args = list(merged.values())
    with get_db(db_path, immediate=True) as conn:
        try:
            row = _get_editable_draft_step(conn, step_id)
        except LookupError:
            return False
        if expected_updated_at and row["updated_at"] and row["updated_at"] != expected_updated_at:
            raise ConflictError("步驟已被其他協作者更新")
        now = now_iso()
        cur = conn.execute(
            f"UPDATE sop_steps SET {', '.join(sets)}, updated_at = ? WHERE id = ?",
            args + [now, step_id],
        )
        if user_id is not None:
            conn.execute("UPDATE sops SET updated_at = ?, updated_by = ? WHERE id = ?", (now, user_id, row["sop_id"]))
        else:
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
        raise ValueError("僅可編輯草稿修訂的步驟")
    return row


def delete_step(db_path: str, step_id: int, user_id: int = None):
    """回 (deleted, photo_names)：僅回傳不再被其他修訂步驟引用的照片檔名。"""
    with get_db(db_path, immediate=True) as conn:
        try:
            row = _get_editable_draft_step(conn, step_id)
        except LookupError:
            return False, []
        sop_id = row["sop_id"]
        try:
            names = json.loads(row["photo_names"] or "[]")
        except (TypeError, ValueError):
            names = []
        conn.execute("DELETE FROM sop_steps WHERE id = ?", (step_id,))
        now = now_iso()
        if user_id is not None:
            conn.execute("UPDATE sops SET updated_at = ?, updated_by = ? WHERE id = ?", (now, user_id, sop_id))
        else:
            conn.execute("UPDATE sops SET updated_at = ? WHERE id = ?", (now, sop_id))
        removable = _collect_unreferenced_photos(conn, names)
        return True, removable


def append_step_photos(db_path: str, step_id: int, new_names: list, user_id: int = None) -> dict:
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
            "UPDATE sop_steps SET photo_names = ?, updated_by = COALESCE(?, updated_by), updated_at = ? WHERE id = ?",
            (json.dumps(names, ensure_ascii=False) if names else None, user_id, now, step_id),
        )
        conn.execute("UPDATE sops SET updated_at = ?, updated_by = COALESCE(?, updated_by) WHERE id = ?", (now, user_id, row["sop_id"]))
    return get_step(db_path, step_id)


def replace_or_copy_step_photo(
    db_path: str, step_id: int, target_name: str, new_name: str, copy_mode: bool = False, user_id: int = None
):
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
            "UPDATE sop_steps SET photo_names = ?, updated_by = COALESCE(?, updated_by), updated_at = ? WHERE id = ?",
            (json.dumps(names, ensure_ascii=False) if names else None, user_id, now, step_id),
        )
        conn.execute("UPDATE sops SET updated_at = ?, updated_by = COALESCE(?, updated_by) WHERE id = ?", (now, user_id, row["sop_id"]))
        removable = _collect_unreferenced_photos(conn, candidates)
    return get_step(db_path, step_id), removable


def remove_step_photo(db_path: str, step_id: int, target_name: str, user_id: int = None):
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
            "UPDATE sop_steps SET photo_names = ?, updated_by = COALESCE(?, updated_by), updated_at = ? WHERE id = ?",
            (json.dumps(names, ensure_ascii=False) if names else None, user_id, now, step_id),
        )
        conn.execute("UPDATE sops SET updated_at = ?, updated_by = COALESCE(?, updated_by) WHERE id = ?", (now, user_id, row["sop_id"]))
        removable = _collect_unreferenced_photos(conn, [target_name])
    return get_step(db_path, step_id), removable


def reorder_step_photos(db_path: str, step_id: int, ordered_names: list, user_id: int = None) -> dict:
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
            "UPDATE sop_steps SET photo_names = ?, updated_by = COALESCE(?, updated_by), updated_at = ? WHERE id = ?",
            (json.dumps(ordered_names, ensure_ascii=False) if ordered_names else None, user_id, now, step_id),
        )
        conn.execute("UPDATE sops SET updated_at = ?, updated_by = COALESCE(?, updated_by) WHERE id = ?", (now, user_id, row["sop_id"]))
    return get_step(db_path, step_id)


def reorder_draft_steps(db_path: str, sop_id: int, order: list, user_id: int = None) -> None:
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
        conn.execute("UPDATE sops SET updated_at = ?, updated_by = COALESCE(?, updated_by) WHERE id = ?", (now, user_id, sop_id))


def replace_check_items(db_path: str, step_id: int, items: list, user_id: int = None) -> list:
    with get_db(db_path, immediate=True) as conn:
        step = _get_editable_draft_step(conn, step_id)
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
        conn.execute(
            "UPDATE sop_steps SET updated_at = ?, updated_by = COALESCE(?, updated_by) WHERE id = ?",
            (now, user_id, step_id),
        )
        conn.execute(
            "UPDATE sops SET updated_at = ?, updated_by = COALESCE(?, updated_by) WHERE id = ?",
            (now, user_id, step["sop_id"]),
        )
        rows = conn.execute(
            "SELECT * FROM sop_check_items WHERE step_id = ? ORDER BY seq", (step_id,)
        ).fetchall()
        return [dict(r) for r in rows]


def apply_step_translation(
    db_path: str,
    step_id: int,
    title_en=None,
    content_en=None,
    warnings_en=None,
    check_item_updates: list = None,
    user_id: int = None,
    title_zh=None,
    content_zh=None,
    warnings_zh=None,
    check_item_zh_updates: list = None,
) -> bool:
    with get_db(db_path, immediate=True) as conn:
        try:
            step = _get_editable_draft_step(conn, step_id)
        except LookupError:
            return False
        sets, args = [], []
        for col, val in (
            ("title_en", title_en),
            ("content_en", content_en),
            ("warnings_en", warnings_en),
            ("title_zh", title_zh),
            ("content_zh", content_zh),
            ("warnings_zh", warnings_zh),
        ):
            if val is not None:
                sets.append(f"{col} = ?")
                args.append(val)
        if user_id is not None:
            sets.append("updated_by = ?")
            args.append(user_id)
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
        for item_id, label_zh in check_item_zh_updates or []:
            conn.execute(
                "UPDATE sop_check_items SET label_zh = ? WHERE id = ? AND step_id = ?",
                (label_zh, item_id, step_id),
            )
        conn.execute(
            "UPDATE sops SET updated_at = ?, updated_by = COALESCE(?, updated_by) WHERE id = ?",
            (now, user_id, step["sop_id"]),
        )
        return True


def _clone_steps_into_revision(conn, sop_id: int, source_steps: list, target_rev_id: int, now: str, user_id: int = None):
    for st in source_steps:
        step_uid = st["step_uid"] if ("step_uid" in st.keys() and st["step_uid"]) else _new_step_uid()
        upd_by = st["updated_by"] if "updated_by" in st.keys() else user_id
        step_cur = conn.execute(
            "INSERT INTO sop_steps "
            "(sop_id, revision_id, step_uid, seq, title_zh, title_en, content_zh, content_en, "
            "warnings_zh, warnings_en, tool, spec, photo_names, duration_min, updated_by, "
            "client_uuid, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)",
            (
                sop_id,
                target_rev_id,
                step_uid,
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
                upd_by,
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


def publish_sop(db_path: str, sop_id: int, note, user_id: int):
    """發佈目前草稿修訂為下一版號，並建立複製的新草稿修訂（保留 step_uid 供後續 Diff 追蹤）。"""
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

        # 確保發佈前的每個步驟皆有穩定 step_uid
        for st in draft_steps:
            if not st["step_uid"]:
                conn.execute(
                    "UPDATE sop_steps SET step_uid = ? WHERE id = ?",
                    (_new_step_uid(), st["id"]),
                )
        draft_steps = conn.execute(
            "SELECT * FROM sop_steps WHERE revision_id = ? ORDER BY seq", (draft_rev_id,)
        ).fetchall()

        n = int(sop["current_revision"]) + 1
        now = now_iso()

        conn.execute(
            "UPDATE sop_revisions SET revision = ?, note = ?, created_by = ? WHERE id = ?",
            (n, note, user_id, draft_rev_id),
        )
        conn.execute(
            "UPDATE sops SET current_revision = ?, status = 'published', updated_by = ?, updated_at = ? WHERE id = ?",
            (n, user_id, now, sop_id),
        )
        cur = conn.execute(
            "INSERT INTO sop_revisions (sop_id, revision, note, created_by, created_at) "
            "VALUES (?, 0, '初始草稿', ?, ?)",
            (sop_id, user_id, now),
        )
        new_draft_id = cur.lastrowid
        _clone_steps_into_revision(conn, sop_id, draft_steps, new_draft_id, now, user_id=user_id)

        conn.execute(
            "UPDATE sops SET draft_revision_id = ? WHERE id = ?", (new_draft_id, sop_id)
        )
        updated_sop = _enrich_sop_row(
            conn, conn.execute("SELECT * FROM sops WHERE id = ?", (sop_id,)).fetchone()
        )
        return updated_sop, n


def restore_draft_from_revision(db_path: str, sop_id: int, revision: int, user_id: int = None):
    """將指定歷史修訂（或目前正式版）完整還原覆寫至草稿（類 Git checkout / reset）。

    回 (sop_detail_dict, removable_draft_photos)。
    """
    if revision <= 0:
        raise ValueError("請指定有效的已發佈修訂版號")
    with get_db(db_path) as conn:
        sop = conn.execute("SELECT * FROM sops WHERE id = ?", (sop_id,)).fetchone()
        if not sop:
            raise LookupError("SOP 不存在")
        draft_rev_id = sop["draft_revision_id"]
        src_rev = conn.execute(
            "SELECT id FROM sop_revisions WHERE sop_id = ? AND revision = ?",
            (sop_id, revision),
        ).fetchone()
        if not src_rev:
            raise LookupError(f"找不到修訂版本 v{revision}")

        old_draft_photos = []
        for r in conn.execute(
            "SELECT photo_names FROM sop_steps WHERE revision_id = ? AND photo_names IS NOT NULL",
            (draft_rev_id,),
        ).fetchall():
            try:
                old_draft_photos.extend(json.loads(r["photo_names"] or "[]"))
            except (TypeError, ValueError):
                pass

        src_steps = conn.execute(
            "SELECT * FROM sop_steps WHERE revision_id = ? ORDER BY seq", (src_rev["id"],)
        ).fetchall()

        now = now_iso()
        conn.execute("DELETE FROM sop_steps WHERE revision_id = ?", (draft_rev_id,))
        _clone_steps_into_revision(conn, sop_id, src_steps, draft_rev_id, now, user_id=user_id)
        conn.execute(
            "UPDATE sops SET updated_at = ?, updated_by = COALESCE(?, updated_by) WHERE id = ?",
            (now, user_id, sop_id),
        )
        removable = _collect_unreferenced_photos(conn, old_draft_photos)
    return get_sop_detail(db_path, sop_id), removable


# ==================== 類 Git 結構化差異比對（Diff） ====================

def _format_ci_item(ci: dict) -> str:
    label_zh = (ci.get("label_zh") or "").strip()
    label_en = (ci.get("label_en") or "").strip()
    label = f"{label_zh} / {label_en}" if label_en else label_zh
    tol = ""
    if ci.get("min_value") is not None or ci.get("max_value") is not None:
        lo = "" if ci.get("min_value") is None else str(ci["min_value"])
        hi = "" if ci.get("max_value") is None else str(ci["max_value"])
        tol = f" [{lo}~{hi}{(' ' + ci['unit']) if ci.get('unit') else ''}]"
    elif ci.get("unit"):
        tol = f" [{ci['unit']}]"
    req = "*" if ci.get("required") else ""
    return f"{label}{req} ({ci.get('type', 'bool')}){tol}"


def _format_ci_summary(items: list) -> list:
    return [_format_ci_item(ci) for ci in (items or [])]


def _compute_check_item_changes(old_items: list, new_items: list) -> list:
    """比對單一步驟前後兩版自檢項目清單，回傳結構化差異列表。"""
    old_list = list(old_items or [])
    new_list = list(new_items or [])
    old_fmts = [_format_ci_item(ci) for ci in old_list]
    new_fmts = [_format_ci_item(ci) for ci in new_list]
    if old_fmts == new_fmts:
        return []

    matched_old = set()
    matched_new = set()
    changes = []

    # 第一輪：依相同中文名稱配對（保留順序）
    for ni, nci in enumerate(new_list):
        n_zh = (nci.get("label_zh") or "").strip()
        for oi, oci in enumerate(old_list):
            if oi in matched_old:
                continue
            if (oci.get("label_zh") or "").strip() == n_zh:
                matched_old.add(oi)
                matched_new.add(ni)
                if old_fmts[oi] != new_fmts[ni]:
                    changes.append({
                        "status": "modified",
                        "seq": nci.get("seq", ni + 1),
                        "label": n_zh,
                        "before": old_fmts[oi],
                        "after": new_fmts[ni],
                    })
                break

    # 第二輪：剩餘未配對者，若非空英文名稱相同則視為修改（例：改寫中文名稱但保留原英文項）
    for ni, nci in enumerate(new_list):
        if ni in matched_new:
            continue
        n_en = (nci.get("label_en") or "").strip()
        if not n_en:
            continue
        for oi, oci in enumerate(old_list):
            if oi in matched_old:
                continue
            if (oci.get("label_en") or "").strip() == n_en:
                matched_old.add(oi)
                matched_new.add(ni)
                if old_fmts[oi] != new_fmts[ni]:
                    changes.append({
                        "status": "modified",
                        "seq": nci.get("seq", ni + 1),
                        "label": (nci.get("label_zh") or "").strip(),
                        "before": old_fmts[oi],
                        "after": new_fmts[ni],
                    })
                break

    # 第三輪：其餘未配對的新項目為新增、舊項目為刪除
    for ni, nci in enumerate(new_list):
        if ni not in matched_new:
            changes.append({
                "status": "added",
                "seq": nci.get("seq", ni + 1),
                "label": (nci.get("label_zh") or "").strip(),
                "before": "",
                "after": new_fmts[ni],
            })
    for oi, oci in enumerate(old_list):
        if oi not in matched_old:
            changes.append({
                "status": "deleted",
                "seq": oci.get("seq", oi + 1),
                "label": (oci.get("label_zh") or "").strip(),
                "before": old_fmts[oi],
                "after": "",
            })

    # 若內容皆相同但僅順序調整，明確標示順序異動
    if not changes and old_fmts != new_fmts:
        changes.append({
            "status": "modified",
            "seq": 1,
            "label": "順序調整",
            "before": " → ".join(old_fmts),
            "after": " → ".join(new_fmts),
        })

    return changes


def _load_steps_for_target(conn, sop_row, target) -> tuple:
    """target 為 'draft' 或整數版號；0 代表空白初始狀態。回傳 (label, steps_list)。"""
    if target == "draft":
        rev_id = sop_row["draft_revision_id"]
        rows = conn.execute(
            "SELECT * FROM sop_steps WHERE revision_id = ? ORDER BY seq", (rev_id,)
        ).fetchall() if rev_id else []
        return "draft", _attach_check_items(conn, [_step_dict(r) for r in rows])

    rev_num = int(target or 0)
    if rev_num <= 0:
        return "v0", []
    rev_row = conn.execute(
        "SELECT id FROM sop_revisions WHERE sop_id = ? AND revision = ?",
        (sop_row["id"], rev_num),
    ).fetchone()
    if not rev_row:
        raise LookupError(f"找不到修訂版本 v{rev_num}")
    rows = conn.execute(
        "SELECT * FROM sop_steps WHERE revision_id = ? ORDER BY seq", (rev_row["id"],)
    ).fetchall()
    return f"v{rev_num}", _attach_check_items(conn, [_step_dict(r) for r in rows])


def compute_sop_diff(db_path: str, sop_id: int, base=None, target="draft") -> dict:
    """比對同一份 SOP 兩個修訂（預設 current_revision vs draft）的結構化差異。"""
    with get_db(db_path) as conn:
        sop_row = conn.execute("SELECT * FROM sops WHERE id = ?", (sop_id,)).fetchone()
        if not sop_row:
            raise LookupError("SOP 不存在")

        if base is None or base == "current":
            base_val = int(sop_row["current_revision"] or 0)
        else:
            base_val = base
        if target is None:
            target = "draft"

        base_label, base_steps = _load_steps_for_target(conn, sop_row, base_val)
        target_label, target_steps = _load_steps_for_target(conn, sop_row, target)

        def _key_of(st, idx):
            return st.get("step_uid") or f"title:{st.get('title_zh', '')}#{idx}"

        base_map = {}
        for i, bs in enumerate(base_steps):
            base_map[_key_of(bs, i)] = bs

        matched_keys = set()
        step_diffs = []
        counts = {"added": 0, "modified": 0, "deleted": 0, "unchanged": 0}

        compare_fields = (
            ("title_zh", "中文標題"),
            ("title_en", "英文標題"),
            ("content_zh", "中文說明"),
            ("content_en", "英文說明"),
            ("warnings_zh", "中文注意事項"),
            ("warnings_en", "英文注意事項"),
            ("tool", "工具"),
            ("spec", "規格"),
            ("duration_min", "預估時間"),
        )

        for i, ts in enumerate(target_steps):
            k = _key_of(ts, i)
            bs = base_map.get(k)
            if bs is None and not ts.get("step_uid"):
                for bk, cand in base_map.items():
                    if bk not in matched_keys and cand.get("title_zh") == ts.get("title_zh"):
                        bs = cand
                        k = bk
                        break

            if bs is None:
                counts["added"] += 1
                add_fields = []
                for f_key, f_label in compare_fields:
                    v_new = ts.get(f_key)
                    s_new = "" if v_new is None else str(v_new).strip()
                    if s_new and f_key != "title_zh":
                        add_fields.append({
                            "field": f_key,
                            "label": f_label,
                            "before": "",
                            "after": s_new,
                        })
                p_new = ts.get("photo_names") or []
                ci_new = ts.get("check_items") or []
                add_ci_changes = [
                    {
                        "status": "added",
                        "seq": ci.get("seq", idx + 1),
                        "label": (ci.get("label_zh") or "").strip(),
                        "before": "",
                        "after": _format_ci_item(ci),
                    }
                    for idx, ci in enumerate(ci_new)
                ]
                step_diffs.append({
                    "status": "added",
                    "step_uid": ts.get("step_uid"),
                    "base_seq": None,
                    "target_seq": ts["seq"],
                    "title_zh": ts.get("title_zh") or "",
                    "reordered": False,
                    "photo_changed": len(p_new) > 0,
                    "photo_count_before": 0,
                    "photo_count_after": len(p_new),
                    "check_items_changed": len(ci_new) > 0,
                    "check_count_before": 0,
                    "check_count_after": len(ci_new),
                    "check_item_changes": add_ci_changes,
                    "field_changes": add_fields,
                })
                continue

            matched_keys.add(k)
            field_changes = []
            for f_key, f_label in compare_fields:
                v_old = bs.get(f_key)
                v_new = ts.get(f_key)
                s_old = "" if v_old is None else str(v_old).strip()
                s_new = "" if v_new is None else str(v_new).strip()
                if s_old != s_new:
                    field_changes.append({
                        "field": f_key,
                        "label": f_label,
                        "before": s_old,
                        "after": s_new,
                    })

            reordered = bs["seq"] != ts["seq"]
            p_old = bs.get("photo_names") or []
            p_new = ts.get("photo_names") or []
            photo_changed = p_old != p_new

            ci_changes = _compute_check_item_changes(bs.get("check_items"), ts.get("check_items"))
            check_changed = bool(ci_changes)

            is_mod = bool(field_changes or reordered or photo_changed or check_changed)
            st_status = "modified" if is_mod else "unchanged"
            counts[st_status] += 1

            step_diffs.append({
                "status": st_status,
                "step_uid": ts.get("step_uid") or bs.get("step_uid"),
                "base_seq": bs["seq"],
                "target_seq": ts["seq"],
                "title_zh": ts.get("title_zh") or "",
                "reordered": reordered,
                "photo_changed": photo_changed,
                "photo_count_before": len(p_old),
                "photo_count_after": len(p_new),
                "check_items_changed": check_changed,
                "check_count_before": len(bs.get("check_items") or []),
                "check_count_after": len(ts.get("check_items") or []),
                "check_item_changes": ci_changes,
                "field_changes": field_changes,
            })

        for i, bs in enumerate(base_steps):
            k = _key_of(bs, i)
            if k not in matched_keys:
                counts["deleted"] += 1
                p_old = bs.get("photo_names") or []
                ci_old = bs.get("check_items") or []
                del_fields = []
                if (bs.get("content_zh") or "").strip():
                    del_fields.append({
                        "field": "content_zh",
                        "label": "中文說明",
                        "before": bs.get("content_zh").strip(),
                        "after": "",
                    })
                del_ci_changes = [
                    {
                        "status": "deleted",
                        "seq": ci.get("seq", idx + 1),
                        "label": (ci.get("label_zh") or "").strip(),
                        "before": _format_ci_item(ci),
                        "after": "",
                    }
                    for idx, ci in enumerate(ci_old)
                ]
                step_diffs.append({
                    "status": "deleted",
                    "step_uid": bs.get("step_uid"),
                    "base_seq": bs["seq"],
                    "target_seq": None,
                    "title_zh": bs.get("title_zh") or "",
                    "reordered": False,
                    "photo_changed": False,
                    "photo_count_before": len(p_old),
                    "photo_count_after": 0,
                    "check_items_changed": len(ci_old) > 0,
                    "check_count_before": len(ci_old),
                    "check_count_after": 0,
                    "check_item_changes": del_ci_changes,
                    "field_changes": del_fields,
                })

        has_changes = bool(counts["added"] or counts["modified"] or counts["deleted"])
        base_rev_out = "draft" if base_val == "draft" else int(base_val or 0)
        target_rev_out = "draft" if target == "draft" else int(target or 0)
        return {
            "sop_id": sop_id,
            "sop_title_zh": sop_row["title_zh"],
            "current_revision": int(sop_row["current_revision"] or 0),
            "base": {"label": base_label, "revision": base_rev_out},
            "target": {"label": target_label, "revision": target_rev_out},
            "has_changes": has_changes,
            "summary": counts,
            "steps": step_diffs,
        }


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
            "sop": _enrich_sop_row(conn, sop_row),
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
            "sop": _enrich_sop_row(conn, sop_row),
            "revision_id": rev_row["id"],
            "revision": rev_num,
            "note": rev_row["note"],
            "created_at": rev_row["created_at"],
            "steps": steps,
        }


def can_user_access_media(db_path: str, user, filename: str, media_dir: str = None) -> bool:
    """驗證登入使用者是否有權限存取指定 sop_media 檔名（跨租戶隔離）。"""
    if not user or not filename:
        return False
    if user["role"] == "admin":
        return True
    uid = user["id"]
    like_pat = f'%"{filename}"%'
    with get_db(db_path) as conn:
        # 1. SOP 步驟照片（草稿或歷史修訂）
        sop_rows = conn.execute(
            "SELECT DISTINCT sop_id FROM sop_steps WHERE photo_names LIKE ?",
            (like_pat,),
        ).fetchall()
        for r in sop_rows:
            if get_user_sop_access(db_path, r["sop_id"], user) not in (None, "none"):
                return True

        # 2. 工單步驟照片與自檢拍照項目
        wo_rows = conn.execute(
            """
            SELECT DISTINCT w.id, w.sop_id, w.operator_id
            FROM work_orders w
            LEFT JOIN work_order_steps ws ON ws.work_order_id = w.id
            LEFT JOIN work_order_check_values wc ON wc.work_order_step_id = ws.id
            WHERE ws.photo_names LIKE ? OR wc.photo_name = ?
            """,
            (like_pat, filename),
        ).fetchall()
        for w in wo_rows:
            if w["operator_id"] == uid or get_user_sop_access(db_path, w["sop_id"], user) not in (None, "none"):
                return True

        # 3. 標註側車檔（.ann.json）引用的原圖 base_photo
        if media_dir and os.path.isdir(media_dir):
            try:
                for entry in os.listdir(media_dir):
                    if not entry.endswith(".ann.json"):
                        continue
                    sidecar_path = os.path.join(media_dir, entry)
                    try:
                        with open(sidecar_path, "r", encoding="utf-8") as f:
                            meta = json.load(f)
                    except (OSError, ValueError):
                        continue
                    if meta.get("base_photo") == filename:
                        parent_photo = entry[:-len(".ann.json")]
                        p_rows = conn.execute(
                            "SELECT DISTINCT sop_id FROM sop_steps WHERE photo_names LIKE ?",
                            (f'%"{parent_photo}"%',),
                        ).fetchall()
                        for r in p_rows:
                            if get_user_sop_access(db_path, r["sop_id"], user) not in (None, "none"):
                                return True
            except OSError:
                pass
    return False
