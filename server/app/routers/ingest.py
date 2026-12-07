# -*- coding: utf-8 -*-
"""POST /api/v1/ingest —— 批量写入（SDK 唯一入口，契约 §1.2）。

写入语义统一收敛在 services/writer.py（ingest 路由与评测 runner 共用同一实现）：
1. 先写 traces 再写 spans；同 id 用 INSERT ... ON CONFLICT(id) DO UPDATE（不用 INSERT OR REPLACE）
2. span 的 trace_id 在 traces 表不存在 → 自动建桩 trace（保证 span 不丢）
3. 写完 spans 对本批涉及的所有 trace_id 重算 total_tokens / cost_usd 回写 traces
4. cost：model 归一化后查 pricing.json，查不到 → 0，不报错；显式给数则原样存
5. 校验失败 422（pydantic 默认）；traces 与 spans 都空 → 400 {"detail": "empty batch"}
"""

from typing import Any, Literal, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from server.app.services.writer import write_batch

router = APIRouter(prefix="/api/v1", tags=["ingest"])


# ---------- 请求模型（契约 §1.2） ----------


class TraceIn(BaseModel):
    id: str
    project_id: Optional[str] = None
    session_id: Optional[str] = None
    user_query: Optional[str] = None
    output: Optional[str] = None
    status: Literal["SUCCESS", "ERROR", "TIMEOUT"] = "SUCCESS"
    latency_ms: Optional[float] = None
    created_at: Optional[str] = None


class SpanIn(BaseModel):
    id: str
    trace_id: str
    parent_id: Optional[str] = None
    name: str
    span_type: Literal["llm", "tool", "retrieval", "chain"]
    input: Any = None
    output: Any = None
    status: Literal["SUCCESS", "ERROR", "TIMEOUT"] = "SUCCESS"
    latency_ms: Optional[float] = None
    model: Optional[str] = None
    prompt_tokens: int = 0
    completion_tokens: int = 0
    cost_usd: Optional[float] = None
    start_time: Optional[str] = None
    end_time: Optional[str] = None


class BatchIngestRequest(BaseModel):
    project_id: Optional[str] = None  # 作为 traces[].project_id 的缺省值
    traces: list[TraceIn] = []
    spans: list[SpanIn] = []


# ---------- 接口 ----------


@router.post("/ingest")
async def ingest(batch: BatchIngestRequest):
    # 契约 §1.2 第 5 条：traces 与 spans 都为空 → 400
    if not batch.traces and not batch.spans:
        raise HTTPException(status_code=400, detail="empty batch")

    # 写入语义（含桩 trace / 重算汇总 / 计价）全部在 writer.write_batch，
    # 与评测 runner 的内部写入共用同一实现（阶段二施工方案 §3）。
    result = await write_batch(
        traces=[t.model_dump() for t in batch.traces],
        spans=[s.model_dump() for s in batch.spans],
        project_id=batch.project_id or "default",
    )

    return {"ok": True, "traces": result["traces"], "spans": result["spans"]}
