# -*- coding: utf-8 -*-
"""批量写入服务（契约 §1.2 写入语义的唯一实现）。

供两个调用方共用：
- routers/ingest.py   POST /api/v1/ingest（外部 SDK 上报入口）
- services/runner.py  mock / openai Target 的内部写入（阶段二 §3.1、契约 §7.4）

写入逻辑原样从 ingest 路由体抽出（阶段二施工方案 §3），路由接口行为不变：
1. 先写 traces 再写 spans；同 id 用 INSERT ... ON CONFLICT(id) DO UPDATE（不用 INSERT OR REPLACE）
2. span 的 trace_id 在 traces 表不存在 → 自动建桩 trace（保证 span 不丢）
3. 写完 spans 对本批涉及的所有 trace_id 重算 total_tokens / cost_usd 回写 traces
4. cost：model 归一化后查 pricing.json，查不到 → 0，不报错；显式给数则原样存

调用方负责空批次校验（ingest 的 400 语义留在路由层）。
"""

import json
from datetime import datetime, timezone
from typing import Any, Optional

from server.app import db, pricing

TRACE_UPSERT_SQL = """
INSERT INTO traces (id, project_id, session_id, user_query, output, status,
                    latency_ms, created_at, total_tokens, cost_usd)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0.0)
ON CONFLICT(id) DO UPDATE SET
    project_id = excluded.project_id,
    session_id = excluded.session_id,
    user_query = excluded.user_query,
    output = excluded.output,
    status = excluded.status,
    latency_ms = excluded.latency_ms,
    created_at = excluded.created_at
"""

# 桩 trace：user_query 为 NULL、status SUCCESS（契约 §1.2 第 2 条）
STUB_INSERT_SQL = """
INSERT INTO traces (id, project_id, session_id, user_query, output, status,
                    latency_ms, total_tokens, cost_usd, created_at)
VALUES (?, ?, NULL, NULL, NULL, 'SUCCESS', NULL, 0, 0.0, ?)
ON CONFLICT(id) DO NOTHING
"""

SPAN_UPSERT_SQL = """
INSERT INTO spans (id, trace_id, parent_id, name, span_type, input, output, status,
                   latency_ms, model, prompt_tokens, completion_tokens, cost_usd,
                   start_time, end_time)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET
    trace_id = excluded.trace_id,
    parent_id = excluded.parent_id,
    name = excluded.name,
    span_type = excluded.span_type,
    input = excluded.input,
    output = excluded.output,
    status = excluded.status,
    latency_ms = excluded.latency_ms,
    model = excluded.model,
    prompt_tokens = excluded.prompt_tokens,
    completion_tokens = excluded.completion_tokens,
    cost_usd = excluded.cost_usd,
    start_time = excluded.start_time,
    end_time = excluded.end_time
"""

# 契约 §1.2 第 3 条：对本批涉及的 trace_id 重算汇总（从 spans 表聚合，保证与库内一致）
RECOMPUTE_SQL_TEMPLATE = """
UPDATE traces SET
    total_tokens = (SELECT COALESCE(SUM(COALESCE(prompt_tokens, 0) + COALESCE(completion_tokens, 0)), 0)
                    FROM spans WHERE spans.trace_id = traces.id),
    cost_usd = (SELECT COALESCE(SUM(cost_usd), 0.0)
                FROM spans WHERE spans.trace_id = traces.id)
WHERE id IN ({placeholders})
"""


# ---------- 小工具 ----------


def now_iso() -> str:
    """服务端当前 UTC 时间（ISO 8601）。"""
    return datetime.now(timezone.utc).isoformat()


def norm_time(value: Optional[str]) -> Optional[str]:
    """时间统一转成 ISO 8601 UTC 存库（保证按 created_at 排序稳定）；解析失败原样入库，不猜。"""
    if not value:
        return None
    dt = None
    for text in (value, value.replace("Z", "+00:00")):
        try:
            dt = datetime.fromisoformat(text)
            break
        except ValueError:
            continue
    if dt is None:
        return value
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).isoformat()


