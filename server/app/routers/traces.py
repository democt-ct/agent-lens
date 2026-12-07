# -*- coding: utf-8 -*-
"""查询侧路由（契约 §1.3 / §1.4 / §1.5，阶段二 §0.1 补 DELETE）：

- GET /api/v1/traces            分页列表（project_id / status / q 筛选，created_at 倒序）
- GET /api/v1/traces/{id}       详情 + 嵌套 Span 树
- DELETE /api/v1/traces/{id}    删除 trace（先删 spans 再删 traces，write_lock 内）
- GET /api/v1/projects          项目聚合（projects 表 ∪ traces 表）
"""

import json
from typing import Optional

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from server.app import db

router = APIRouter(prefix="/api/v1", tags=["traces"])


# ---------- 响应模型（契约 §1.3 / §1.4 / §1.5） ----------


class TraceOut(BaseModel):
    id: str
    project_id: str
    session_id: Optional[str] = None
    user_query: Optional[str] = None
    output: Optional[str] = None
    status: str
    latency_ms: Optional[float] = None
    total_tokens: int = 0
    cost_usd: float = 0.0
    created_at: str
    span_count: int = 0


class SpanOut(BaseModel):
    id: str
    trace_id: str
    parent_id: Optional[str] = None
    name: str
    span_type: str
    input: object = None   # 解析后的 JSON 值；解析失败给原字符串
    output: object = None
    status: str
    latency_ms: Optional[float] = None
    model: Optional[str] = None
    prompt_tokens: int = 0
    completion_tokens: int = 0
    cost_usd: float = 0.0
    start_time: Optional[str] = None
    end_time: Optional[str] = None
    children: list["SpanOut"] = []


class TraceListOut(BaseModel):
    items: list[TraceOut]
    total: int
    limit: int
    offset: int


class TraceDetailOut(BaseModel):
    trace: TraceOut
    spans: list[SpanOut]


class ProjectOut(BaseModel):
    id: str
    name: str
    trace_count: int


# ---------- 小工具 ----------


def _parse_json(value):
    """入库时 input/output 存的是 JSON 字符串；取出时解析，失败给原字符串（契约 §1.4）。"""
    if value is None:
        return None
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return value


def _trace_out(row) -> TraceOut:
    return TraceOut(
        id=row["id"],
        project_id=row["project_id"],
        session_id=row["session_id"],
        user_query=row["user_query"],
        output=row["output"],
        status=row["status"],
        latency_ms=row["latency_ms"],
        total_tokens=row["total_tokens"] or 0,
        cost_usd=row["cost_usd"] or 0.0,
        created_at=row["created_at"],
        span_count=row["span_count"],
    )


def _sort_key(n: SpanOut):
    """按 start_time 升序（缺时间的排后面，再按 id 保证稳定）。"""
    return (n.start_time is None, n.start_time or "", n.id)


# ---------- 接口 ----------


