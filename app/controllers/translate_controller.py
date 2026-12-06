"""翻譯、中文潤飾與 Git 風格 AI 修訂說明控制器：
- 內建 PCB 鑽孔機與精密機械裝配雙語術語表（Glossary）
- 注入整份 SOP 標題、機型、工具、規格與前後步驟脈絡
- 支援語音草稿「AI 中文潤飾＋自動提煉警告/工具/規格」與「潤飾＋翻譯」一鍵流水線
- 「全部翻譯」同步補齊空白的 SOP 英文主標題
- 「AI 產生修訂說明」依結構化版本 Diff 自動撰寫精簡發佈摘要（類似 Git Commit Message）
"""
import json
import re
import urllib.error
import urllib.parse
import urllib.request

from flask import Blueprint, g, jsonify, request

import config
from app.controllers.sop_controller import _db
from app.decorators import check_ai_quota, check_write_quota, login_required
from app.models import sop as sop_model

bp = Blueprint("translate", __name__)

# PCB 鑽孔機與台灣精密機械裝配常用詞庫（命中內文時自動注入 Prompt，確保前後步驟譯名一致）
MECHANICAL_GLOSSARY = {
    "主軸": "spindle",
    "高速主軸": "high-speed spindle",
    "夾頭": "collet",
    "筒夾": "collet",
    "軸承": "bearing",
    "主軸軸承": "spindle bearing",
    "軸承座": "bearing housing",
    "線性滑軌": "linear guideway",
    "線軌": "linear guideway",
    "滑軌": "guideway",
    "導軌": "guideway",
    "滑塊": "runner block (carriage)",
    "滾珠螺桿": "ball screw",
    "螺帽座": "ball nut housing",
    "聯軸器": "coupling",
    "伺服馬達": "servo motor",
    "花崗岩底座": "granite base",
    "底座": "machine base",
    "床台": "machine bed",
    "立柱": "column",
    "鞍座": "saddle",
    "壓腳": "pressure foot",
    "刀庫": "tool magazine",
    "集塵罩": "dust hood",
    "氣缸": "pneumatic cylinder",
    "電磁閥": "solenoid valve",
    "調壓閥": "air pressure regulator",
    "光學尺": "linear encoder scale",
    "感測器": "sensor",
    "近接開關": "proximity sensor",
    "扭力扳手": "torque wrench",
    "內六角扳手": "hex key (Allen wrench)",
    "內六角螺絲": "socket head cap screw",
    "止付螺絲": "set screw",
    "無頭螺絲": "set screw",
    "皿頭螺絲": "countersunk screw",
    "華司": "flat washer",
    "平墊片": "flat washer",
    "彈簧華司": "spring washer",
    "彈墊": "spring washer",
    "定位銷": "dowel pin",
    "扣環": "retaining ring (circlip)",
    "O型環": "O-ring",
    "千分表": "dial indicator",
    "量錶": "dial indicator",
    "打錶": "measure with a dial indicator",
    "打量錶": "measure with a dial indicator",
    "厚薄規": "feeler gauge",
    "塞尺": "feeler gauge",
    "游標卡尺": "vernier caliper",
    "分厘卡": "micrometer",
    "牙規": "thread gauge",
    "螺絲膠": "threadlocker",
    "缺氧膠": "anaerobic threadlocker",
    "厭氧膠": "anaerobic threadlocker",
    "黃油": "lubricating grease",
    "潤滑脂": "lubricating grease",
    "去漬油": "degreaser solvent",
    "無塵布": "lint-free wipe",
    "油石": "oilstone",
    "對角鎖附": "tighten in a diagonal (cross) pattern",
    "對角鎖緊": "tighten in a diagonal (cross) pattern",
    "交叉鎖緊": "tighten in a cross pattern",
    "假固定": "snug / finger-tighten",
    "預鎖": "pre-tighten",
    "偏擺": "runout",
    "偏擺量": "runout",
    "背隙": "backlash",
    "預壓": "preload",
    "同軸度": "concentricity",
    "同心度": "concentricity",
    "垂直度": "perpendicularity",
    "平行度": "parallelism",
    "水平度": "levelness",
    "公差": "tolerance",
    "容差": "tolerance",
    "扭力": "torque",
    "孔徑": "hole diameter",
    "轉速": "rotational speed (RPM)",
}

