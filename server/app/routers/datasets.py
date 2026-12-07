# -*- coding: utf-8 -*-
"""数据集与用例管理（施工方案 §2.1 / §2.2 / §2.3，契约 §7.1）：

- POST   /api/v1/datasets                              新建数据集
- GET    /api/v1/datasets?project_id=                  列表（含 item_count / bucket_counts）
- DELETE /api/v1/datasets/{id}                         级联删 items（不删历史 traces）
- GET    /api/v1/datasets/{id}/items?bucket=&limit=&offset=   用例分页列表
- POST   /api/v1/datasets/{id}/items                   新增单条用例
- DELETE /api/v1/datasets/{id}/items/{item_id}         删除单条
- POST   /api/v1/datasets/{id}/items/import            批量导入（items 数组或 JSONL 文本）
- POST   /api/v1/traces/{trace_id}/to-dataset-item     看诊台一键转用例（飞轮核心）
"""

import json
import uuid
from typing import Optional

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from server.app import db
from server.app.services.runner import item_row_to_dict

router = APIRouter(prefix="/api/v1", tags=["datasets"])


# ---------- 请求 / 响应模型（契约 §2.1–§2.3、§7.1） ----------


class DatasetCreate(BaseModel):
    project_id: str = "default"
    name: str = Field(min_length=1)
    description: Optional[str] = None


class DatasetOut(BaseModel):
    id: str
    project_id: str
    name: str
    description: Optional[str] = None
    item_count: int = 0
    bucket_counts: dict = {}
    created_at: str


class DatasetItemIn(BaseModel):
    bucket: str = Field(min_length=1)
    input: str
    expected_tools: Optional[list[str]] = None
    expected_behavior: Optional[str] = None
    metadata: Optional[dict] = None


class DatasetItemOut(BaseModel):
    id: str
    dataset_id: str
    bucket: str
    input: str
    expected_tools: list[str] = []
    expected_behavior: Optional[str] = None
    metadata: Optional[dict] = None


class ItemsImportRequest(BaseModel):
    # 两种输入二选一：JSON 数组 或 JSONL 文本（# 开头为注释行，契约 §7.1）
    items: Optional[list[dict]] = None
    jsonl: Optional[str] = None


class TraceToItemRequest(BaseModel):
    dataset_id: str
    bucket: str = Field(min_length=1)
    expected_tools: Optional[list[str]] = None  # null → 从 trace 的 tool/retrieval span 自动提取
    expected_behavior: Optional[str] = None     # 默认 "normal_answer"
    note: Optional[str] = None                  # 写入 metadata.note


class DatasetItemListOut(BaseModel):
    items: list[DatasetItemOut]
    total: int
    limit: int
    offset: int


# ---------- 小工具 ----------


def _now() -> str:
    return db.now_iso_utc()


def _item_out(row) -> DatasetItemOut:
    d = item_row_to_dict(row)
    return DatasetItemOut(
        id=d["id"], dataset_id=row["dataset_id"], bucket=d["bucket"], input=d["input"],
        expected_tools=d["expected_tools"], expected_behavior=d["expected_behavior"],
        metadata=d["metadata"],
    )


async def _get_dataset(conn, dataset_id: str):
    async with conn.execute("SELECT * FROM datasets WHERE id = ?", (dataset_id,)) as cur:
        return await cur.fetchone()


async def _get_trace(conn, trace_id: str):
    async with conn.execute("SELECT * FROM traces WHERE id = ?", (trace_id,)) as cur:
        return await cur.fetchone()


def _validate_raw_item(raw) -> tuple[Optional[dict], Optional[str]]:
    """导入时的逐条校验：格式错误只跳过该条（契约 §7.1），不整批失败。"""
    if not isinstance(raw, dict):
        return None, "条目不是 JSON 对象"
    bucket = raw.get("bucket")
    input_v = raw.get("input")
    if not isinstance(bucket, str) or not bucket.strip():
        return None, "bucket 必须是非空字符串"
    if not isinstance(input_v, str):
        return None, "input 必须是字符串"
    expected_tools = raw.get("expected_tools")
    if expected_tools is None:
        expected_tools = []
    if not isinstance(expected_tools, list) or not all(isinstance(t, str) for t in expected_tools):
        return None, "expected_tools 必须是字符串数组"
    metadata = raw.get("metadata")
    if metadata is not None and not isinstance(metadata, dict):
        return None, "metadata 必须是对象"
    return {
        "bucket": bucket.strip(),
        "input": input_v,
        "expected_tools": expected_tools,
        "expected_behavior": raw.get("expected_behavior"),
        "metadata": metadata,
    }, None


INSERT_ITEM_SQL = """
INSERT INTO dataset_items (id, dataset_id, bucket, input, expected_tools,
                           expected_behavior, metadata)
VALUES (?, ?, ?, ?, ?, ?, ?)
"""


