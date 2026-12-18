"""Flask Application Factory。"""
from datetime import timedelta
import os
from flask import Flask, jsonify, request

import config
from .models.database import init_db
from .models.user import seed_admin
from .views.page_routes import bp as page_bp
from .views.api_routes import bp as api_bp
from .controllers.auth_controller import bp as auth_bp
from .controllers.sop_controller import bp as sops_bp
from .controllers.translate_controller import bp as translate_bp
from .controllers.user_controller import bp as users_bp
from .controllers.workorder_controller import bp as workorders_bp
from .controllers.ai_controller import bp as ai_bp
from .controllers.backup_controller import bp as backup_bp


def _load_or_create_secret_key() -> str:
    """Flask session 簽章金鑰：固定於 .secret_key（首次啟動產生），重啟後 session 仍有效。"""
    path = config.SECRET_FILE
    if os.path.exists(path):
        with open(path, "r", encoding="utf-8") as f:
            key = f.read().strip()
            if key:
                return key
    key = os.urandom(32).hex()
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(key)
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass
    return key


def create_app() -> Flask:
    app = Flask(__name__)
    app.secret_key = _load_or_create_secret_key()
    # 長效 Session Cookie（30 天），避免 Android/iOS PWA 關閉重開後登入態遺失導致離線同步 401
    app.config["PERMANENT_SESSION_LIFETIME"] = timedelta(days=30)
    app.config["SESSION_COOKIE_HTTPONLY"] = True
    app.config["SESSION_COOKIE_SAMESITE"] = "Lax"
    if os.environ.get("PCB_SOP_COOKIE_SECURE", "").lower() in ("1", "true", "yes"):
        app.config["SESSION_COOKIE_SECURE"] = True
    app.config["MAX_CONTENT_LENGTH"] = 32 * 1024 * 1024  # 32 MB 上傳上限

    os.makedirs(config.MEDIA_DIR, exist_ok=True)
    os.makedirs(config.BACKUP_DIR, exist_ok=True)
    init_db(config.DB_PATH)
    seed_admin(config.DB_PATH, config.DEFAULT_ADMIN_USERNAME, config.DEFAULT_ADMIN_PASSWORD)

    @app.errorhandler(404)
    def _api_404(err):
        if request.path.startswith("/api/"):
            return jsonify(error="找不到請求的資源"), 404
        return err

    @app.errorhandler(405)
    def _api_405(err):
        if request.path.startswith("/api/"):
            return jsonify(error="不支援的 HTTP 方法"), 405
        return err

    @app.errorhandler(413)
    def _api_413(err):
        if request.path.startswith("/api/"):
            return jsonify(error="上傳檔案超過大小上限（32 MB）"), 413
        return err

    app.register_blueprint(page_bp)
    app.register_blueprint(api_bp)
    app.register_blueprint(auth_bp)
    app.register_blueprint(sops_bp)
    app.register_blueprint(translate_bp)
    app.register_blueprint(users_bp)
    app.register_blueprint(workorders_bp)
    app.register_blueprint(ai_bp)
    app.register_blueprint(backup_bp)
    return app