"""AI 裝配助手控制器：使用本機 vLLM（OpenAI 相容 API），機密資料不出外網。

對話串按 SOP + 使用者分組（ai_sessions / ai_messages），
並整合多人 SOP 授權檢查與付費授權 AI 權限（ai_enabled / expires_at）。
"""
import json
import re
import urllib.error
import urllib.request
from datetime import datetime, timezone

from flask import Blueprint, g, jsonify, request

import config
from app.decorators import check_ai_quota, check_write_quota, login_required
from app.models import sop as sop_model
from app.models.database import get_db

bp = Blueprint("ai", __name__)

MAX_HISTORY_MESSAGES = 20

_THINK_BLOCK_RE = re.compile(r"<(?:think|thought)>[\s\S]*?</(?:think|thought)>", re.IGNORECASE)
_THINK_CLOSE_RE = re.compile(r"</(?:think|thought)>", re.IGNORECASE)


def _strip_thinking(text: str) -> str:
    """移除模型輸出中夾帶的思考過程（含 <think>...</think> 或無起始標籤僅有 </think> 的 Qwen3 格式）。"""
    if not isinstance(text, str):
        return ""
    cleaned = _THINK_BLOCK_RE.sub("", text)
    # 若 prompt 模板已自帶起始 <think>，模型輸出會直接以思考內容開頭並以 </think> 結尾
    parts = _THINK_CLOSE_RE.split(cleaned)
    if len(parts) > 1:
        cleaned = parts[-1]
    return cleaned.strip()


def _db() -> str:
    return config.DB_PATH


def _now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def _can_access_session(sess_row, user_row) -> bool:
    return user_row["role"] == "admin" or sess_row["user_id"] == user_row["id"]


def _format_check_item(ci: dict) -> str:
    """格式化單一自檢項目（含中英文名稱、類型、單位與容差）。"""
    label = ci.get("label_zh") or ""
    if ci.get("label_en"):
        label = f"{label} / {ci['label_en']}"
    ctype = ci.get("type") or "bool"
    parts = [f"{label}（類型：{ctype}"]
    if ci.get("unit"):
        parts.append(f"單位：{ci['unit']}")
    min_v = ci.get("min_value")
    max_v = ci.get("max_value")
    if min_v is not None or max_v is not None:
        lo = "" if min_v is None else str(min_v)
        hi = "" if max_v is None else str(max_v)
        parts.append(f"容差：{lo}~{hi}")
    parts.append("必填" if ci.get("required") else "選填")
    return "，".join(parts) + "）"