@router.get("/traces", response_model=TraceListOut)
async def list_traces(
    project_id: Optional[str] = None,
    status: Optional[str] = None,
    q: Optional[str] = None,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
):
    conds: list[str] = []
    params: list = []
    if project_id:
        conds.append("t.project_id = ?")
        params.append(project_id)
    if status:
        conds.append("t.status = ?")
        params.append(status)
    if q:
        # q 模糊匹配 user_query / output / id（契约 §1.3）
        conds.append("(t.user_query LIKE ? OR t.output LIKE ? OR t.id LIKE ?)")
        like = f"%{q}%"
        params.extend([like, like, like])
    where = ("WHERE " + " AND ".join(conds)) if conds else ""

    conn = db.get_conn()
    async with conn.execute(f"SELECT COUNT(*) AS c FROM traces t {where}", params) as cur:
        total = (await cur.fetchone())["c"]

    sql = f"""
        SELECT t.*,
               (SELECT COUNT(*) FROM spans s WHERE s.trace_id = t.id) AS span_count
        FROM traces t {where}
        ORDER BY t.created_at DESC, t.id DESC
        LIMIT ? OFFSET ?
    """
    async with conn.execute(sql, [*params, limit, offset]) as cur:
        rows = await cur.fetchall()

    return TraceListOut(
        items=[_trace_out(r) for r in rows],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get("/traces/{trace_id}", response_model=TraceDetailOut)
async def trace_detail(trace_id: str):
    conn = db.get_conn()
    async with conn.execute(
        """SELECT t.*,
                  (SELECT COUNT(*) FROM spans s WHERE s.trace_id = t.id) AS span_count
           FROM traces t WHERE t.id = ?""",
        (trace_id,),
    ) as cur:
        trow = await cur.fetchone()
    if trow is None:
        raise HTTPException(status_code=404, detail="trace not found")

    async with conn.execute("SELECT * FROM spans WHERE trace_id = ?", (trace_id,)) as cur:
        rows = await cur.fetchall()

    nodes: dict[str, SpanOut] = {}
    for r in rows:
        nodes[r["id"]] = SpanOut(
            id=r["id"],
            trace_id=r["trace_id"],
            parent_id=r["parent_id"],
            name=r["name"],
            span_type=r["span_type"],
            input=_parse_json(r["input"]),
            output=_parse_json(r["output"]),
            status=r["status"],
            latency_ms=r["latency_ms"],
            model=r["model"],
            prompt_tokens=r["prompt_tokens"] or 0,
            completion_tokens=r["completion_tokens"] or 0,
            cost_usd=r["cost_usd"] or 0.0,
            start_time=r["start_time"],
            end_time=r["end_time"],
            children=[],
        )

    # 组装树：parent_id 为空或指向不存在的节点 → 根（契约 §1.4）
    child_ids: set[str] = set()
    for node in nodes.values():
        parent = nodes.get(node.parent_id) if node.parent_id else None
        if parent is not None:
            parent.children.append(node)
            child_ids.add(node.id)
    roots = [n for n in nodes.values() if n.id not in child_ids]
    if not roots and nodes:
        # 防御：脏数据成环时全部视为根，避免详情页空白
        roots = list(nodes.values())

    for n in nodes.values():
        n.children.sort(key=_sort_key)
    roots.sort(key=_sort_key)

    return TraceDetailOut(trace=_trace_out(trow), spans=roots)


@router.delete("/traces/{trace_id}")
async def delete_trace(trace_id: str):
    """删除 trace（施工方案 §0.1）：write_lock 内先删 spans 再删 traces。

    不存在返回 404 {"detail": "trace not found"}；
    成功 200 {"ok": true, "deleted_spans": N}。
    """
    conn = db.get_conn()
    async with db.write_lock:
        async with conn.execute("SELECT 1 FROM traces WHERE id = ?", (trace_id,)) as cur:
            row = await cur.fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="trace not found")
        async with conn.execute("DELETE FROM spans WHERE trace_id = ?", (trace_id,)) as cur:
            deleted_spans = cur.rowcount
        await conn.execute("DELETE FROM traces WHERE id = ?", (trace_id,))
        await conn.commit()
    return {"ok": True, "deleted_spans": deleted_spans}


@router.get("/projects", response_model=list[ProjectOut])
async def list_projects():
    """项目聚合：projects 表登记的 + traces 表里出现过的（后者 name = id，契约 §1.5）。"""
    conn = db.get_conn()
    async with conn.execute("SELECT id, name FROM projects") as cur:
        proj_rows = await cur.fetchall()
    async with conn.execute(
        "SELECT project_id, COUNT(*) AS c FROM traces GROUP BY project_id"
    ) as cur:
        trace_rows = await cur.fetchall()

    result: dict[str, ProjectOut] = {}
    for r in trace_rows:  # traces 聚合出来的项目（projects 表可能没登记）
        result[r["project_id"]] = ProjectOut(id=r["project_id"], name=r["project_id"], trace_count=r["c"])
    for r in proj_rows:  # projects 表登记的：用表里的 name；没有 trace 也要出现
        if r["id"] in result:
            result[r["id"]].name = r["name"]
        else:
            result[r["id"]] = ProjectOut(id=r["id"], name=r["name"], trace_count=0)
    return sorted(result.values(), key=lambda p: p.id)
