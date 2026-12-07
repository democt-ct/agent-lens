# -*- coding: utf-8 -*-
"""评测实验与 A/B 对比（施工方案 §2.4 / §4，契约 §7.2）：

- POST   /api/v1/experiments                       创建并后台起跑批（asyncio.create_task）
- GET    /api/v1/experiments?dataset_id=&project_id=  实验列表
- GET    /api/v1/experiments/compare?exp_a=&exp_b=  A/B 竞技场（路由先于 /{id} 声明）
- GET    /api/v1/experiments/{id}                  详情（元信息 + metrics_summary + runs[]）
- POST   /api/v1/experiments/{id}/cancel           设置取消标记，中止未开始的队列项
- DELETE /api/v1/experiments/{id}                  删除实验及 runs
"""

import asyncio
import json
import uuid
from typing import Literal, Optional

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from server.app import db
from server.app.services import root_cause, runner

router = APIRouter(prefix="/api/v1", tags=["experiments"])


# ---------- 请求 / 响应模型（契约 §2.4 / §4 / §7.2） ----------


class TargetConfig(BaseModel):
    type: Literal["mock", "http", "openai"]
    # http
    url: Optional[str] = None
    method: str = "POST"
    headers: Optional[dict[str, str]] = None
    body_template: Optional[dict] = None      # 支持 "{{input}}" 占位符
    output_path: Optional[str] = None         # 响应 JSON 里最终回答的 dot-path
    # openai
    base_url: Optional[str] = None
    api_key: Optional[str] = None
    model: Optional[str] = None
    system_prompt: Optional[str] = None
    # mock
    mock_profile: Optional[
        Literal["good", "over_retrieve", "hallucinate", "sandbox_recover", "sandbox_break"]
    ] = None


class ToolMatchConfig(BaseModel):
    enabled: bool = True
    mode: Literal["strict", "subset", "auto_by_bucket"] = "auto_by_bucket"


class StepBudgetConfig(BaseModel):
    enabled: bool = True
    default_max_steps: int = Field(default=6, ge=1)
    detect_loop: bool = True


class HallucinationConfig(BaseModel):
    enabled: bool = True


class DeterministicAssertConfig(BaseModel):
    enabled: bool = True


class SelfCorrectionConfig(BaseModel):
    enabled: bool = True
    max_repair_steps: int = Field(default=3, ge=0)


class LLMJudgeConfig(BaseModel):
    enabled: bool = False                     # 默认关（按需开启消耗额度）
    base_url: Optional[str] = None            # 缺省读 env AGENTLENS_JUDGE_BASE_URL
    api_key: Optional[str] = None             # 缺省读 env AGENTLENS_JUDGE_API_KEY
    model: Optional[str] = None               # 缺省读 env AGENTLENS_JUDGE_MODEL
    pass_threshold: float = Field(default=4.0, ge=1.0, le=5.0)


class EvaluatorConfig(BaseModel):
    tool_match: ToolMatchConfig = ToolMatchConfig()
    step_budget: StepBudgetConfig = StepBudgetConfig()
    hallucination: HallucinationConfig = HallucinationConfig()
    deterministic_assert: DeterministicAssertConfig = DeterministicAssertConfig()
    self_correction: SelfCorrectionConfig = SelfCorrectionConfig()
    llm_judge: LLMJudgeConfig = LLMJudgeConfig()


class ExperimentCreate(BaseModel):
    dataset_id: str
    name: str = Field(min_length=1)
    tag: Optional[str] = None
    concurrency: int = Field(default=3, ge=1, le=10)
    timeout_sec: float = Field(default=120, gt=0)
    target: TargetConfig
    evaluators: EvaluatorConfig = EvaluatorConfig()


class ExperimentOut(BaseModel):
    id: str
    dataset_id: str
    project_id: str
    name: str
    tag: Optional[str] = None
    status: str                                # RUNNING / COMPLETED / FAILED / CANCELED
    total_count: int = 0
    completed_count: int = 0
    passed_count: int = 0
    metrics_summary: Optional[dict] = None
    config: dict
    created_at: str
    finished_at: Optional[str] = None
    error: Optional[str] = None


class ExperimentRunOut(BaseModel):
    id: str
    experiment_id: str
    item_id: str
    bucket: str
    input: str
    trace_id: Optional[str] = None
    status: str                                # PASS / FAIL / TIMEOUT / ERROR
    score: float = 0.0
    actual_tools: list[str] = []
    actual_output: Optional[str] = None
    failure_reason: Optional[str] = None
    eval_details: dict = {}
    latency_ms: Optional[float] = None
    total_tokens: int = 0
    cost_usd: float = 0.0