SYSTEM_PROMPT = (
    "你是精密機械與 PCB 鑽孔機裝配 SOP 的專業繁中→英文技術文件翻譯專家。\n"
    "翻譯準則：\n"
    "1. 先在內部消化並修正原文可能出現的現場口語、語音聽寫同音字或台式機械行話（例如：1條=0.01 mm、打錶=measure with a dial indicator、止付=set screw、華司=washer），再輸出專業、道地的國際工程英文。\n"
    "2. 步驟標題（title_en）使用精練動詞原形開頭（例：Install Spindle Bearing）；步驟說明（content_en）使用國際技術文件標準祈使句（Simplified Technical English, Imperative Mood，如 Clean..., Align..., Tighten...），保留原有條列層次。\n"
    "3. 嚴格保留所有零件料號、螺絲規格（如 M4、M6）、數值、公差與單位（如 N·m, mm, μm, RPM），不可遺漏或竄改數字。\n"
    "4. 優先採用輸入 context.glossary_zh_to_en 提供的標準術語，並與 context.all_step_titles 保持整份 SOP 前後譯名一致。\n"
    "5. 若輸入含有 sop_title_zh，請一併翻譯為簡潔英文標題填入 sop_title_en。\n"
    "6. check_labels_en 陣列元素數量與順序必須與輸入 check_labels_zh 完全一致。\n"
    '僅輸出合法 JSON 物件：{"title_en": "...", "content_en": "...", "warnings_en": "...", "check_labels_en": ["..."], "sop_title_en": "..."}'
)

POLISH_SYSTEM_PROMPT = (
    "你是精密機械與 PCB 鑽孔機裝配 SOP 的資深製程工程師與技術文件編輯。\n"
    "任務：將現場語音聽寫或口語記錄的繁體中文草稿，潤飾為專業、清晰、可直接發佈的繁體中文 SOP，並自動提煉遺漏欄位。\n"
    "編輯準則：\n"
    "1. 修正語音辨識常見同音錯字與口語贅詞（例：軸成→軸承、內六腳→內六角、字具→治具、止負→止付螺絲、篇擺→偏擺、線鬼→線性滑軌、螺絲交→螺絲膠、牛頓米→N·m；若出現台式公差『X條』可寫為『0.0X mm（X條）』）。\n"
    "2. 標題（title_zh）精練為明確動作片語（例：『安裝主軸軸承並預鎖』）。\n"
    "3. 說明（content_zh）若包含多個動作，整理為清晰的『1. 2. 3.』步驟條列祈使句；若原本僅單一簡短動作則維持簡潔單句。嚴禁憑空捏造原文未提及的數值、扭力或尺寸！\n"
    "4. 欄位自動提煉：若說明中提到安全／品質禁忌（如禁止敲擊、注意排線方向、確認清潔），請提煉至 warnings_zh（同時若有既有 warnings_zh 則一併潤飾合併）；若提及使用工具（如 M4 內六角扳手、扭力扳手、千分表）請提煉至 tool；若提及明確規格／扭力／公差（如 12 N·m、偏擺 ≤ 0.01 mm）請提煉至 spec。\n"
    '僅輸出合法 JSON 物件：{"title_zh": "...", "content_zh": "...", "warnings_zh": "...", "tool": "...", "spec": "..."}'
)

RELEASE_NOTE_SYSTEM_PROMPT = (
    "你是精密機械裝配 SOP 的版本控制與變更管理（ECN / Git Release Note）工程助理。\n"
    "請根據提供的 SOP 版本差異摘要（base → target），撰寫一段精簡、專業的繁體中文修訂發佈說明（類似 Git Commit 摘要）。\n"
    "撰寫準則：\n"
    "1. 長度控制在 1～2 句話（約 25～90 字），直接描述核心變更，不加多餘客套話或項目符號。\n"
    "2. 若為初版（base_revision = 0），簡述本 SOP 建立涵蓋的裝配範圍與總步驟數。\n"
    "3. 若有修改扭力、規格、公差、安全警告、自檢項目（含新增/刪除/容差上下限/中英文名稱）或新增/刪除步驟，務必精確點出步驟名稱與關鍵數值異動。\n"
    '僅輸出合法 JSON 物件：{"note": "..."}'
)

