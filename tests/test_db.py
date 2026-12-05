"""資料模型：init_db 建表與版本。"""
import sqlite3

from app.models.database import SCHEMA_TABLES, SCHEMA_VERSION, init_db


def test_init_creates_all_tables(tmp_path):
    db = str(tmp_path / "t.db")
    init_db(db)
    conn = sqlite3.connect(db)
    try:
        tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    finally:
        conn.close()
    assert set(SCHEMA_TABLES) <= tables


def test_schema_version_recorded(tmp_path):
    db = str(tmp_path / "t.db")
    init_db(db)
    conn = sqlite3.connect(db)
    try:
        v = conn.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()[0]
    finally:
        conn.close()
    assert v == str(SCHEMA_VERSION)


def test_init_idempotent(tmp_path):
    db = str(tmp_path / "t.db")
    init_db(db)
    init_db(db)  # 第二次不應拋錯
    conn = sqlite3.connect(db)
    try:
        v = conn.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()[0]
    finally:
        conn.close()
    assert v == str(SCHEMA_VERSION)


def test_migration_v1_to_v2_adds_draft_revision_id(tmp_path):
    """v1 舊庫（sops 無 draft_revision_id）→ init_db 遷移到 v2。"""
    db = str(tmp_path / "old.db")
    conn = sqlite3.connect(db)
    conn.executescript(
        """
        CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE sops (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          title_zh TEXT NOT NULL,
          title_en TEXT,
          machine_model TEXT,
          current_revision INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'draft',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO meta (key, value) VALUES ('schema_version', '1');
        """
    )
    conn.close()

    init_db(db)

    conn = sqlite3.connect(db)
    try:
        cols = {r[1] for r in conn.execute("PRAGMA table_info(sops)")}
        v = conn.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()[0]
    finally:
        conn.close()
    assert "draft_revision_id" in cols
    assert "owner_id" in cols
    assert v == str(SCHEMA_VERSION)