def _item_params(dataset_id: str, item_id: str, valid: dict) -> tuple:
    return (
        item_id, dataset_id, valid["bucket"], valid["input"],
        json.dumps(valid["expected_tools"], ensure_ascii=False),
        valid["expected_behavior"],
        json.dumps(valid["metadata"], ensure_ascii=False) if valid["metadata"] is not None else None,
    )


# ---------- 数据集 CRUD ----------


@router.post("/datasets", response_model=DatasetOut)
async def create_dataset(body: DatasetCreate):
    ds_id = uuid.uuid4().hex
    created_at = _now()
    conn = db.get_conn()
    async with db.write_lock:
        try:
            await conn.execute(
                "INSERT INTO datasets (id, project_id, name, description, created_at) "
                "VALUES (?, ?, ?, ?, ?)",
                (ds_id, body.project_id or "default", body.name, body.description, created_at),
            )
            await conn.commit()
        except BaseException:
            await conn.rollback()
            raise
    return DatasetOut(id=ds_id, project_id=body.project_id or "default", name=body.name,
                      description=body.description, item_count=0, bucket_counts={},
                      created_at=created_at)


@router.get("/datasets", response_model=list[DatasetOut])
async def list_datasets(project_id: Optional[str] = None):
    conn = db.get_conn()
    where = "WHERE project_id = ?" if project_id else ""
    params = [project_id] if project_id else []
    async with conn.execute(
        f"SELECT * FROM datasets {where} ORDER BY created_at DESC, id DESC", params,
    ) as cur:
        rows = await cur.fetchall()
    async with conn.execute(
        "SELECT dataset_id, bucket, COUNT(*) AS c FROM dataset_items GROUP BY dataset_id, bucket",
    ) as cur:
        counts = await cur.fetchall()

    by_ds: dict[str, dict] = {}
    for r in counts:
        b = by_ds.setdefault(r["dataset_id"], {})
        b[r["bucket"]] = b.get(r["bucket"], 0) + r["c"]

    out = []
    for row in rows:
        buckets = by_ds.get(row["id"], {})
        out.append(DatasetOut(
            id=row["id"], project_id=row["project_id"], name=row["name"],
            description=row["description"],
            item_count=sum(buckets.values()), bucket_counts=buckets,
            created_at=row["created_at"],
        ))
    return out


@router.delete("/datasets/{dataset_id}")
async def delete_dataset(dataset_id: str):
    """级联删除 dataset_items（不删历史 traces，契约 §2.1）。"""
    conn = db.get_conn()
    async with db.write_lock:
        try:
            if await _get_dataset(conn, dataset_id) is None:
                raise HTTPException(status_code=404, detail="dataset not found")
            async with conn.execute(
                "SELECT COUNT(*) AS c FROM dataset_items WHERE dataset_id = ?", (dataset_id,),
            ) as cur:
                deleted_items = (await cur.fetchone())["c"]
            await conn.execute("DELETE FROM dataset_items WHERE dataset_id = ?", (dataset_id,))
            await conn.execute("DELETE FROM datasets WHERE id = ?", (dataset_id,))
            await conn.commit()
        except BaseException:
            await conn.rollback()
            raise
    return {"ok": True, "deleted_items": deleted_items}


# ---------- 用例管理 ----------


@router.get("/datasets/{dataset_id}/items", response_model=DatasetItemListOut)
async def list_items(
    dataset_id: str,
    bucket: Optional[str] = None,
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
):
    conn = db.get_conn()
    if await _get_dataset(conn, dataset_id) is None:
        raise HTTPException(status_code=404, detail="dataset not found")
    where = "WHERE dataset_id = ?"
    params: list = [dataset_id]
    if bucket:
        where += " AND bucket = ?"
        params.append(bucket)
    async with conn.execute(
        f"SELECT COUNT(*) AS c FROM dataset_items {where}", params,
    ) as cur:
        total = (await cur.fetchone())["c"]
    async with conn.execute(
        f"SELECT * FROM dataset_items {where} ORDER BY rowid LIMIT ? OFFSET ?",
        [*params, limit, offset],
    ) as cur:
        rows = await cur.fetchall()
    return DatasetItemListOut(items=[_item_out(r) for r in rows],
                              total=total, limit=limit, offset=offset)


@router.post("/datasets/{dataset_id}/items", response_model=DatasetItemOut)
async def create_item(dataset_id: str, body: DatasetItemIn):
    conn = db.get_conn()
    item_id = uuid.uuid4().hex
    valid = {
        "bucket": body.bucket.strip(), "input": body.input,
        "expected_tools": body.expected_tools or [],
        "expected_behavior": body.expected_behavior,
        "metadata": body.metadata,
    }
    async with db.write_lock:
        try:
            if await _get_dataset(conn, dataset_id) is None:
                raise HTTPException(status_code=404, detail="dataset not found")
            await conn.execute(INSERT_ITEM_SQL, _item_params(dataset_id, item_id, valid))
            await conn.commit()
        except BaseException:
            await conn.rollback()
            raise
    async with conn.execute("SELECT * FROM dataset_items WHERE id = ?", (item_id,)) as cur:
        row = await cur.fetchone()
    return _item_out(row)


