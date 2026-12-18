"""SQLite 短命連線管理、Schema 建立與版本遷移。

每筆操作使用獨立連線（context manager），操作完即關閉 —— 同 moto 模式，
適合 waitress 多執行緒環境，不需長命連線池。
"""
import os
import sqlite3
from contextlib import contextmanager

SCHEMA_VERSION = 4

SCHEMA_TABLES = (
    "meta",
    "users",
    "email_verifications",
    "sops",
    "sop_permissions",
    "sop_revisions",
    "sop_steps",
    "sop_check_items",
    "work_orders",
    "work_order_steps",
    "work_order_check_values",
    "ai_sessions",
    "ai_messages",
    "sync_mutations",
)

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT
);

-- 使用者（admin / author / operator；含註冊審核狀態與線下付費授權配額）
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT,
  email TEXT,
  email_verified INTEGER NOT NULL DEFAULT 0,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'operator',
  status TEXT NOT NULL DEFAULT 'active',
  org_name TEXT,
  contact_info TEXT,
  preferred_lang TEXT NOT NULL DEFAULT 'zh',
  expires_at TEXT,
  max_sops INTEGER,
  ai_enabled INTEGER NOT NULL DEFAULT 1,
  billing_note TEXT,
  created_at TEXT NOT NULL
);

-- 信箱驗證與忘記密碼單次驗證碼（僅存雜湊值、10 分鐘效期、最多嘗試 5 次）
CREATE TABLE IF NOT EXISTS email_verifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  purpose TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_email_verif_user ON email_verifications(user_id, purpose, created_at);

