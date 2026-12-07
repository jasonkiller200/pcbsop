"""REST API 根端點（M0：health；M1–M4 逐步掛載各 domain blueprint）。"""
import json
import time

from flask import Blueprint, jsonify, request

bp = Blueprint("api", __name__)

DEBUG_LOG = "/tmp/capture_debug.jsonl"


@bp.get("/api/health")
def health():
    return jsonify(ok=True)


@bp.post("/api/debug-capture")
def debug_capture():
    """Temporary debugging endpoint (mobile phone album photo preview investigation); delete together with the frontend instrumentation code after diagnosis is complete."""
    try:
        data = request.get_json(silent=True) or {}
        with open(DEBUG_LOG, "a", encoding="utf-8") as f:
            f.write(json.dumps({**data, "ts": time.time()}, ensure_ascii=False) + "\n")
        return jsonify(ok=True)
    except Exception as e:
        return jsonify(ok=False, error=str(e)), 500