@router.delete("/datasets/{dataset_id}/items/{item_id}")
async def delete_item(dataset_id: str, item_id: str):
    conn = db.get_conn()
    async with db.write_lock:
        try:
            async with conn.execute(
                "DELETE FROM dataset_items WHERE id = ? AND dataset_id = ?",
                (item_id, dataset_id),
            ) as cur:
                deleted = cur.rowcount
            await conn.commit()
        except BaseException:
            await conn.rollback()
            raise
    if not deleted:
        raise HTTPException(status_code=404, detail="item not found")
    return {"ok": True}


@router.post("/datasets/{dataset_id}/items/import")
async def import_items(dataset_id: str, body: ItemsImportRequest):
    """批量导入（契约 §7.1）：items 数组或 JSONL 文本，# 开头为注释行。

    单条格式错误只跳过该条并写进 errors（不整批失败）；
    skipped = 未写入条数（注释/空行/格式错误都算），imported + skipped = 总条数。
    """
    if body.items is not None and body.jsonl is not None:
        raise HTTPException(status_code=400, detail="items 与 jsonl 只能提供一个")
    if body.items is None and body.jsonl is None:
        raise HTTPException(status_code=400, detail="items 与 jsonl 至少提供一个")

    entries: list[dict] = []  # {"raw": 原始条目或 None, "note": 定位说明或 None}
    if body.items is not None:
        entries = [{"raw": raw, "note": None} for raw in body.items]
    else:
        for lineno, line in enumerate(body.jsonl.splitlines(), start=1):
            text = line.strip()
            if not text or text.startswith("#"):
                entries.append({"raw": None, "note": None})  # 注释/空行：计入 skipped，不进 errors
                continue
            try:
                raw = json.loads(text)
            except ValueError as exc:
                entries.append({"raw": None,
                                "note": f"第 {lineno} 行：JSON 解析失败（{exc}）"})
                continue
            entries.append({"raw": raw, "note": f"第 {lineno} 行"})

    valid_items: list[dict] = []
    errors: list[str] = []
    skipped = 0
    for entry in entries:
        if entry["raw"] is None:
            skipped += 1  # 注释/空行或 JSON 解析失败
            if entry["note"]:
                errors.append(entry["note"])
            continue
        valid, error = _validate_raw_item(entry["raw"])
        if error:
            skipped += 1
            errors.append(f"{entry['note']}：{error}" if entry["note"] else error)
        else:
            valid_items.append(valid)

    imported = 0
    conn = db.get_conn()
    async with db.write_lock:
        try:
            if await _get_dataset(conn, dataset_id) is None:
                raise HTTPException(status_code=404, detail="dataset not found")
            for valid in valid_items:
                await conn.execute(INSERT_ITEM_SQL,
                                   _item_params(dataset_id, uuid.uuid4().hex, valid))
                imported += 1
            await conn.commit()
        except BaseException:
            await conn.rollback()
            raise
    return {"ok": True, "imported": imported, "skipped": skipped, "errors": errors}


# ---------- Trace 一键转用例（施工方案 §2.3） ----------


@router.post("/traces/{trace_id}/to-dataset-item", response_model=DatasetItemOut)
async def trace_to_dataset_item(trace_id: str, body: TraceToItemRequest):
    conn = db.get_conn()
    async with conn.execute("SELECT * FROM traces WHERE id = ?", (trace_id,)) as cur:
        trace = await cur.fetchone()
    if trace is None:
        raise HTTPException(status_code=404, detail="trace not found")
    async with db.write_lock:
        try:
            if await _get_dataset(conn, body.dataset_id) is None:
                raise HTTPException(status_code=404, detail="dataset not found")

            # expected_tools 未指定 → 从该 trace 的 tool/retrieval span 按时间提取（去重保序）
            expected_tools = body.expected_tools
            if expected_tools is None:
                async with conn.execute(
                    """SELECT name FROM spans
                       WHERE trace_id = ? AND span_type IN ('tool', 'retrieval')
                       ORDER BY (start_time IS NULL), start_time, rowid""",
                    (trace_id,),
                ) as cur:
                    names = [r["name"] for r in await cur.fetchall()]
                seen: set[str] = set()
                expected_tools = [n for n in names if not (n in seen or seen.add(n))]

            metadata: dict = {"source_trace_id": trace_id}
            if body.note:
                metadata["note"] = body.note
            valid = {
                "bucket": body.bucket.strip(),
                "input": trace["user_query"] or trace["output"] or "",
                "expected_tools": expected_tools,
                "expected_behavior": body.expected_behavior or "normal_answer",
                "metadata": metadata,
            }
            item_id = uuid.uuid4().hex
            await conn.execute(INSERT_ITEM_SQL, _item_params(body.dataset_id, item_id, valid))
            await conn.commit()
        except BaseException:
            await conn.rollback()
            raise
    async with conn.execute("SELECT * FROM dataset_items WHERE id = ?", (item_id,)) as cur:
        row = await cur.fetchone()
    return _item_out(row)