def _json_str(value: Any) -> Optional[str]:
    """任意 JSON 值 → JSON 字符串存库（None 原样为 NULL）。"""
    if value is None:
        return None
    return json.dumps(value, ensure_ascii=False)


# ---------- 写入主流程 ----------


async def write_batch(traces: list[dict], spans: list[dict],
                      project_id: str = "default") -> dict:
    """写入一个批次并提交（契约 §1.2 语义 1–4）。

    traces / spans 为普通 dict 列表，字段名与契约 TraceIn / SpanIn 一致；
    project_id 作为缺省顶层项目（trace 自带 project_id 时优先）。
    返回 {"traces": 条数(含桩), "spans": 条数}，供 ingest 路由原样回给 SDK。
    整个批次在 write_lock 内一个事务完成；任何异常（含任务取消）先回滚再上抛。
    """
    conn = db.get_conn()
    stub_count = 0
    async with db.write_lock:  # 单连接 + 写锁串行化
        try:
            # 语义 1（前半）：先写 traces，upsert
            batch_trace_ids: set[str] = set()
            for t in traces:
                pid = t.get("project_id") or project_id or "default"
                created_at = norm_time(t.get("created_at")) or now_iso()
                await conn.execute(
                    TRACE_UPSERT_SQL,
                    (t.get("id"), pid, t.get("session_id"), t.get("user_query"),
                     t.get("output"), t.get("status") or "SUCCESS",
                     t.get("latency_ms"), created_at),
                )
                batch_trace_ids.add(t.get("id"))

            # 语义 2：span 引用的 trace_id 不存在 → 建桩 trace
            span_trace_ids: list[str] = []
            seen: set[str] = set()
            for s in spans:
                tid = s.get("trace_id")
                if tid and tid not in seen:
                    seen.add(tid)
                    span_trace_ids.append(tid)
            for trace_id in span_trace_ids:
                if trace_id in batch_trace_ids:
                    continue
                async with conn.execute("SELECT 1 FROM traces WHERE id = ?", (trace_id,)) as cur:
                    row = await cur.fetchone()
                if row is None:
                    await conn.execute(
                        STUB_INSERT_SQL,
                        (trace_id, project_id or "default", now_iso()),
                    )
                    stub_count += 1

            # 语义 1（后半）+ 4：写 spans（upsert）；cost 缺省时按单价表算，显式给数原样存
            for s in spans:
                cost = s.get("cost_usd")
                if cost is None:
                    cost = pricing.calc_cost(s.get("model"),
                                             s.get("prompt_tokens") or 0,
                                             s.get("completion_tokens") or 0)
                await conn.execute(
                    SPAN_UPSERT_SQL,
                    (s.get("id"), s.get("trace_id"), s.get("parent_id"), s.get("name"),
                     s.get("span_type"), _json_str(s.get("input")), _json_str(s.get("output")),
                     s.get("status") or "SUCCESS", s.get("latency_ms"),
                     s.get("model"), s.get("prompt_tokens") or 0,
                     s.get("completion_tokens") or 0, cost,
                     norm_time(s.get("start_time")), norm_time(s.get("end_time"))),
                )

            # 语义 3：对本批涉及的全部 trace_id（batch traces ∪ span 引用）重算并回写
            involved = sorted(batch_trace_ids | set(span_trace_ids))
            if involved:
                placeholders = ",".join("?" for _ in involved)
                await conn.execute(RECOMPUTE_SQL_TEMPLATE.format(placeholders=placeholders),
                                   involved)

            await conn.commit()
        except BaseException:
            # 用 BaseException：asyncio 任务被取消（CancelledError 不继承 Exception）时也要回滚，
            # 不给单连接留下悬挂事务（runner 的单题超时用 wait_for 取消内部协程）。
            await conn.rollback()
            raise

    return {"traces": len(traces) + stub_count, "spans": len(spans)}
