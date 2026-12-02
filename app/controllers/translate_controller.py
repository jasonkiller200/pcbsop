"""翻譯管線控制器：本機 vLLM（OpenAI 相容 API）單步/整份翻譯與連線狀態檢查。"""
import json
import re
import urllib.error
import urllib.parse
import urllib.request

from flask import Blueprint, jsonify

import config
from app.controllers.sop_controller import _db, _require_admin
from app.models import sop as sop_model

bp = Blueprint("translate", __name__)

SYSTEM_PROMPT = (
    "你是繁體中文→英文技術文件翻譯。將給定的裝配 SOP 步驟內容翻譯為英文。"
    "保留零件料號、數值、單位、尺寸不翻譯。"
    '輸出 JSON：{"title_en": "...", "content_en": "...", "warnings_en": "...", "check_labels_en": ["..."]}'
)

_FENCE_RE = re.compile(r"```(?:json)?\s*([\s\S]*?)```", re.IGNORECASE)


def _strip_json_fences(text: str) -> str:
    """剝除模型輸出可能附帶的 ```json ... ``` 圍欄。"""
    raw = (text or "").strip()
    m = _FENCE_RE.search(raw)
    if m:
        return m.group(1).strip()
    return raw


def _extract_json_object(text: str):
    """從模型輸出中提取 JSON 物件（可能混有推理文字或 ``` 圍欄）。"""
    raw = _strip_json_fences(text)
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        pass
    last = raw.rfind("}")
    if last == -1:
        raise ValueError("翻譯輸出不含 JSON 物件")
    start = 0
    while True:
        start = raw.find("{", start)
        if start == -1 or start > last:
            raise ValueError("翻譯輸出不含 JSON 物件")
        try:
            return json.loads(raw[start:last + 1])
        except ValueError:
            start += 1


def call_llm(payload: dict, timeout: float = None) -> str:
    """呼叫本機 vLLM Chat Completions 端點，回傳模型輸出文字。"""
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        config.TRANSLATION_API_URL,
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    t = config.TRANSLATION_TIMEOUT if timeout is None else timeout
    with urllib.request.urlopen(req, timeout=t) as resp:
        raw = resp.read().decode("utf-8")
    data = json.loads(raw)
    return data["choices"][0]["message"]["content"]


def probe_llm_models(timeout: float = 3.0) -> dict:
    """GET 同源 /v1/models 檢查 vLLM 連通狀態（3 秒 timeout）。"""
    parts = urllib.parse.urlsplit(config.TRANSLATION_API_URL)
    if not parts.scheme or not parts.netloc:
        return {
            "ok": False,
            "url": config.TRANSLATION_API_URL,
            "model": config.TRANSLATION_MODEL,
            "detail": "無效的 TRANSLATION_API_URL",
        }
    models_url = f"{parts.scheme}://{parts.netloc}/v1/models"
    req = urllib.request.Request(models_url, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status = getattr(resp, "status", 200)
            resp.read()
        return {
            "ok": 200 <= status < 300,
            "url": config.TRANSLATION_API_URL,
            "model": config.TRANSLATION_MODEL,
        }
    except Exception as e:
        return {
            "ok": False,
            "url": config.TRANSLATION_API_URL,
            "model": config.TRANSLATION_MODEL,
            "detail": str(e),
        }


def translate_step_record(db_path: str, step: dict) -> dict:
    """翻譯單一步驟並寫回 DB，回傳更新後的步驟字典。失敗時拋出例外且不改寫 DB。"""
    title_zh = step.get("title_zh") or ""
    content_zh = step.get("content_zh") or ""
    warnings_zh = (step.get("warnings_zh") or "").strip()
    check_items = step.get("check_items") or []

    user_obj = {
        "title_zh": title_zh,
        "content_zh": content_zh,
        "warnings_zh": warnings_zh,
        "check_labels_zh": [ci["label_zh"] for ci in check_items],
    }
    payload = {
        "model": config.TRANSLATION_MODEL,
        "reasoning_effort": "low",
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": json.dumps(user_obj, ensure_ascii=False)},
        ],
    }

    raw_text = call_llm(payload, timeout=config.TRANSLATION_TIMEOUT)
    parsed = _extract_json_object(raw_text)
    if not isinstance(parsed, dict):
        raise ValueError("翻譯輸出非 JSON 物件")

    title_en = parsed.get("title_en")
    if not isinstance(title_en, str):
        raise ValueError("翻譯輸出缺少 title_en")

    if content_zh.strip():
        content_en = parsed.get("content_en")
        if not isinstance(content_en, str):
            raise ValueError("翻譯輸出缺少 content_en")
    else:
        content_en = parsed.get("content_en") if isinstance(parsed.get("content_en"), str) else None

    # warnings_zh 為空時不更動 warnings_en
    if warnings_zh:
        warnings_en = parsed.get("warnings_en")
        if not isinstance(warnings_en, str):
            raise ValueError("翻譯輸出缺少 warnings_en")
    else:
        warnings_en = None

    # check_labels_en 長度必須與自檢項目一致，否則該步視為失敗
    labels_en = parsed.get("check_labels_en")
    if check_items:
        if not isinstance(labels_en, list) or len(labels_en) != len(check_items):
            raise ValueError("check_labels_en 長度與自檢項目不符")
        if any(not isinstance(lbl, str) for lbl in labels_en):
            raise ValueError("check_labels_en 內容須為字串")
        check_updates = [(ci["id"], lbl.strip()) for ci, lbl in zip(check_items, labels_en)]
    else:
        if labels_en is not None and (not isinstance(labels_en, list) or len(labels_en) != 0):
            raise ValueError("check_labels_en 長度與自檢項目不符")
        check_updates = []

    sop_model.apply_step_translation(
        db_path, step["id"], title_en.strip(), content_en, warnings_en, check_updates
    )
    return sop_model.get_step(db_path, step["id"])


@bp.post("/api/steps/<int:step_id>/translate")
def translate_step(step_id):
    """翻譯單一步驟（失敗回 503，英文欄位保持原樣）。"""
    _, err = _require_admin()
    if err:
        return err
    step = sop_model.get_step(_db(), step_id)
    if not step:
        return jsonify(error="步驟不存在"), 404
    try:
        updated = translate_step_record(_db(), step)
    except Exception as e:
        return jsonify(error=f"翻譯失敗：{e}", status="pending"), 503
    return jsonify(updated)


@bp.post("/api/sops/<int:sop_id>/translate-all")
def translate_all(sop_id):
    """順序翻譯草稿的所有步驟（一律回 200 統計結果）。"""
    _, err = _require_admin()
    if err:
        return err
    detail = sop_model.get_sop_detail(_db(), sop_id)
    if not detail:
        return jsonify(error="SOP 不存在"), 404

    translated = 0
    failed = 0
    errors = []
    for st in detail["steps"]:
        try:
            translate_step_record(_db(), st)
            translated += 1
        except Exception as e:
            failed += 1
            errors.append({"step_id": st["id"], "error": str(e)})
    return jsonify(translated=translated, failed=failed, errors=errors)


@bp.get("/api/translate/status")
def translate_status():
    """檢查翻譯引擎連通性（3 秒 timeout）。"""
    _, err = _require_admin()
    if err:
        return err
    return jsonify(probe_llm_models(timeout=3.0))