-- SOP 主檔（預設私有：owner_id + sop_permissions 控制可見與共同編輯）
CREATE TABLE IF NOT EXISTS sops (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title_zh TEXT NOT NULL,
  title_en TEXT,
  machine_model TEXT,
  owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  is_public INTEGER NOT NULL DEFAULT 0,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  current_revision INTEGER NOT NULL DEFAULT 0,
  draft_revision_id INTEGER REFERENCES sop_revisions(id),
  status TEXT NOT NULL DEFAULT 'draft',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- SOP 授權關聯表（access_level: 'execute' 唯讀執行 | 'edit' 共同編輯）
CREATE TABLE IF NOT EXISTS sop_permissions (
  sop_id INTEGER NOT NULL REFERENCES sops(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  access_level TEXT NOT NULL DEFAULT 'execute',
  granted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (sop_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_sop_permissions_user ON sop_permissions(user_id);

-- SOP 修訂快照（步驟資料以修訂為單位存整份快照）
CREATE TABLE IF NOT EXISTS sop_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sop_id INTEGER NOT NULL REFERENCES sops(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  note TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE(sop_id, revision)
);

-- 步驟（屬某修訂；step_uid 跨修訂追蹤同一步驟供類 Git Diff 比對）
CREATE TABLE IF NOT EXISTS sop_steps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sop_id INTEGER NOT NULL REFERENCES sops(id) ON DELETE CASCADE,
  revision_id INTEGER NOT NULL REFERENCES sop_revisions(id) ON DELETE CASCADE,
  step_uid TEXT,
  seq INTEGER NOT NULL,
  title_zh TEXT NOT NULL,
  title_en TEXT,
  content_zh TEXT,
  content_en TEXT,
  warnings_zh TEXT,
  warnings_en TEXT,
  tool TEXT,
  spec TEXT,
  photo_names TEXT,
  duration_min INTEGER,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  client_uuid TEXT UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sop_steps_revision ON sop_steps(revision_id, seq);

-- 每步的自檢項目定義（type: bool / number / text / photo）
CREATE TABLE IF NOT EXISTS sop_check_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  step_id INTEGER NOT NULL REFERENCES sop_steps(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  label_zh TEXT NOT NULL,
  label_en TEXT,
  type TEXT NOT NULL DEFAULT 'bool',
  unit TEXT,
  min_value REAL,
  max_value REAL,
  required INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_sop_check_items_step ON sop_check_items(step_id, seq);

-- 裝配工單（執行時鎖定 SOP 修訂版）
CREATE TABLE IF NOT EXISTS work_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sop_id INTEGER NOT NULL REFERENCES sops(id) ON DELETE CASCADE,
  revision_id INTEGER NOT NULL REFERENCES sop_revisions(id),
  unit_serial TEXT,
  operator_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'in_progress',
  started_at TEXT NOT NULL,
  finished_at TEXT,
  note TEXT
);
CREATE INDEX IF NOT EXISTS idx_work_orders_sop ON work_orders(sop_id, status);

-- 工單逐步核對（client_uuid 供離線同步冪等去重）
CREATE TABLE IF NOT EXISTS work_order_steps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  work_order_id INTEGER NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  step_id INTEGER NOT NULL REFERENCES sop_steps(id),
  status TEXT NOT NULL DEFAULT 'pending',
  checked_at TEXT,
  photo_names TEXT,
  client_uuid TEXT UNIQUE,
  UNIQUE(work_order_id, step_id)
);
CREATE INDEX IF NOT EXISTS idx_work_order_steps_wo ON work_order_steps(work_order_id, step_id);

-- 自檢值（number 超容差自動 passed=0）
CREATE TABLE IF NOT EXISTS work_order_check_values (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  work_order_step_id INTEGER NOT NULL REFERENCES work_order_steps(id) ON DELETE CASCADE,
  check_item_id INTEGER NOT NULL REFERENCES sop_check_items(id),
  value_text TEXT,
  photo_name TEXT,
  passed INTEGER
);
CREATE INDEX IF NOT EXISTS idx_wocv_step ON work_order_check_values(work_order_step_id);

-- AI 助手對話（M4 啟用；結構同 moto）
CREATE TABLE IF NOT EXISTS ai_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sop_id INTEGER NOT NULL REFERENCES sops(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  engine TEXT,
  model TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_sessions_sop ON ai_sessions(sop_id);

CREATE TABLE IF NOT EXISTS ai_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES ai_sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT,
  attachments TEXT
);

-- 離線同步：已執行的 client_uuid（冪等去重，同 moto sync_mutations）
CREATE TABLE IF NOT EXISTS sync_mutations (
  client_uuid TEXT PRIMARY KEY,
  payload TEXT,
  applied_at TEXT NOT NULL
);
"""


@contextmanager
def get_db(db_path: str, immediate: bool = False):
    """短命 SQLite 連線：進入時開啟，離開時 commit（異常時 rollback）並關閉。"""
    conn = sqlite3.connect(
        db_path,
        timeout=30.0,
        isolation_level="IMMEDIATE" if immediate else "",
    )
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout = 30000")
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def _current_version(conn: sqlite3.Connection) -> int:
    row = conn.execute("SELECT value FROM meta WHERE key = 'schema_version'").fetchone()
    return int(row["value"]) if row else 0


def _ensure_column(conn: sqlite3.Connection, table: str, col: str, ddl_tail: str) -> None:
    cols = {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}
    if col not in cols:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {col} {ddl_tail}")


def _migrate(conn: sqlite3.Connection, from_version: int) -> None:
    """版本遷移：舊庫升級到 SCHEMA_VERSION（新庫由 SCHEMA 直接建立）。"""
    if from_version < 2:
        _ensure_column(conn, "sops", "draft_revision_id", "INTEGER REFERENCES sop_revisions(id)")

    if from_version < 3:
        # users 擴充：審核狀態、組織、聯絡資訊、授權到期日、SOP 配額、AI 開關、收費備註
        _ensure_column(conn, "users", "status", "TEXT NOT NULL DEFAULT 'active'")
        _ensure_column(conn, "users", "org_name", "TEXT")
        _ensure_column(conn, "users", "contact_info", "TEXT")
        _ensure_column(conn, "users", "expires_at", "TEXT")
        _ensure_column(conn, "users", "max_sops", "INTEGER")
        _ensure_column(conn, "users", "ai_enabled", "INTEGER NOT NULL DEFAULT 1")
        _ensure_column(conn, "users", "billing_note", "TEXT")

        # sops 擴充：建立者、全站公開旗標、最後修改人
        _ensure_column(conn, "sops", "owner_id", "INTEGER REFERENCES users(id)")
        _ensure_column(conn, "sops", "is_public", "INTEGER NOT NULL DEFAULT 0")
        _ensure_column(conn, "sops", "updated_by", "INTEGER REFERENCES users(id)")

        # sop_steps 擴充：跨修訂追蹤 UID 與最後修改人
        _ensure_column(conn, "sop_steps", "step_uid", "TEXT")
        _ensure_column(conn, "sop_steps", "updated_by", "INTEGER REFERENCES users(id)")

        # 舊 SOP 預設歸屬第一位 admin，舊步驟補齊穩定 step_uid
        admin_row = conn.execute(
            "SELECT id FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1"
        ).fetchone()
        if admin_row:
            conn.execute(
                "UPDATE sops SET owner_id = ? WHERE owner_id IS NULL", (admin_row["id"],)
            )
        conn.execute(
            "UPDATE sop_steps SET step_uid = 'legacy-' || sop_id || '-' || seq WHERE step_uid IS NULL"
        )

    if from_version < 4:
        _ensure_column(conn, "users", "email", "TEXT")
        _ensure_column(conn, "users", "email_verified", "INTEGER NOT NULL DEFAULT 0")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_users_email ON users(email)")


def init_db(db_path: str) -> None:
    """建表 + 版本遷移（啟動時呼叫；idempotent）。"""
    parent = os.path.dirname(db_path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    with get_db(db_path) as conn:
        if db_path != ":memory:":
            conn.execute("PRAGMA journal_mode = WAL")
            conn.execute("PRAGMA synchronous = NORMAL")
        conn.executescript(SCHEMA)
        version = _current_version(conn)
        if version < SCHEMA_VERSION:
            _migrate(conn, version)
            conn.execute(
                "INSERT OR REPLACE INTO meta (key, value) VALUES ('schema_version', ?)",
                (str(SCHEMA_VERSION),),
            )
        # 補齊常用查詢索引（idempotent）
        conn.execute("CREATE INDEX IF NOT EXISTS idx_sops_owner ON sops(owner_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_sop_steps_sop ON sop_steps(sop_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_work_orders_op_status ON work_orders(operator_id, status)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_ai_sessions_sop_user ON ai_sessions(sop_id, user_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_ai_messages_session ON ai_messages(session_id, id)")
        try:
            conn.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower "
                "ON users(LOWER(email)) WHERE email IS NOT NULL"
            )
        except sqlite3.IntegrityError:
            pass
