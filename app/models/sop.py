"""SOP 主檔、修訂、步驟 Model（M1：草稿修訂的現場捕捉）。"""
import json
from datetime import datetime, timezone

from .database import get_db


def now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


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


def list_sops(db_path: str):
    with get_db(db_path) as conn:
        rows = conn.execute(
            "SELECT s.*, (SELECT COUNT(*) FROM sop_steps st WHERE st.revision_id = s.draft_revision_id) AS step_count "
            "FROM sops s ORDER BY s.updated_at DESC"
        ).fetchall()
        return [dict(r) for r in rows]


def get_sop(db_path: str, sop_id: int):
    with get_db(db_path) as conn:
        row = conn.execute("SELECT * FROM sops WHERE id = ?", (sop_id,)).fetchone()
        return dict(row) if row else None


def get_sop_detail(db_path: str, sop_id: int):
    """回 {sop, steps}：steps 為目前草稿修訂的步驟（依 seq）。"""
    sop = get_sop(db_path, sop_id)
    if not sop:
        return None
    steps = []
    rev_id = sop.get("draft_revision_id")
    if rev_id:
        with get_db(db_path) as conn:
            rows = conn.execute(
                "SELECT * FROM sop_steps WHERE revision_id = ? ORDER BY seq", (rev_id,)
            ).fetchall()
        steps = [_step_dict(r) for r in rows]
    return {"sop": sop, "steps": steps}


def _step_dict(row) -> dict:
    d = dict(row)
    try:
        d["photo_names"] = json.loads(d.get("photo_names") or "[]")
    except (TypeError, ValueError):
        d["photo_names"] = []
    return d


def get_step(db_path: str, step_id: int):
    with get_db(db_path) as conn:
        row = conn.execute("SELECT * FROM sop_steps WHERE id = ?", (step_id,)).fetchone()
        return _step_dict(row) if row else None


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


def update_step(db_path: str, step_id: int, title_zh=None, content_zh=None) -> bool:
    with get_db(db_path) as conn:
        sets, args = [], []
        if title_zh is not None:
            sets.append("title_zh = ?")
            args.append(title_zh)
        if content_zh is not None:
            sets.append("content_zh = ?")
            args.append(content_zh)
        if not sets:
            return False
        cur = conn.execute(
            f"UPDATE sop_steps SET {', '.join(sets)}, updated_at = ? WHERE id = ?",
            args + [now_iso(), step_id],
        )
        return cur.rowcount > 0


def delete_step(db_path: str, step_id: int):
    """回 (deleted, photo_names)：控制器依 photo_names 清理磁碟檔。"""
    with get_db(db_path) as conn:
        row = conn.execute("SELECT * FROM sop_steps WHERE id = ?", (step_id,)).fetchone()
        if not row:
            return False, []
        conn.execute("DELETE FROM sop_steps WHERE id = ?", (step_id,))
        try:
            names = json.loads(row["photo_names"] or "[]")
        except (TypeError, ValueError):
            names = []
        return True, names