def build_sop_system_prompt(
    sop: dict,
    steps: list,
    revision: int = 0,
    lang: str = "zh",
    mode: str = "execute",
    focus_step_id: int = None,
) -> str:
    """組裝 AI 助手的 system prompt，內含該 SOP 的完整雙語步驟、自檢規格、介面語系與目前焦點步驟。"""
    title_zh = (sop.get("title_zh") or "").strip()
    title_en = (sop.get("title_en") or "").strip()
    if title_zh and title_en:
        title_display = f"{title_zh} ({title_en})"
    else:
        title_display = title_zh or title_en or "SOP"
    model_display = (sop.get("machine_model") or "").strip() or ("Unspecified" if lang == "en" else "未指定")
    rev_label = (
        f"v{revision}"
        if revision and revision > 0
        else ("Draft (Editing)" if lang == "en" else "編輯草稿")
    )

    is_en = lang == "en"
    is_editor = mode == "editor"

    if is_en:
        role_line = (
            f"You are an expert PCB drilling machine & precision mechanical SOP authoring and QA assistant for '{title_display}' (Model: {model_display})."
            if is_editor
            else f"You are an assembly execution assistant for '{title_display}' (Model: {model_display})."
        )
        rules_line = (
            "Answer strictly based on the SOP content below. If something is missing or uncertain, state it clearly and never fabricate specs or torque values. "
            "Respond in clear, professional English (unless the user explicitly writes in another language). Use concise Markdown formatting (bullet points, bold key values) for readability."
        )
        lines = [role_line, rules_line, f"[SOP Source] {rev_label}"]
    else:
        role_line = (
            f"你是「{title_display}」（機型：{model_display}）的資深 SOP 編寫與製程審查助手。"
            if is_editor
            else f"你是「{title_display}」（機型：{model_display}）的裝配執行助手。"
        )
        rules_line = (
            "請根據以下 SOP 內容回答與審查問題，若有缺漏或不確定處請直接指出，嚴禁杜撰規格或扭力數值。"
            "請以繁體中文回答（除非使用者以其他語言提問），並善用簡潔的條列與粗體標示重點。"
        )
        lines = [role_line, rules_line, f"【SOP 版本來源】{rev_label}"]

    if focus_step_id is not None:
        focus = next((s for s in (steps or []) if s.get("id") == focus_step_id), None)
        if focus:
            f_title = (focus.get("title_en") if is_en else focus.get("title_zh")) or focus.get("title_zh") or focus.get("title_en") or ""
            if is_en:
                lines.append(f"[Current Focus Step] Step {focus.get('seq')}: {f_title}")
            else:
                lines.append(f"【目前編輯焦點步驟】步驟 {focus.get('seq')}：{f_title}")

    if not steps:
        lines.append("(This SOP currently has no steps.)" if is_en else "（此 SOP 目前尚無步驟內容）")
    else:
        for st in steps:
            seq = st.get("seq", "")
            st_title_zh = (st.get("title_zh") or "").strip()
            st_title_en = (st.get("title_en") or "").strip()
            focus_mark = " ★CURRENT" if (focus_step_id is not None and st.get("id") == focus_step_id) else ""
            lines.append(f"\n--- Step / 步驟 {seq}{focus_mark} ---")
            if st_title_zh:
                lines.append(f"標題（中文）：{st_title_zh}")
            if st_title_en:
                lines.append(f"Title (EN): {st_title_en}")
            if st.get("content_zh"):
                lines.append(f"說明（中文）：{st['content_zh']}")
            if st.get("content_en"):
                lines.append(f"Instructions (EN): {st['content_en']}")
            if st.get("warnings_zh"):
                lines.append(f"警告/注意事項（中文）：{st['warnings_zh']}")
            if st.get("warnings_en"):
                lines.append(f"Warnings (EN): {st['warnings_en']}")
            if st.get("tool"):
                lines.append(f"工具 / Tool：{st['tool']}")
            if st.get("spec"):
                lines.append(f"規格 / Spec：{st['spec']}")
            if st.get("duration_min") is not None:
                lines.append(f"預估時間 / Est. Time：{st['duration_min']} min")
            check_items = st.get("check_items") or []
            if check_items:
                lines.append("自檢項目 / Check Items：")
                for ci in check_items:
                    lines.append(f"  - {_format_check_item(ci)}")

    return "\n".join(lines)


def _call_vllm(messages: list) -> str:
    """呼叫本機 vLLM Chat Completions 端點，回傳 assistant 文字內容。"""
    payload = {
        "model": config.TRANSLATION_MODEL,
        "reasoning_effort": "low",
        "messages": messages,
    }
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        config.TRANSLATION_API_URL,
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=config.TRANSLATION_TIMEOUT) as resp:
        raw = resp.read().decode("utf-8")
    data = json.loads(raw)
    content = data["choices"][0]["message"]["content"]
    if not isinstance(content, str) or not content.strip():
        raise ValueError("AI 回覆內容為空")
    cleaned = _strip_thinking(content)
    return cleaned or content.strip()