CHECK_ITEMS_TRANSLATE_SYSTEM_PROMPT = (
    "你是精密機械與 PCB 鑽孔機裝配 SOP 的專業繁中→英文檢驗表翻譯專家。\n"
    "任務：將整張步驟自檢項目的中文名稱（label_zh）翻譯為精簡、專業、道地的國際工程英文檢驗項名稱（label_en）。\n"
    "翻譯準則：\n"
    "1. 先消化現場口語或台式機械行話（例：打錶、偏擺、止付、華司、1條=0.01 mm），再輸出簡潔英文檢驗標題（如 Hole diameter, Spindle runout, Visual inspection, Torque verification）。\n"
    "2. 參考每個項目的 type、unit、min_value、max_value 與 context.glossary_zh_to_en，確保術語精準且與整份 SOP 譯名一致。\n"
    "3. 嚴格保留所有料號、螺絲規格（如 M4、M6）、數值與單位，不可遺漏或竄改。\n"
    "4. 輸出的 check_labels_en 陣列元素數量與順序必須與輸入 check_items 完全一致。\n"
    '僅輸出合法 JSON 物件：{"check_labels_en": ["..."]}'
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


def _match_glossary(*texts: str) -> dict:
    """掃描輸入文字中出現的機械專有名詞，回傳命中的中英對照子集。"""
    joined = "\n".join(t for t in texts if t)
    if not joined:
        return {}
    return {zh: en for zh, en in MECHANICAL_GLOSSARY.items() if zh in joined}


def _build_sop_context(db_path: str, step: dict) -> tuple:
    """查詢步驟所屬 SOP 與前後步驟脈絡，回傳 (sop_dict, context_dict)。"""
    sop = sop_model.get_sop(db_path, step["sop_id"]) if step.get("sop_id") else None
    detail = sop_model.get_sop_detail(db_path, step["sop_id"]) if sop else None
    all_titles = []
    if detail and detail.get("steps"):
        for s in detail["steps"]:
            t_zh = (s.get("title_zh") or "").strip()
            t_en = (s.get("title_en") or "").strip()
            if t_zh:
                all_titles.append(f"{s['seq']}. {t_zh}" + (f" ({t_en})" if t_en else ""))

    check_texts = " ".join((ci.get("label_zh") or "") for ci in (step.get("check_items") or []))
    matched_glossary = _match_glossary(
        sop.get("title_zh") if sop else "",
        step.get("title_zh") or "",
        step.get("content_zh") or "",
        step.get("warnings_zh") or "",
        step.get("tool") or "",
        step.get("spec") or "",
        check_texts,
    )

    ctx = {
        "sop_title_zh": (sop.get("title_zh") or "") if sop else "",
        "sop_title_en": (sop.get("title_en") or "") if sop else "",
        "machine_model": (sop.get("machine_model") or "") if sop else "",
        "step_seq": step.get("seq"),
        "tool": step.get("tool") or "",
        "spec": step.get("spec") or "",
        "all_step_titles": all_titles,
        "glossary_zh_to_en": matched_glossary,
    }
    return sop, ctx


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


def _check_ai_edit_sop(sop_id: int):
    if g.user["role"] == "operator":
        return jsonify(error="需要管理員或編輯權限"), 403
    ok_w, err_w = check_write_quota(g.user)
    if not ok_w:
        return jsonify(error=err_w, code="license_expired"), 403
    ok_ai, err_ai = check_ai_quota(g.user)
    if not ok_ai:
        return jsonify(error=err_ai, code="ai_disabled"), 403
    access = sop_model.get_user_sop_access(_db(), sop_id, g.user)
    if access is None:
        return jsonify(error="SOP 不存在"), 404
    if not sop_model.can_edit_access(access):
        return jsonify(error="無權限編輯此 SOP"), 403
    return None


def _check_ai_edit_step(step_id: int):
    if g.user["role"] == "operator":
        return None, (jsonify(error="需要管理員或編輯權限"), 403)
    ok_w, err_w = check_write_quota(g.user)
    if not ok_w:
        return None, (jsonify(error=err_w, code="license_expired"), 403)
    ok_ai, err_ai = check_ai_quota(g.user)
    if not ok_ai:
        return None, (jsonify(error=err_ai, code="ai_disabled"), 403)
    step = sop_model.get_step(_db(), step_id)
    if not step:
        return None, (jsonify(error="步驟不存在"), 404)
    access = sop_model.get_user_sop_access(_db(), step["sop_id"], g.user)
    if access is None:
        return None, (jsonify(error="步驟不存在"), 404)
    if not sop_model.can_edit_access(access):
        return None, (jsonify(error="無權限編輯此步驟"), 403)
    return step, None


def translate_step_record(db_path: str, step: dict, user_id: int = None) -> dict:
    """翻譯單一步驟並寫回 DB（若 SOP 英文主標題為空且模型有回傳 sop_title_en 亦同步補齊）。"""
    title_zh = step.get("title_zh") or ""
    content_zh = step.get("content_zh") or ""
    warnings_zh = (step.get("warnings_zh") or "").strip()
    check_items = step.get("check_items") or []

    sop, ctx = _build_sop_context(db_path, step)
    need_sop_title = bool(sop and (sop.get("title_zh") or "").strip() and not (sop.get("title_en") or "").strip())

    user_obj = {
        "title_zh": title_zh,
        "content_zh": content_zh,
        "warnings_zh": warnings_zh,
        "check_labels_zh": [ci["label_zh"] for ci in check_items],
        "context": ctx,
    }
    if need_sop_title:
        user_obj["sop_title_zh"] = sop["title_zh"]

    payload = {
        "model": config.TRANSLATION_MODEL,
        "temperature": 0.1,
        "reasoning_effort": getattr(config, "TRANSLATION_REASONING_EFFORT", "low"),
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

    if warnings_zh:
        warnings_en = parsed.get("warnings_en")
        if not isinstance(warnings_en, str):
            raise ValueError("翻譯輸出缺少 warnings_en")
    else:
        warnings_en = None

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
        db_path, step["id"], title_en.strip(), content_en, warnings_en, check_updates, user_id=user_id
    )

    if need_sop_title:
        sop_title_en = parsed.get("sop_title_en")
        if isinstance(sop_title_en, str) and sop_title_en.strip():
            sop_model.update_sop(db_path, sop["id"], {"title_en": sop_title_en.strip()}, user_id=user_id)

    return sop_model.get_step(db_path, step["id"])


def polish_step_record(
    db_path: str, step: dict, overrides: dict = None, also_translate: bool = False, user_id: int = None
) -> dict:
    """以 AI 潤飾步驟中文（修正語音同音字、條列化、自動提煉空白的警告/工具/規格），可選同步翻譯。"""
    ov = overrides or {}
    title_zh = str(ov.get("title_zh", step.get("title_zh") or "")).strip()
    if not title_zh:
        raise ValueError("步驟標題不可為空")
    content_zh = str(ov.get("content_zh", step.get("content_zh") or ""))
    cur_warnings = str(ov.get("warnings_zh", step.get("warnings_zh") or "")).strip()
    cur_tool = str(ov.get("tool", step.get("tool") or "")).strip()
    cur_spec = str(ov.get("spec", step.get("spec") or "")).strip()

    sop = sop_model.get_sop(db_path, step["sop_id"]) if step.get("sop_id") else None
    user_obj = {
        "sop_title_zh": (sop.get("title_zh") or "") if sop else "",
        "machine_model": (sop.get("machine_model") or "") if sop else "",
        "step_seq": step.get("seq"),
        "title_zh": title_zh,
        "content_zh": content_zh,
        "warnings_zh": cur_warnings,
        "tool": cur_tool,
        "spec": cur_spec,
    }

    payload = {
        "model": config.TRANSLATION_MODEL,
        "temperature": 0.1,
        "reasoning_effort": getattr(config, "TRANSLATION_REASONING_EFFORT", "low"),
        "messages": [
            {"role": "system", "content": POLISH_SYSTEM_PROMPT},
            {"role": "user", "content": json.dumps(user_obj, ensure_ascii=False)},
        ],
    }

    raw_text = call_llm(payload, timeout=config.TRANSLATION_TIMEOUT)
    parsed = _extract_json_object(raw_text)
    if not isinstance(parsed, dict):
        raise ValueError("潤飾輸出非 JSON 物件")

    new_title = str(parsed.get("title_zh") or "").strip() or title_zh
    new_content = (
        str(parsed.get("content_zh")).strip()
        if isinstance(parsed.get("content_zh"), str) and parsed.get("content_zh").strip()
        else content_zh
    )
    cand_warn = str(parsed.get("warnings_zh") or "").strip()
    cand_tool = str(parsed.get("tool") or "").strip()
    cand_spec = str(parsed.get("spec") or "").strip()

    fields = {
        "title_zh": new_title,
        "content_zh": new_content,
    }
    auto_filled = []

    if cur_warnings:
        fields["warnings_zh"] = cand_warn or cur_warnings
    elif cand_warn:
        fields["warnings_zh"] = cand_warn
        auto_filled.append("warnings_zh")

    if cur_tool:
        fields["tool"] = cur_tool
    elif cand_tool:
        fields["tool"] = cand_tool
        auto_filled.append("tool")

    if cur_spec:
        fields["spec"] = cur_spec
    elif cand_spec:
        fields["spec"] = cand_spec
        auto_filled.append("spec")

    sop_model.update_step(db_path, step["id"], fields=fields, user_id=user_id)
    updated_step = sop_model.get_step(db_path, step["id"])

    translation_error = None
    if also_translate:
        try:
            updated_step = translate_step_record(db_path, updated_step, user_id=user_id)
        except Exception as e:
            translation_error = str(e)

    result = dict(updated_step)
    result["auto_filled"] = auto_filled
    if translation_error:
        result["translation_error"] = translation_error
    return result


@bp.post("/api/steps/<int:step_id>/polish")
@login_required
def polish_step(step_id):
    """AI 中文潤飾（並可選 also_translate=true 一鍵完成潤飾＋工程英文翻譯）。"""
    step, err = _check_ai_edit_step(step_id)
    if err:
        return err
    data = request.get_json(silent=True) or {}
    also_translate = bool(data.get("also_translate"))
    try:
        res = polish_step_record(
            _db(), step, overrides=data, also_translate=also_translate, user_id=g.user["id"]
        )
    except ValueError as e:
        return jsonify(error=str(e)), 400
    except Exception as e:
        return jsonify(error=f"潤飾失敗：{e}", status="pending"), 503
    return jsonify(res)


@bp.post("/api/steps/<int:step_id>/translate")
@login_required
def translate_step(step_id):
    """翻譯單一步驟（失敗回 503，英文欄位保持原樣）。"""
    step, err = _check_ai_edit_step(step_id)
    if err:
        return err
    try:
        updated = translate_step_record(_db(), step, user_id=g.user["id"])
    except Exception as e:
        return jsonify(error=f"翻譯失敗：{e}", status="pending"), 503
    return jsonify(updated)


def _clean_check_items_payload(raw_items: list) -> list:
    """驗證並正規化前端傳入的整張自檢項目表。"""
    if not isinstance(raw_items, list):
        raise ValueError("items 須為陣列")
    cleaned = []
    for raw in raw_items:
        if not isinstance(raw, dict):
            raise ValueError("自檢項目格式錯誤")
        label_zh = str(raw.get("label_zh", "")).strip()
        if not label_zh:
            raise ValueError("自檢項目中文名稱不可為空")
        item_type = raw.get("type")
        if item_type not in sop_model.VALID_CHECK_ITEM_TYPES:
            raise ValueError(f"不支援的自檢項目類型：{item_type}")
        label_en_raw = raw.get("label_en")
        label_en = None if label_en_raw is None else (str(label_en_raw).strip() or None)
        unit_raw = raw.get("unit")
        unit = None if unit_raw is None else (str(unit_raw).strip() or None)
        min_v = raw.get("min_value")
        max_v = raw.get("max_value")
        for field_name, val in (("min_value", min_v), ("max_value", max_v)):
            if val is not None and val != "":
                if isinstance(val, bool):
                    raise ValueError(f"{field_name} 須為數值")
                try:
                    float(val)
                except (TypeError, ValueError):
                    raise ValueError(f"{field_name} 須為數值")
        min_value = None if (min_v is None or min_v == "") else float(min_v)
        max_value = None if (max_v is None or max_v == "") else float(max_v)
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
    return cleaned


def translate_check_items_record(
    db_path: str, step: dict, items: list = None, user_id: int = None
) -> list:
    """使用 AI 一鍵翻譯整張自檢項目表（支援帶入未儲存的 items 一併翻譯並儲存）。"""
    if items is not None:
        target_items = _clean_check_items_payload(items)
    else:
        target_items = list(step.get("check_items") or [])

    if not target_items:
        raise ValueError("此步驟尚無自檢項目可翻譯")

    sop, ctx = _build_sop_context(db_path, step)
    check_texts = " ".join((ci.get("label_zh") or "") for ci in target_items)
    ctx["glossary_zh_to_en"] = _match_glossary(
        sop.get("title_zh") if sop else "",
        step.get("title_zh") or "",
        step.get("tool") or "",
        step.get("spec") or "",
        check_texts,
    )

    user_obj = {
        "step_title_zh": step.get("title_zh") or "",
        "step_title_en": step.get("title_en") or "",
        "check_items": [
            {
                "label_zh": ci["label_zh"],
                "type": ci.get("type") or "bool",
                "unit": ci.get("unit") or "",
                "min_value": ci.get("min_value"),
                "max_value": ci.get("max_value"),
            }
            for ci in target_items
        ],
        "context": ctx,
    }

    payload = {
        "model": config.TRANSLATION_MODEL,
        "temperature": 0.1,
        "reasoning_effort": getattr(config, "TRANSLATION_REASONING_EFFORT", "low"),
        "messages": [
            {"role": "system", "content": CHECK_ITEMS_TRANSLATE_SYSTEM_PROMPT},
            {"role": "user", "content": json.dumps(user_obj, ensure_ascii=False)},
        ],
    }

    raw_text = call_llm(payload, timeout=config.TRANSLATION_TIMEOUT)
    try:
        parsed = _extract_json_object(raw_text)
    except ValueError as e:
        raise RuntimeError(str(e)) from e
    if not isinstance(parsed, dict):
        raise RuntimeError("翻譯輸出非 JSON 物件")

    labels_en = parsed.get("check_labels_en")
    if not isinstance(labels_en, list) or len(labels_en) != len(target_items):
        raise RuntimeError("check_labels_en 長度與自檢項目不符")
    if any(not isinstance(lbl, str) or not lbl.strip() for lbl in labels_en):
        raise RuntimeError("check_labels_en 內容須為非空字串")

    if items is not None:
        for ci, lbl in zip(target_items, labels_en):
            ci["label_en"] = lbl.strip()
        return sop_model.replace_check_items(db_path, step["id"], target_items, user_id=user_id)

    check_updates = [(ci["id"], lbl.strip()) for ci, lbl in zip(target_items, labels_en)]
    sop_model.apply_step_translation(
        db_path, step["id"], None, None, None, check_updates, user_id=user_id
    )
    updated_step = sop_model.get_step(db_path, step["id"])
    return updated_step.get("check_items") or []


@bp.post("/api/steps/<int:step_id>/check-items/translate")
@login_required
def translate_check_items(step_id):
    """AI 一鍵翻譯整張自檢項目表（可帶入未儲存的 items 一併翻譯並儲存）。"""
    step, err = _check_ai_edit_step(step_id)
    if err:
        return err
    data = request.get_json(silent=True) or {}
    raw_items = data.get("items") if "items" in data else None
    try:
        saved = translate_check_items_record(
            _db(), step, items=raw_items, user_id=g.user["id"]
        )
    except ValueError as e:
        return jsonify(error=str(e)), 400
    except Exception as e:
        return jsonify(error=f"自檢表翻譯失敗：{e}", status="pending"), 503
    return jsonify(items=saved)


@bp.post("/api/sops/<int:sop_id>/translate-all")
@login_required
def translate_all(sop_id):
    """順序翻譯草稿的所有步驟（若 SOP 主檔 title_en 空白亦隨首步自動補齊；回 200 統計結果）。"""
    err = _check_ai_edit_sop(sop_id)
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
            translate_step_record(_db(), st, user_id=g.user["id"])
            translated += 1
        except Exception as e:
            failed += 1
            errors.append({"step_id": st["id"], "error": str(e)})
    latest_sop = sop_model.get_sop(_db(), sop_id)
    return jsonify(
        translated=translated,
        failed=failed,
        errors=errors,
        sop_title_en=latest_sop.get("title_en") if latest_sop else None,
    )


@bp.post("/api/sops/<int:sop_id>/ai-release-note")
@login_required
def generate_ai_release_note(sop_id):
    """依目前草稿與正式版之間的結構化 Diff，呼叫本機 vLLM 自動草擬修訂發佈說明。"""
    err = _check_ai_edit_sop(sop_id)
    if err:
        return err

    try:
        diff = sop_model.compute_sop_diff(_db(), sop_id)
    except LookupError as e:
        return jsonify(error=str(e)), 404

    base_rev = diff["base"]["revision"]
    if base_rev > 0 and not diff["has_changes"]:
        return jsonify(note="例行發佈確認（與上一版內容一致）", diff=diff)

    sop_hdr = sop_model.get_sop(_db(), sop_id) or {}
    compact_steps = []
    for s in diff["steps"]:
        if s["status"] == "unchanged":
            continue
        item = {
            "status": s["status"],
            "base_seq": s["base_seq"],
            "target_seq": s["target_seq"],
            "title_zh": s["title_zh"],
            "reordered": s["reordered"],
            "photo_changed": s["photo_changed"],
            "check_items_changed": s["check_items_changed"],
            "check_item_changes": [
                {
                    "status": cc["status"],
                    "before": (cc.get("before") or "")[:140],
                    "after": (cc.get("after") or "")[:140],
                }
                for cc in (s.get("check_item_changes") or [])[:20]
            ],
            "fields": [
                {
                    "field": fc["field"],
                    "before": (fc["before"] or "")[:120],
                    "after": (fc["after"] or "")[:120],
                }
                for fc in (s.get("field_changes") or [])
            ],
        }
        compact_steps.append(item)

    prompt_input = {
        "sop_title_zh": sop_hdr.get("title_zh") or "",
        "machine_model": sop_hdr.get("machine_model") or "",
        "base_revision": base_rev,
        "next_revision": base_rev + 1,
        "summary": diff["summary"],
        "changed_steps": compact_steps[:25],
    }

    payload = {
        "model": config.TRANSLATION_MODEL,
        "temperature": 0.2,
        "reasoning_effort": getattr(config, "TRANSLATION_REASONING_EFFORT", "low"),
        "messages": [
            {"role": "system", "content": RELEASE_NOTE_SYSTEM_PROMPT},
            {"role": "user", "content": json.dumps(prompt_input, ensure_ascii=False)},
        ],
    }
    try:
        raw_text = call_llm(payload, timeout=config.TRANSLATION_TIMEOUT)
        parsed = _extract_json_object(raw_text)
        note = str((parsed or {}).get("note") or "").strip()
        if not note:
            raise ValueError("AI 未回傳修訂說明")
    except Exception as e:
        return jsonify(error=f"AI 產生修訂說明失敗：{e}", diff=diff), 503

    return jsonify(note=note, diff=diff)


@bp.get("/api/translate/status")
@login_required
def translate_status():
    """檢查翻譯引擎連通性（3 秒 timeout；admin 與 author 可用）。"""
    if g.user["role"] == "operator":
        return jsonify(error="需要管理員或編輯權限"), 403
    return jsonify(probe_llm_models(timeout=3.0))
