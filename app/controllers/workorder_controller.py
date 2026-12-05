"""裝配工單控制器（M3：已發佈 SOP 檢視、開工單、門控核對、結案、CSV 匯出；含多人授權與到期唯讀檢查）。"""
from flask import Blueprint, Response, g, jsonify, request

import config
from app.decorators import check_write_quota, login_required
from app.models import sop as sop_model
from app.models import workorder as wo_model

bp = Blueprint("workorders", __name__)


def _db() -> str:
    return config.DB_PATH


def _can_access_wo(wo_summary: dict, user_row) -> bool:
    return user_row["role"] == "admin" or wo_summary["operator_id"] == user_row["id"]


@bp.get("/api/sops/<int:sop_id>/published")
@login_required
def get_published_sop(sop_id):
    """取得已發佈 SOP 最新修訂（需具檢視/執行權限；未發佈或無權限回 404）。"""
    access = sop_model.get_user_sop_access(_db(), sop_id, g.user)
    if access is None or not sop_model.can_execute_access(access):
        return jsonify(error="SOP 不存在或尚未發佈"), 404
    data = sop_model.get_published_sop(_db(), sop_id)
    if not data:
        return jsonify(error="SOP 不存在或尚未發佈"), 404
    data["sop"]["my_access"] = access
    return jsonify(data)


@bp.post("/api/work-orders")
@login_required
def create_work_order():
    """開立工單：{sop_id, unit_serial}，鎖定目前發佈修訂版（需未過期且具執行權限）。"""
    ok_q, err_q = check_write_quota(g.user)
    if not ok_q:
        return jsonify(error=err_q, code="license_expired"), 403

    data = request.get_json(silent=True) or {}
    sop_id = data.get("sop_id")
    if isinstance(sop_id, bool) or not isinstance(sop_id, int):
        try:
            sop_id = int(sop_id)
        except (TypeError, ValueError):
            return jsonify(error="請指定有效的 sop_id"), 400

    access = sop_model.get_user_sop_access(_db(), sop_id, g.user)
    if access is None:
        return jsonify(error="SOP 不存在"), 404
    if not sop_model.can_execute_access(access):
        sop_hdr = sop_model.get_sop(_db(), sop_id)
        if sop_hdr and int(sop_hdr.get("current_revision") or 0) <= 0 and g.user["role"] == "operator":
            return jsonify(error="SOP 尚未發佈"), 400
        return jsonify(error="無權限執行此 SOP"), 403

    unit_serial = data.get("unit_serial")
    detail, code, err = wo_model.create_work_order(_db(), sop_id, g.user["id"], unit_serial)
    if err:
        return jsonify(error=err), code
    return jsonify(detail), code


@bp.get("/api/work-orders")
@login_required
def list_work_orders():
    """工單清單（非 admin 只看自己的工單，admin 看全部；支援 ?status= 篩選）。"""
    status = request.args.get("status", "").strip() or None
    if status and status not in wo_model.VALID_WO_STATUSES:
        return jsonify(error="無效的工單狀態篩選"), 400
    operator_id = None if g.user["role"] == "admin" else g.user["id"]
    if g.user["role"] == "admin" and request.args.get("operator_id"):
        try:
            operator_id = int(request.args.get("operator_id"))
        except ValueError:
            return jsonify(error="無效的 operator_id"), 400
    return jsonify(wo_model.list_work_orders(_db(), operator_id=operator_id, status=status))


@bp.get("/api/work-orders/<int:wo_id>")
@login_required
def get_work_order(wo_id):
    """取得工單全量（逐步狀態 + 自檢值 + 照片）；僅工單擁有者或 admin 可存取（過期帳號仍可唯讀檢視）。"""
    owner = wo_model.get_work_order_owner(_db(), wo_id)
    if not owner:
        return jsonify(error="工單不存在"), 404
    if not _can_access_wo(owner, g.user):
        return jsonify(error="無權限存取此工單"), 403
    return jsonify(wo_model.get_work_order_detail(_db(), wo_id))


@bp.post("/api/work-orders/<int:wo_id>/steps/<int:step_id>/check")
@login_required
def check_step(wo_id, step_id):
    """核對工單步驟（純 JSON：values / photos base64 / client_uuid）。"""
    ok_q, err_q = check_write_quota(g.user)
    if not ok_q:
        return jsonify(error=err_q, code="license_expired"), 403

    owner = wo_model.get_work_order_owner(_db(), wo_id)
    if not owner:
        return jsonify(error="工單不存在"), 404
    if not _can_access_wo(owner, g.user):
        return jsonify(error="無權限操作此工單"), 403

    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        data = {}
    values = data.get("values") or []
    photos = data.get("photos") or []
    client_uuid = data.get("client_uuid")

    result, code, err = wo_model.check_step(
        _db(),
        wo_id,
        step_id,
        values=values,
        photos=photos,
        client_uuid=client_uuid,
        media_dir=config.MEDIA_DIR,
    )
    if err:
        return jsonify(error=err), code
    return jsonify(result), code


@bp.post("/api/work-orders/<int:wo_id>/complete")
@login_required
def complete_work_order(wo_id):
    """工單結案：{result: 'passed'|'failed', note}。"""
    ok_q, err_q = check_write_quota(g.user)
    if not ok_q:
        return jsonify(error=err_q, code="license_expired"), 403

    owner = wo_model.get_work_order_owner(_db(), wo_id)
    if not owner:
        return jsonify(error="工單不存在"), 404
    if not _can_access_wo(owner, g.user):
        return jsonify(error="無權限操作此工單"), 403

    data = request.get_json(silent=True) or {}
    result = str(data.get("result", "")).strip()
    note = data.get("note")

    detail, code, err = wo_model.complete_work_order(_db(), wo_id, result, note)
    if err:
        return jsonify(error=err), code
    return jsonify(detail), code


@bp.get("/api/work-orders/<int:wo_id>/export.csv")
@login_required
def export_work_order_csv(wo_id):
    """匯出工單 CSV（UTF-8 帶 BOM；過期唯讀帳號仍允許匯出保存）。"""
    owner = wo_model.get_work_order_owner(_db(), wo_id)
    if not owner:
        return jsonify(error="工單不存在"), 404
    if not _can_access_wo(owner, g.user):
        return jsonify(error="無權限存取此工單"), 403

    detail = wo_model.get_work_order_detail(_db(), wo_id)
    csv_bytes = wo_model.build_work_order_csv(detail)
    return Response(
        csv_bytes,
        status=200,
        mimetype="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="workorder_{wo_id}.csv"',
        },
    )