@bp.post("/api/ai/sessions")
@login_required
def get_or_create_session():
    """取得該用戶該 SOP 既有對話串，無則建立新 session（檢查 AI 授權與 SOP 可見權限）。"""
    ok_ai, err_ai = check_ai_quota(g.user)
    if not ok_ai:
        return jsonify(error=err_ai, code="ai_disabled"), 403

    data = request.get_json(silent=True) or {}
    sop_id = data.get("sop_id")
    if isinstance(sop_id, bool) or not isinstance(sop_id, int):
        try:
            sop_id = int(sop_id)
        except (TypeError, ValueError):
            return jsonify(error="請提供有效的 sop_id"), 400

    sop = sop_model.get_sop(_db(), sop_id)
    if not sop:
        return jsonify(error="SOP 不存在"), 404
    access = sop_model.get_user_sop_access(_db(), sop_id, g.user)
    if not sop_model.can_execute_access(access):
        if int(sop.get("current_revision") or 0) <= 0 and g.user["role"] == "operator":
            return jsonify(error="SOP 尚未發佈"), 404
        return jsonify(error="無權限存取此 SOP"), 403
    if not sop_model.can_edit_access(access) and int(sop.get("current_revision") or 0) <= 0:
        return jsonify(error="SOP 尚未發佈"), 404

    with get_db(_db()) as conn:
        existing = conn.execute(
            "SELECT id, sop_id, user_id, engine, model, created_at "
            "FROM ai_sessions WHERE sop_id = ? AND user_id = ? "
            "ORDER BY id DESC LIMIT 1",
            (sop_id, g.user["id"]),
        ).fetchone()
        if existing:
            return jsonify(dict(existing)), 200

        now = _now_iso()
        cur = conn.execute(
            "INSERT INTO ai_sessions (sop_id, user_id, engine, model, created_at) "
            "VALUES (?, ?, 'vllm', ?, ?)",
            (sop_id, g.user["id"], config.TRANSLATION_MODEL, now),
        )
        created = conn.execute(
            "SELECT id, sop_id, user_id, engine, model, created_at "
            "FROM ai_sessions WHERE id = ?",
            (cur.lastrowid,),
        ).fetchone()
        return jsonify(dict(created)), 201


@bp.get("/api/ai/sessions/<int:session_id>/messages")
@login_required
def list_messages(session_id):
    """取得指定對話串的歷史訊息（僅 session 擁有者或 admin 可讀）。"""
    with get_db(_db()) as conn:
        sess = conn.execute(
            "SELECT id, sop_id, user_id, engine, model, created_at "
            "FROM ai_sessions WHERE id = ?",
            (session_id,),
        ).fetchone()
        if not sess:
            return jsonify(error="對話串不存在"), 404
        if not _can_access_session(sess, g.user):
            return jsonify(error="無權限存取此對話"), 403
        rows = conn.execute(
            "SELECT id, session_id, role, content FROM ai_messages "
            "WHERE session_id = ? ORDER BY id ASC",
            (session_id,),
        ).fetchall()
        out = []
        for r in rows:
            item = dict(r)
            if item.get("role") == "assistant" and isinstance(item.get("content"), str):
                cleaned = _strip_thinking(item["content"])
                if cleaned:
                    item["content"] = cleaned
            out.append(item)
        return jsonify(out)


@bp.delete("/api/ai/sessions/<int:session_id>/messages")
@login_required
def clear_messages(session_id):
    """清空指定對話串的歷史訊息（僅 session 擁有者或 admin 可操作；到期唯讀不可寫入）。"""
    ok_w, err_w = check_write_quota(g.user)
    if not ok_w:
        return jsonify(error=err_w, code="license_expired"), 403
    with get_db(_db()) as conn:
        sess = conn.execute(
            "SELECT id, sop_id, user_id FROM ai_sessions WHERE id = ?",
            (session_id,),
        ).fetchone()
        if not sess:
            return jsonify(error="對話串不存在"), 404
        if not _can_access_session(sess, g.user):
            return jsonify(error="無權限存取此對話"), 403
        conn.execute("DELETE FROM ai_messages WHERE session_id = ?", (session_id,))
    return jsonify(ok=True)