class ExperimentDetailOut(ExperimentOut):
    runs: list[ExperimentRunOut] = []


class CompareSide(BaseModel):
    id: str
    name: str
    metrics: dict
    created_at: str


class CompareDelta(BaseModel):
    pass_rate: float
    avg_score: float
    avg_steps: float
    p95_latency_ms: float
    total_cost_usd: float
    hallucination_rate: float


class BucketCompare(BaseModel):
    bucket: str
    total: int
    pass_rate_a: float
    pass_rate_b: float
    delta_pass_rate: float
    avg_steps_a: float
    avg_steps_b: float


class CompareItem(BaseModel):
    item_id: str
    bucket: str
    input: str
    expected_tools: list[str]
    change_type: Literal["REGRESSION", "IMPROVED", "BOTH_FAIL", "BOTH_PASS"]
    run_a: Optional[ExperimentRunOut] = None
    run_b: Optional[ExperimentRunOut] = None
    tool_diff: dict                            # {"only_in_a": [...], "only_in_b": [...]}


class ExperimentCompareOut(BaseModel):
    dataset_id: str
    exp_a: CompareSide
    exp_b: CompareSide
    delta: CompareDelta
    bucket_compare: list[BucketCompare]
    summary_counts: dict
    items: list[CompareItem]
    regression_gate: dict = Field(default_factory=dict)


class CompareAlertIn(BaseModel):
    exp_a: str
    exp_b: str
    webhook_url: Optional[str] = None
    thresholds: Optional[dict[str, float]] = None


# ---------- 小工具 ----------

# change_type 排序：REGRESSION → BOTH_FAIL → IMPROVED → BOTH_PASS（施工方案 §4.1）
_CHANGE_RANK = {"REGRESSION": 0, "BOTH_FAIL": 1, "IMPROVED": 2, "BOTH_PASS": 3}


def _safe_loads(value, fallback):
    if value is None:
        return fallback
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return fallback


def _experiment_out(row) -> ExperimentOut:
    config = _safe_loads(row["config_json"], {})
    return ExperimentOut(
        id=row["id"],
        dataset_id=row["dataset_id"],
        project_id=row["project_id"] or "default",
        name=row["name"],
        tag=config.get("tag"),
        status=row["status"],
        total_count=row["total_count"] or 0,
        completed_count=row["completed_count"] or 0,
        passed_count=row["passed_count"] or 0,
        metrics_summary=_safe_loads(row["metrics_summary"], None),
        config={
            "target": config.get("target"),
            "evaluators": config.get("evaluators"),
            "concurrency": config.get("concurrency"),
            "timeout_sec": config.get("timeout_sec"),
        },
        created_at=row["created_at"],
        finished_at=row["finished_at"],
        error=row["error"],
    )


def _run_out(d: dict) -> ExperimentRunOut:
    return ExperimentRunOut(
        id=d["id"], experiment_id=d["experiment_id"], item_id=d["item_id"],
        bucket=d.get("bucket") or "", input=d.get("input") or "",
        trace_id=d.get("trace_id"), status=d["status"],
        score=d.get("score") or 0.0,
        actual_tools=d.get("actual_tools") or [],
        actual_output=d.get("actual_output"),
        failure_reason=d.get("failure_reason"),
        eval_details=d.get("eval_details") or {},
        latency_ms=d.get("latency_ms"),
        total_tokens=d.get("total_tokens") or 0,
        cost_usd=d.get("cost_usd") or 0.0,
    )


async def _get_experiment_or_404(experiment_id: str):
    row = await runner.load_experiment_row(experiment_id)
    if row is None:
        raise HTTPException(status_code=404, detail="experiment not found")
    return row


# ---------- 实验管理 ----------


@router.post("/experiments", response_model=ExperimentOut)
async def create_experiment(body: ExperimentCreate):
    """创建实验并立即返回（RUNNING），跑批在后台任务执行。"""
    conn = db.get_conn()
    async with conn.execute("SELECT * FROM datasets WHERE id = ?", (body.dataset_id,)) as cur:
        dataset = await cur.fetchone()
    if dataset is None:
        raise HTTPException(status_code=404, detail="dataset not found")
    async with conn.execute(
        "SELECT COUNT(*) AS c FROM dataset_items WHERE dataset_id = ?", (body.dataset_id,),
    ) as cur:
        total_count = (await cur.fetchone())["c"]

    experiment_id = uuid.uuid4().hex
    config = {
        "target": body.target.model_dump(),
        "evaluators": body.evaluators.model_dump(),
        "concurrency": body.concurrency,
        "timeout_sec": body.timeout_sec,
        "tag": body.tag,
    }
    created_at = db.now_iso_utc()
    async with db.write_lock:
        try:
            await conn.execute(
                """INSERT INTO experiments
                   (id, dataset_id, project_id, name, status, total_count,
                    passed_count, metrics_summary, config_json, created_at)
                   VALUES (?, ?, ?, ?, 'RUNNING', ?, 0, NULL, ?, ?)""",
                (experiment_id, body.dataset_id, dataset["project_id"] or "default",
                 body.name, total_count, json.dumps(config, ensure_ascii=False), created_at),
            )
            await conn.commit()
        except BaseException:
            await conn.rollback()
            raise

    runner.spawn_run(experiment_id)  # 后台起跑批；返回时已可轮询进度
    row = await runner.load_experiment_row(experiment_id)
    return _experiment_out(row)


