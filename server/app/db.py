# -*- coding: utf-8 -*-
"""数据库层（契约 §5、实施计划第二节）。

第一版策略（按任务要求）：
- 单连接 aiosqlite，不做连接池；写事务用 asyncio.Lock 串行化
- 启动时 PRAGMA journal_mode=WAL、PRAGMA synchronous=NORMAL；不开 PRAGMA foreign_keys
- 7 张表 + 2 个索引全部建上（阶段一只用 projects / traces / spans 三张）
- 库路径：环境变量 AGENTLENS_DB_PATH 优先，默认 server/data/agentlens.db（相对仓库根目录），启动自动建目录
"""

import asyncio
import os
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path

import aiosqlite

# 仓库根目录（server/app/db.py 向上三级）
REPO_ROOT = Path(__file__).resolve().parents[2]


def _resolve_db_path() -> str:
    """相对路径一律相对仓库根目录解析，不受启动时 cwd 影响。"""
    raw = os.environ.get("AGENTLENS_DB_PATH") or "server/data/agentlens.db"
    path = Path(raw)
    if not path.is_absolute():
        path = REPO_ROOT / path
    return str(path)


DB_PATH: str = _resolve_db_path()

# 全局唯一连接；写入（含 ingest 事务）用这把锁串行化
_conn: "aiosqlite.Connection | None" = None
write_lock = asyncio.Lock()

# 建表 SQL：照 docs/PLAN-AgentLens完整实施计划.md 第二节原样（7 张表全建）
SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS traces (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    session_id TEXT,
    user_query TEXT,
    output TEXT,
    status TEXT DEFAULT 'SUCCESS',
    latency_ms INTEGER,
    total_tokens INTEGER DEFAULT 0,
    cost_usd REAL DEFAULT 0.0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS spans (
    id TEXT PRIMARY KEY,
    trace_id TEXT NOT NULL,
    parent_id TEXT,
    name TEXT NOT NULL,
    span_type TEXT NOT NULL,
    input TEXT,
    output TEXT,
    status TEXT DEFAULT 'SUCCESS',
    latency_ms INTEGER,
    model TEXT,
    prompt_tokens INTEGER DEFAULT 0,
    completion_tokens INTEGER DEFAULT 0,
    cost_usd REAL DEFAULT 0.0,
    start_time TIMESTAMP,
    end_time TIMESTAMP,
    FOREIGN KEY(trace_id) REFERENCES traces(id)
);

CREATE INDEX IF NOT EXISTS idx_traces_proj ON traces(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_spans_trace ON spans(trace_id);

CREATE TABLE IF NOT EXISTS datasets (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS dataset_items (
    id TEXT PRIMARY KEY,
    dataset_id TEXT NOT NULL,
    bucket TEXT NOT NULL,
    input TEXT NOT NULL,
    expected_tools TEXT,
    expected_behavior TEXT,
    metadata TEXT
);

CREATE TABLE IF NOT EXISTS experiments (
    id TEXT PRIMARY KEY,
    dataset_id TEXT NOT NULL,
    name TEXT NOT NULL,
    status TEXT DEFAULT 'RUNNING',
    total_count INTEGER DEFAULT 0,
    passed_count INTEGER DEFAULT 0,
    metrics_summary TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS experiment_runs (
    id TEXT PRIMARY KEY,
    experiment_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    trace_id TEXT,
    status TEXT,
    actual_tools TEXT,
    actual_output TEXT,
    score REAL,
    failure_reason TEXT,
    eval_details TEXT
);
"""


# 附加索引（施工方案 §1）
EVAL_INDEX_SQL = [
    "CREATE INDEX IF NOT EXISTS idx_dataset_items_ds ON dataset_items(dataset_id, bucket)",
    "CREATE INDEX IF NOT EXISTS idx_experiments_ds ON experiments(dataset_id, created_at DESC)",
    "CREATE INDEX IF NOT EXISTS idx_exp_runs_exp ON experiment_runs(experiment_id)",
]

# 幂等迁移清单（施工方案 §1）：PRAGMA table_info 查缺列再 ALTER TABLE。
# error 列不在方案 §1 清单里，但契约 §7.2 ExperimentOut.error 需要它（失败原因 / 启动恢复说明），一并补上。
EVAL_COLUMNS = {
    "experiments": [
        ("project_id", "TEXT DEFAULT 'default'"),
        ("config_json", "TEXT"),
        ("completed_count", "INTEGER DEFAULT 0"),
        ("finished_at", "TIMESTAMP"),
        ("error", "TEXT"),
    ],
    "experiment_runs": [
        ("latency_ms", "REAL"),
        ("total_tokens", "INTEGER DEFAULT 0"),
        ("cost_usd", "REAL DEFAULT 0.0"),
    ],
}


def get_conn() -> aiosqlite.Connection:
    """取当前连接；lifespan 未运行时显式报错，避免静默空指针。"""
    if _conn is None:
        raise RuntimeError("数据库连接未初始化：应用 lifespan 未运行？")
    return _conn


async def _ensure_eval_columns(conn: aiosqlite.Connection) -> None:
    """阶段二幂等迁移（施工方案 §1）：缺列补列（PRAGMA table_info → ALTER TABLE）、补索引、
    并把上次异常退出遗留的 RUNNING 实验标 FAILED（避免僵尸进度条）。可重复执行。"""
    for table, columns in EVAL_COLUMNS.items():
        async with conn.execute(f"PRAGMA table_info({table})") as cur:
            rows = await cur.fetchall()
        existing = {r["name"] for r in rows}
        for col, decl in columns:
            if col not in existing:
                await conn.execute(f"ALTER TABLE {table} ADD COLUMN {col} {decl}")
    for sql in EVAL_INDEX_SQL:
        await conn.execute(sql)
    # 启动恢复规则：遗留 RUNNING → FAILED（带原因写入 error）
    await conn.execute(
        "UPDATE experiments SET status = 'FAILED', error = '服务重启导致实验中断', "
        "finished_at = COALESCE(finished_at, ?) WHERE status = 'RUNNING'",
        (now_iso_utc(),),
    )


def now_iso_utc() -> str:
    """当前 UTC ISO 8601（迁移层小工具，避免反向依赖 services）。"""
    return datetime.now(timezone.utc).isoformat()


@asynccontextmanager
async def lifespan(_app):
    """FastAPI lifespan：建目录 → 开库 → PRAGMA → 建表 → 服务 → 关库。"""
    global _conn, write_lock
    write_lock = asyncio.Lock()
    Path(DB_PATH).parent.mkdir(parents=True, exist_ok=True)  # 启动自动建目录（契约 §1.6）
    conn = await aiosqlite.connect(DB_PATH)
    conn.row_factory = aiosqlite.Row
    await conn.execute("PRAGMA journal_mode=WAL")
    await conn.execute("PRAGMA synchronous=NORMAL")
    # 注意：按契约 §1.2 第 1 条，不开 PRAGMA foreign_keys
    await conn.executescript(SCHEMA_SQL)
    await _ensure_eval_columns(conn)  # 阶段二幂等迁移 + 遗留 RUNNING 恢复（施工方案 §1）
    await conn.commit()
    _conn = conn
    try:
        yield
    finally:
        _conn = None
        await conn.close()