@bp.post("/api/ai/sessions/<int:session_id>/messages")
@login_required
def send_message(session_id):
    """傳送問題至本機 vLLM，成功後寫入 user + assistant 訊息；vLLM 不可達回 503 且不存訊息。"""
    ok_ai, err_ai = check_ai_quota(g.user)
    if not ok_ai:
        return jsonify(error=err_ai, code="ai_disabled"), 403

    with get_db(_db()) as conn:
        sess = conn.execute(
            "SELECT id, sop_id, user_id, engine, model, created_at "
            "FROM ai_sessions WHERE id = ?",
            (session_id,),
        ).fetchone()
        if not sess:
            return jsonify(error="對話串不存在"), 404
        if not _can_access_session(sess, g.user):
            return jsonify(error="無權限存取此對話"), 403
        history_rows = conn.execute(
            "SELECT role, content FROM ai_messages "
            "WHERE session_id = ? ORDER BY id DESC LIMIT ?",
            (session_id, MAX_HISTORY_MESSAGES),
        ).fetchall()

    access = sop_model.get_user_sop_access(_db(), sess["sop_id"], g.user)
    if not sop_model.can_execute_access(access):
        return jsonify(error="無權限存取此 SOP"), 403

    data = request.get_json(silent=True) or {}
    content = str(data.get("content", "")).strip()
    if not content:
        return jsonify(error="請輸入問題內容"), 400

    lang = "en" if str(data.get("lang") or "").strip().lower() == "en" else "zh"
    req_mode = "editor" if str(data.get("mode") or "").strip().lower() == "editor" else "execute"
    raw_step_id = data.get("step_id")
    focus_step_id = None
    if raw_step_id is not None and not isinstance(raw_step_id, bool):
        try:
            focus_step_id = int(raw_step_id)
        except (TypeError, ValueError):
            focus_step_id = None

    use_draft = req_mode == "editor" and sop_model.can_edit_access(access)
    source_revision = 0
    if use_draft:
        draft = sop_model.get_sop_detail(_db(), sess["sop_id"])
        if not draft:
            return jsonify(error="SOP 不存在"), 404
        system_prompt = build_sop_system_prompt(
            draft["sop"],
            draft["steps"],
            0,
            lang=lang,
            mode="editor",
            focus_step_id=focus_step_id,
        )
    else:
        pub = sop_model.get_published_sop(_db(), sess["sop_id"])
        if pub:
            source_revision = int(pub["revision"])
            system_prompt = build_sop_system_prompt(
                pub["sop"],
                pub["steps"],
                source_revision,
                lang=lang,
                mode="execute",
                focus_step_id=focus_step_id,
            )
        elif sop_model.can_edit_access(access):
            draft = sop_model.get_sop_detail(_db(), sess["sop_id"])
            if not draft:
                return jsonify(error="SOP 不存在"), 404
            system_prompt = build_sop_system_prompt(
                draft["sop"],
                draft["steps"],
                0,
                lang=lang,
                mode="editor",
                focus_step_id=focus_step_id,
            )
        else:
            return jsonify(error="SOP 尚未發佈"), 404

    messages = [{"role": "system", "content": system_prompt}]
    for r in reversed(history_rows):
        if r["role"] in ("user", "assistant") and r["content"]:
            messages.append({"role": r["role"], "content": r["content"]})
    messages.append({"role": "user", "content": content})

    try:
        reply = _call_vllm(messages)
    except Exception:
        return jsonify(error="AI 引擎暫時不可用"), 503

    with get_db(_db()) as conn:
        conn.execute(
            "INSERT INTO ai_messages (session_id, role, content) VALUES (?, 'user', ?)",
            (session_id, content),
        )
        conn.execute(
            "INSERT INTO ai_messages (session_id, role, content) VALUES (?, 'assistant', ?)",
            (session_id, reply),
        )

    return jsonify(role="assistant", content=reply, source_revision=source_revision)