@router.get("/experiments", response_model=list[ExperimentOut])
async def list_experiments(dataset_id: Optional[str] = None,
                           project_id: Optional[str] = None):
    conn = db.get_conn()
    conds, params = [], []
    if dataset_id:
        conds.append("dataset_id = ?")
        params.append(dataset_id)
    if project_id:
        conds.append("project_id = ?")
        params.append(project_id)
    where = ("WHERE " + " AND ".join(conds)) if conds else ""
    async with conn.execute(
        f"SELECT * FROM experiments {where} ORDER BY created_at DESC, id DESC", params,
    ) as cur:
        rows = await cur.fetchall()
    return [_experiment_out(r) for r in rows]


@router.get("/experiments/compare", response_model=ExperimentCompareOut)
async def compare_experiments(exp_a: str, exp_b: str):
    """A/B 竞技场（施工方案 §4.1）：两实验必须同数据集。"""
    row_a = await runner.load_experiment_row(exp_a)
    if row_a is None:
        raise HTTPException(status_code=404, detail="experiment not found")
    row_b = await runner.load_experiment_row(exp_b)
    if row_b is None:
        raise HTTPException(status_code=404, detail="experiment not found")
    if row_a["dataset_id"] != row_b["dataset_id"]:
        raise HTTPException(status_code=400,
                            detail="experiments must share the same dataset")

    runs_a = await runner.load_runs(row_a["id"])
    runs_b = await runner.load_runs(row_b["id"])
    # 优先用完成时落库的 metrics_summary；RUNNING 中的实验用 run 明细现算
    metrics_a = _safe_loads(row_a["metrics_summary"], None) or runner.build_metrics_summary(runs_a)
    metrics_b = _safe_loads(row_b["metrics_summary"], None) or runner.build_metrics_summary(runs_b)

    delta_keys = ("pass_rate", "avg_score", "avg_steps",
                  "p95_latency_ms", "total_cost_usd", "hallucination_rate")
    delta = {k: round((metrics_b.get(k) or 0.0) - (metrics_a.get(k) or 0.0), 4)
             for k in delta_keys}

    # 数据集全部用例逐题对比
    conn = db.get_conn()
    async with conn.execute(
        "SELECT * FROM dataset_items WHERE dataset_id = ? ORDER BY rowid",
        (row_a["dataset_id"],),
    ) as cur:
        item_rows = await cur.fetchall()
    runs_a_by_item = {r["item_id"]: r for r in runs_a}
    runs_b_by_item = {r["item_id"]: r for r in runs_b}

    compare_items: list[CompareItem] = []
    summary_counts = {"regression": 0, "improved": 0, "both_fail": 0, "both_pass": 0}
    for item_row in item_rows:
        d = runner.item_row_to_dict(item_row)
        ra, rb = runs_a_by_item.get(d["id"]), runs_b_by_item.get(d["id"])
        a_pass = bool(ra and ra["status"] == "PASS")
        b_pass = bool(rb and rb["status"] == "PASS")
        # 未跑到（取消/缺 run）按不通过计
        if a_pass and b_pass:
            change_type = "BOTH_PASS"
            summary_counts["both_pass"] += 1
        elif a_pass:
            change_type = "REGRESSION"
            summary_counts["regression"] += 1
        elif b_pass:
            change_type = "IMPROVED"
            summary_counts["improved"] += 1
        else:
            change_type = "BOTH_FAIL"
            summary_counts["both_fail"] += 1

        a_tools = (ra or {}).get("actual_tools") or []
        b_tools = (rb or {}).get("actual_tools") or []
        b_set, a_set = set(b_tools), set(a_tools)
        compare_items.append(CompareItem(
            item_id=d["id"], bucket=d["bucket"], input=d["input"],
            expected_tools=d["expected_tools"],
            change_type=change_type,
            run_a=_run_out(ra) if ra else None,
            run_b=_run_out(rb) if rb else None,
            tool_diff={
                "only_in_a": [t for t in a_tools if t not in b_set],
                "only_in_b": [t for t in b_tools if t not in a_set],
            },
        ))

    compare_items.sort(key=lambda c: (_CHANGE_RANK[c.change_type], c.item_id))

    # 分桶对比：数据集里出现过的全部桶，按桶名升序
    bucket_counts: dict[str, int] = {}
    for item_row in item_rows:
        bucket = item_row["bucket"]
        bucket_counts[bucket] = bucket_counts.get(bucket, 0) + 1

    def _bucket_stats(runs: list[dict], bucket: str) -> tuple[float, float]:
        rs = [r for r in runs if (r.get("bucket") or "unknown") == bucket]
        if not rs:
            return 0.0, 0.0
        p = sum(1 for r in rs if r["status"] == "PASS")
        steps = sum(len(r.get("actual_tools") or []) for r in rs)
        return p / len(rs), steps / len(rs)

    bucket_compare: list[BucketCompare] = []
    for bucket in sorted(bucket_counts.keys()):
        pr_a, steps_a = _bucket_stats(runs_a, bucket)
        pr_b, steps_b = _bucket_stats(runs_b, bucket)
        bucket_compare.append(BucketCompare(
            bucket=bucket, total=bucket_counts[bucket],
            pass_rate_a=round(pr_a, 4), pass_rate_b=round(pr_b, 4),
            delta_pass_rate=round(pr_b - pr_a, 4),
            avg_steps_a=round(steps_a, 4), avg_steps_b=round(steps_b, 4),
        ))

    regression_gate = root_cause.evaluate_regression_gate(
        row_a["id"], row_b["id"], metrics_a, metrics_b, summary_counts,
    )

    return ExperimentCompareOut(
        dataset_id=row_a["dataset_id"],
        exp_a=CompareSide(id=row_a["id"], name=row_a["name"],
                          metrics=metrics_a, created_at=row_a["created_at"]),
        exp_b=CompareSide(id=row_b["id"], name=row_b["name"],
                          metrics=metrics_b, created_at=row_b["created_at"]),
        delta=CompareDelta(**delta),
        bucket_compare=bucket_compare,
        summary_counts=summary_counts,
        items=compare_items,
        regression_gate=regression_gate,
    )


