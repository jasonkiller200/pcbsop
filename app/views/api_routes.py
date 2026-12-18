"""REST API 根端點（M0：health；M1–M4 逐步掛載各 domain blueprint）。"""
from flask import Blueprint, jsonify

bp = Blueprint("api", __name__)


@bp.get("/api/health")
def health():
    return jsonify(ok=True)