@router.post("/experiments/compare/alert")
async def alert_compare_regression(payload: CompareAlertIn):
    """对 A/B 对比结果执行回归门禁并触发幂等告警（同 dedup_key 只发一次）。"""
    compared = await compare_experiments(payload.exp_a, payload.exp_b)
    gate = root_cause.evaluate_regression_gate(
        compared.exp_a.id,
        compared.exp_b.id,
        compared.exp_a.metrics,
        compared.exp_b.metrics,
        compared.summary_counts,
        thresholds=payload.thresholds,
    )
    receipt = await root_cause.send_idempotent_alert(
        gate,
        webhook_url=payload.webhook_url,
        exp_a_name=compared.exp_a.name,
        exp_b_name=compared.exp_b.name,
    )
    return {"gate": gate, "alert": receipt}


@router.get("/experiments/{experiment_id}", response_model=ExperimentDetailOut)
async def experiment_detail(experiment_id: str):
    row = await _get_experiment_or_404(experiment_id)
    runs = await runner.load_runs(experiment_id)
    out = ExperimentDetailOut(**_experiment_out(row).model_dump(),
                              runs=[_run_out(r) for r in runs])
    return out


@router.post("/experiments/{experiment_id}/cancel")
async def cancel_experiment(experiment_id: str):
    row = await _get_experiment_or_404(experiment_id)
    if row["status"] != "RUNNING":
        raise HTTPException(status_code=409, detail="experiment already finished")
    runner.request_cancel(experiment_id)  # 内存标记；跑批任务在下一题开始前检查
    return {"ok": True, "status": "CANCELED"}


@router.delete("/experiments/{experiment_id}")
async def delete_experiment(experiment_id: str):
    conn = db.get_conn()
    async with db.write_lock:
        try:
            await _get_experiment_or_404(experiment_id)
            async with conn.execute(
                "SELECT COUNT(*) AS c FROM experiment_runs WHERE experiment_id = ?",
                (experiment_id,),
            ) as cur:
                deleted_runs = (await cur.fetchone())["c"]
            await conn.execute("DELETE FROM experiment_runs WHERE experiment_id = ?",
                               (experiment_id,))
            await conn.execute("DELETE FROM experiments WHERE id = ?", (experiment_id,))
            await conn.commit()
        except BaseException:
            await conn.rollback()
            raise
    runner.clear_cancel(experiment_id)  # 防取消标记残留在内存字典
    return {"ok": True, "deleted_runs": deleted_runs}
