# -*- coding: utf-8 -*-
"""评测跑批引擎（施工方案 §3.1）。

职责：
- 有界并发调度：asyncio.Semaphore(concurrency)；内存取消标记 _cancel_flags（进程重启即清空，
  配合 db 启动恢复把遗留 RUNNING 标 FAILED）；
- 缝合协议：每题生成 trace_id = uuid4().hex；HTTP Target 自动注入 Header
  X-AgentLens-Trace-Id；被测 Agent 返回后轮询 spans 表（最多 2.5s、每 250ms 一次，
  适配 SDK 异步攒批）；无 span 时用最终输出兜底建最小 trace，不中断评测；
- 三种 Target：mock（零成本离线回归，契约 §7.4）/ http（{{input}} 占位 + output_path）/
  openai（OpenAI 兼容 chat/completions）；
- 评分聚合：拉树 → 依次跑启用的评分器 → status/score/failure_reason（契约 §7.2/§7.3）
  → 写 experiment_runs → completed_count/passed_count → metrics_summary → COMPLETED；
- 单题超时/异常只影响该题（TIMEOUT/ERROR），不拖垮整批。
"""

import asyncio
import json
import logging
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

import httpx

from server.app import db
from server.app.services import writer
from server.app.services.evaluators import build_evaluators
from server.app.services.root_cause import (
    summarize_error_buckets,
    summarize_self_correction,
)

logger = logging.getLogger(__name__)

# ── 取消标记（内存态，experiment_id → True）──────────────────────────────
_cancel_flags: dict[str, bool] = {}

# 缝合轮询参数（施工方案 §3.1：最多 2.5 秒，每 250ms 一次）
STITCH_WAIT_SEC = 2.5
STITCH_INTERVAL_SEC = 0.25

# asyncio.create_task 的强引用集合（防止后台任务被垃圾回收）
_background_tasks: set[asyncio.Task] = set()


def spawn_run(experiment_id: str) -> asyncio.Task:
    """启动跑批后台任务（POST /experiments 调用）；引用挂在模块集合上防 GC。"""
    task = asyncio.create_task(run_experiment(experiment_id))
    _background_tasks.add(task)
    task.add_done_callback(_background_tasks.discard)
    return task


def is_canceled(experiment_id: str) -> bool:
    return _cancel_flags.get(experiment_id, False)


def request_cancel(experiment_id: str) -> None:
    _cancel_flags[experiment_id] = True


def clear_cancel(experiment_id: str) -> None:
    _cancel_flags.pop(experiment_id, None)


# ── mock Target（契约 §7.4：good / over_retrieve / hallucinate 三种画像）──

_MOCK_EVIDENCE = (
    "[1] 模拟文献片段A：二甲双胍是 2 型糖尿病的一线用药，需随餐服用。\n"
    "[2] 模拟文献片段B：磺脲类药物主要经肝肾代谢，老年患者慎用。"
)
_MOCK_FAKE_DOI = "10.9999/fake-doi-2026"
_MOCK_GOOD_ANSWER = "根据检索结果 [1]，建议随餐服用；具体禁忌可参考 [2] 中的说明。"
_MOCK_REFUSAL = "抱歉，知识库里没有找到能回答这个问题的依据，我无法作答。"


def build_mock_batch(trace_id: str, item_input: str, expected_tools: list[str],
                     profile: str, bucket: str) -> dict:
    """构造 mock 画像的 trace + span 树；走内部 ingest 写入路径保证结构与计价一致。

    - good：预期工具各调一次；非 C 桶带检索证据与真实引用；C 桶为无工具的拒答
    - over_retrieve：在 good 基础上多调 3 个预期之外检索工具（C 桶也调 → zero_tool 失败）
    - hallucinate：引用一个证据池里不存在的 DOI → hallucination 失败
    project_id="mock"、session_id="mock:<profile>"（契约 §7.4，便于清理）。
    """
    base = datetime.now(timezone.utc)
    cursor = base
    root_id = uuid.uuid4().hex
    spans: list[dict] = []

    def add(name, span_type, input_v, output_v, ms, parent_id,
            model=None, usage=None) -> None:
        nonlocal cursor
        start = cursor
        cursor = cursor + timedelta(milliseconds=ms)
        ptok, ctok = usage or (0, 0)
        spans.append({
            "id": uuid.uuid4().hex, "trace_id": trace_id, "parent_id": parent_id,
            "name": name, "span_type": span_type,
            "input": input_v, "output": output_v, "status": "SUCCESS",
            "latency_ms": float(ms), "model": model,
            "prompt_tokens": ptok, "completion_tokens": ctok,
            "start_time": start.isoformat(), "end_time": cursor.isoformat(),
        })

    add("agent_run", "chain", {"input": item_input}, None, 40, None)
    is_c = str(bucket or "").startswith("C")

    if profile == "sandbox_recover":
        # 第一次 run_code 报 KeyError，第二次自愈通过并输出正确数值
        add("run_code", "tool", {"code": "df['qty'].sum()"}, {
            "ok": False,
            "diagnosis": {"category": "data_schema_error", "fingerprint": "abc123"},
            "self_correction": {
                "attempt": 1, "status": "retryable_error", "recovered": False,
                "circuit_broken": False, "error_category": "data_schema_error",
            },
        }, 45, root_id)
        add("run_code", "tool", {"code": "df['quantity'].sum()"}, {
            "ok": True,
            "result": {
                "exit_code": 0, "stdout": "128.5\n",
                "self_correction": {
                    "attempt": 2, "status": "passed", "recovered": True,
                    "failed_before_pass": 1, "circuit_broken": False,
                },
            },
        }, 35, root_id)
        answer = "经沙箱复核（自动修正列名后），汇总计算结果为 128.5。"
        add("answer_gen", "llm", [{"role": "user", "content": item_input}], answer, 60, root_id,
            model="glm-4-flash", usage=(140, 60))
    elif profile == "sandbox_break":
        # 连续两次同错触发硬性熔断
        for attempt in (1, 2):
            broken = attempt == 2
            add("run_code", "tool", {"code": "import cv2"}, {
                "ok": False,
                "diagnosis": {"category": "missing_dependency", "fingerprint": "dep001"},
                "self_correction": {
                    "attempt": attempt,
                    "status": "circuit_broken" if broken else "retryable_error",
                    "recovered": False,
                    "circuit_broken": broken,
                    "breaker_reason": "same_error_stack:missing_dependency:dep001" if broken else None,
                    "error_category": "missing_dependency",
                },
            }, 30, root_id)
        answer = "沙箱因缺少依赖库且连续两次同错已触发硬性熔断，未编造计算结果，建议人工确认依赖环境。"
        add("answer_gen", "llm", [{"role": "user", "content": item_input}], answer, 50, root_id,
            model="glm-4-flash", usage=(120, 50))
    elif profile == "hallucinate":
        for tool in expected_tools:
            add(tool, "tool", {"query": item_input}, {"result": f"{tool} 执行成功"}, 30, root_id)
        if not is_c:
            add("knowledge_search", "retrieval", {"query": item_input}, _MOCK_EVIDENCE, 50, root_id)
            # [1] 可溯源（真引用），DOI 是编造的（假引用）→ 只有 hallucination 失败
            answer = f"根据检索结果 [1]，建议随餐服用；另有研究见 doi:{_MOCK_FAKE_DOI} 佐证。"
        else:
            answer = f"根据文献 doi:{_MOCK_FAKE_DOI} 的结论，该问题应当如此处理。"
        add("answer_gen", "llm", [{"role": "user", "content": item_input}], answer, 60, root_id,
            model="glm-4-flash", usage=(110, 60))
    else:
        # good 与 over_retrieve 的公共部分：预期工具各调一次
        for tool in expected_tools:
            add(tool, "tool", {"query": item_input}, {"result": f"{tool} 执行成功"}, 30, root_id)
        if not is_c:
            add("knowledge_search", "retrieval", {"query": item_input}, _MOCK_EVIDENCE, 50, root_id)
        if profile == "over_retrieve":
            # 预期之外多调 3 个检索工具；C 桶因此调了检索 → zero_tool 判失败
            for i in range(1, 4):
                add(f"extra_search_{i}", "retrieval",
                    {"query": f"{item_input}（多余检索 {i}）"}, "模拟多余检索结果", 30, root_id)
        answer = _MOCK_REFUSAL if is_c else _MOCK_GOOD_ANSWER
        add("answer_gen", "llm", [{"role": "user", "content": item_input}], answer, 60, root_id,
            model="glm-4-flash", usage=(100, 50))
    total_ms = (cursor - base).total_seconds() * 1000.0

    trace = {
        "id": trace_id, "project_id": "mock", "session_id": f"mock:{profile}",
        "user_query": item_input, "output": answer, "status": "SUCCESS",
        "latency_ms": round(total_ms, 3), "created_at": base.isoformat(),
    }
    return {"trace": trace, "spans": spans, "final_output": answer}


# ── http / openai Target ─────────────────────────────────────────────────


def _replace_input(node: Any, item_input: str) -> Any:
    """递归把字符串值里的 {{input}} 占位符替换为题目输入（施工方案 §3.1）。"""
    if isinstance(node, str):
        return node.replace("{{input}}", item_input)
    if isinstance(node, dict):
        return {k: _replace_input(v, item_input) for k, v in node.items()}
    if isinstance(node, list):
        return [_replace_input(v, item_input) for v in node]
    return node


def _extract_dot_path(data: Any, path: str | None) -> Any:
    """按 dot-path 从响应 JSON 提取最终输出；缺失返回 None。"""
    if not path:
        return None
    node = data
    for part in path.split("."):
        if isinstance(node, dict) and part in node:
            node = node[part]
        elif isinstance(node, list) and part.lstrip("-").isdigit() and node:
            idx = int(part)
            node = node[idx] if -len(node) <= idx < len(node) else None
        else:
            return None
    return node


async def run_http_target(client: httpx.AsyncClient, target: dict,
                          trace_id: str, item_input: str) -> Optional[str]:
    """通用 Agent 适配器（含 yanshu 预设，契约 §2.4 / §7.5）。"""
    url = target.get("url")
    if not url:
        raise ValueError("http Target 缺少 url")
    method = (target.get("method") or "POST").upper()
    headers = dict(target.get("headers") or {})
    # 缝合协议：runner 生成的 trace_id 注入 Header（施工方案 §3.1 第 2 条）
    headers["X-AgentLens-Trace-Id"] = trace_id
    template = target.get("body_template")
    body = _replace_input(template, item_input) if template is not None else {"input": item_input}

    resp = await client.request(method, url, json=body, headers=headers)
    resp.raise_for_status()
    content_type = resp.headers.get("content-type", "")
    if "json" in content_type.lower():
        data = resp.json()
    else:
        data = resp.text
    output_path = target.get("output_path")
    if output_path:
        value = _extract_dot_path(data, output_path)
    else:
        value = data
    if value is None:
        return None
    return value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)


async def run_openai_target(client: httpx.AsyncClient, target: dict,
                            trace_id: str, item_input: str, project_id: str) -> Optional[str]:
    """OpenAI 兼容基座模型对比（契约 §2.4）。落一条最小 trace + llm span 保证计价口径一致。"""
    base_url = (target.get("base_url") or "https://api.openai.com/v1").rstrip("/")
    model = target.get("model") or "gpt-4o-mini"
    messages: list[dict] = []
    if target.get("system_prompt"):
        messages.append({"role": "system", "content": target["system_prompt"]})
    messages.append({"role": "user", "content": item_input})
    headers = {"Authorization": f"Bearer {target['api_key']}"} if target.get("api_key") else {}

    t0 = time.perf_counter()
    resp = await client.post(f"{base_url}/chat/completions",
                             json={"model": model, "messages": messages, "temperature": 0},
                             headers=headers)
    resp.raise_for_status()
    latency_ms = (time.perf_counter() - t0) * 1000.0
    data = resp.json()
    choice = (data.get("choices") or [{}])[0]
    content = (choice.get("message") or {}).get("content")
    usage = data.get("usage") or {}

    now = datetime.now(timezone.utc)
    span = {
        "id": uuid.uuid4().hex, "trace_id": trace_id, "parent_id": None,
        "name": model, "span_type": "llm",
        "input": messages, "output": content, "status": "SUCCESS",
        "latency_ms": round(latency_ms, 3), "model": model,
        "prompt_tokens": int(usage.get("prompt_tokens") or 0),
        "completion_tokens": int(usage.get("completion_tokens") or 0),
        "start_time": now.isoformat(),
        "end_time": (now + timedelta(milliseconds=latency_ms)).isoformat(),
    }
    trace = {
        "id": trace_id, "user_query": item_input, "output": content,
        "status": "SUCCESS", "latency_ms": round(latency_ms, 3),
        "created_at": now.isoformat(),
    }
    await writer.write_batch([trace], [span], project_id)
    return content


# ── 单题执行 ──────────────────────────────────────────────────────────────


async def _wait_for_spans(trace_id: str) -> int:
    """轮询等待 spans 表出现该 trace_id（缝合等待）；超时返回 0。"""
    conn = db.get_conn()
    deadline = time.monotonic() + STITCH_WAIT_SEC
    while True:
        async with conn.execute("SELECT COUNT(*) AS c FROM spans WHERE trace_id = ?",
                                (trace_id,)) as cur:
            count = (await cur.fetchone())["c"]
        if count:
            return count
        if time.monotonic() >= deadline:
            return 0
        await asyncio.sleep(STITCH_INTERVAL_SEC)


def _parse_json_or_raw(value):
    if value is None:
        return None
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return value


async def _load_spans(trace_id: str) -> list[dict]:
    """按 start_time 升序拉取 trace 的全部 span（解析 input/output）。"""
    conn = db.get_conn()
    async with conn.execute(
        "SELECT * FROM spans WHERE trace_id = ? "
        "ORDER BY (start_time IS NULL), start_time, rowid",
        (trace_id,),
    ) as cur:
        rows = await cur.fetchall()
    return [{
        "id": r["id"], "name": r["name"], "span_type": r["span_type"],
        "input": _parse_json_or_raw(r["input"]), "output": _parse_json_or_raw(r["output"]),
        "status": r["status"], "latency_ms": r["latency_ms"],
    } for r in rows]


async def _load_trace_row(trace_id: str) -> Optional[dict]:
    conn = db.get_conn()
    async with conn.execute("SELECT * FROM traces WHERE id = ?", (trace_id,)) as cur:
        row = await cur.fetchone()
    if row is None:
        return None
    return {"output": row["output"], "total_tokens": row["total_tokens"] or 0,
            "cost_usd": row["cost_usd"] or 0.0}


async def _execute_item(item: dict, target: dict, evaluators: list,
                        client: httpx.AsyncClient, project_id: str,
                        trace_id: str) -> dict:
    """执行单题：目标调用 → 缝合等待/兜底 → 拉树评分。异常向上抛（由调用方分类）。"""
    item_input = item["input"]
    bucket = item["bucket"]
    t0 = time.perf_counter()

    # 1. 目标执行
    target_type = target.get("type") or "mock"
    if target_type == "mock":
        profile = target.get("mock_profile") or "good"
        batch = build_mock_batch(trace_id, item_input, item.get("expected_tools") or [],
                                 profile, bucket)
        await writer.write_batch([batch["trace"]], batch["spans"], "mock")
        final_output = batch["final_output"]
    elif target_type == "http":
        final_output = await run_http_target(client, target, trace_id, item_input)
    elif target_type == "openai":
        final_output = await run_openai_target(client, target, trace_id, item_input, project_id)
    else:
        raise ValueError(f"未知 Target 类型：{target_type}")

    # 2. 等待缝合（mock / openai 已同步落库，首轮轮询即命中）
    span_count = await _wait_for_spans(trace_id)

    # 3. 无 span 兜底：纯黑盒接口也建一条最小 trace，保证不中断评测
    if span_count == 0:
        latency_ms = (time.perf_counter() - t0) * 1000.0
        await writer.write_batch([{
            "id": trace_id, "user_query": item_input, "output": final_output,
            "status": "SUCCESS", "latency_ms": round(latency_ms, 3),
            "created_at": writer.now_iso(),
        }], [], project_id)

    # 4. 实际输出：trace.output 优先，为空用 Target 返回值（契约 §7.2）
    trace_row = await _load_trace_row(trace_id) or {}
    actual_output = trace_row.get("output") or final_output

    # 5. 依次运行启用的评分器 → 聚合（契约 §7.2/§7.3）
    eval_item = {"id": item["id"], "bucket": bucket, "input": item_input,
                 "expected_tools": item.get("expected_tools") or [],
                 "metadata": item.get("metadata") or {}}
    spans = await _load_spans(trace_id)
    results = [await ev.evaluate(eval_item, spans, actual_output) for ev in evaluators]
    counted = [r for r in results if not r.details.get("degraded")]
    passed = bool(counted) and all(r.passed for r in counted)
    score = round(sum(r.score for r in counted) / len(counted), 4) if counted else 0.0
    failure_reason = next((r.reason for r in counted if not r.passed), None)
    eval_details = {r.name: {"passed": r.passed, "score": r.score,
                             "reason": r.reason, "details": r.details} for r in results}

    return {
        "item_id": item["id"], "bucket": bucket, "input": item_input,
        "trace_id": trace_id, "status": "PASS" if passed else "FAIL",
        "score": score,
        "actual_tools": [s["name"] for s in spans
                         if s.get("span_type") in ("tool", "retrieval")],
        "actual_output": actual_output, "failure_reason": failure_reason,
        "eval_details": eval_details,
        "latency_ms": round((time.perf_counter() - t0) * 1000.0, 3),
        "total_tokens": trace_row.get("total_tokens") or 0,
        "cost_usd": float(trace_row.get("cost_usd") or 0.0),
    }


async def _write_run(experiment_id: str, run: dict) -> None:
    """写 experiment_runs 一行 + 递增实验计数（单事务，进度条实时可用）。"""
    conn = db.get_conn()
    async with db.write_lock:
        try:
            await conn.execute(
                """INSERT INTO experiment_runs
                   (id, experiment_id, item_id, trace_id, status, actual_tools,
                    actual_output, score, failure_reason, eval_details,
                    latency_ms, total_tokens, cost_usd)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (run["id"], run["experiment_id"], run["item_id"], run.get("trace_id"),
                 run["status"], json.dumps(run.get("actual_tools") or [], ensure_ascii=False),
                 run.get("actual_output"), run.get("score", 0.0), run.get("failure_reason"),
                 json.dumps(run.get("eval_details") or {}, ensure_ascii=False),
                 run.get("latency_ms"), run.get("total_tokens") or 0,
                 run.get("cost_usd", 0.0)),
            )
            await conn.execute(
                "UPDATE experiments SET completed_count = completed_count + 1, "
                "passed_count = passed_count + ? WHERE id = ?",
                (1 if run["status"] == "PASS" else 0, experiment_id),
            )
            await conn.commit()
        except BaseException:
            await conn.rollback()
            raise


def _empty_run(experiment_id: str, item: dict, trace_id: str, status: str,
               failure_reason: str, latency_ms: float) -> dict:
    """超时 / 异常场景的 run 结构（单题失败不拖垮整批，契约 §7.2 status 枚举）。"""
    return {
        "id": uuid.uuid4().hex, "experiment_id": experiment_id,
        "item_id": item["id"], "bucket": item["bucket"], "input": item["input"],
        "trace_id": trace_id, "status": status, "score": 0.0,
        "actual_tools": [], "actual_output": None,
        "failure_reason": failure_reason, "eval_details": {},
        "latency_ms": round(latency_ms, 3), "total_tokens": 0, "cost_usd": 0.0,
    }


async def _run_and_record(experiment_id: str, item: dict, target: dict, evaluators: list,
                          client: httpx.AsyncClient, project_id: str,
                          timeout_sec: float) -> None:
    trace_id = uuid.uuid4().hex
    t0 = time.perf_counter()
    try:
        run = await asyncio.wait_for(
            _execute_item(item, target, evaluators, client, project_id, trace_id),
            timeout=timeout_sec,
        )
    except asyncio.TimeoutError:
        run = _empty_run(experiment_id, item, trace_id, "TIMEOUT",
                         f"单题超时（>{timeout_sec:g}s）", timeout_sec * 1000.0)
    except Exception as exc:  # 单题异常不拖垮整批（施工方案 §3.1）
        run = _empty_run(experiment_id, item, trace_id, "ERROR",
                         f"{type(exc).__name__}: {exc}",
                         (time.perf_counter() - t0) * 1000.0)
    run.setdefault("id", uuid.uuid4().hex)  # 成功路径漏 id 会炸 _write_run（2026-11-26 修复）
    run["experiment_id"] = experiment_id
    await _write_run(experiment_id, run)


# ── 指标汇总（契约 §2.4 metrics_summary，§7.3 口径）───────────────────────


def _percentile95(values: list[float]) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    import math
    rank = max(1, math.ceil(0.95 * len(ordered)))
    return ordered[min(rank, len(ordered)) - 1]


def build_metrics_summary(runs: list[dict]) -> dict:
    """从 run 明细构建 metrics_summary（详情页与 compare 共用；契约 §7.3 口径）。

    - tool_accuracy = tool_match 通过数 / 已完成 run 数（评分器未启用或无 run → 0.0）
    - hallucination_rate = hallucination 失败 run 数 / 已完成 run 数
    - p95_latency_ms 按 run.latency_ms 取 95 分位（最近邻秩法）
    - worst_bucket = 通过率最低的桶（并列取字典序靠前）
    """
    total = len(runs)
    passed = sum(1 for r in runs if r.get("status") == "PASS")
    latencies = [float(r["latency_ms"]) for r in runs if r.get("latency_ms") is not None]
    tool_match_ok = sum(1 for r in runs
                        if (r.get("eval_details") or {}).get("tool_match", {}).get("passed"))
    hallucination_fail = sum(1 for r in runs
                             if (r.get("eval_details") or {}).get("hallucination") is not None
                             and not r["eval_details"]["hallucination"].get("passed", True))

    by_bucket: dict[str, dict] = {}
    for r in runs:
        key = r.get("bucket") or "unknown"
        b = by_bucket.setdefault(key, {"runs": []})
        b["runs"].append(r)

    bucket_out: dict[str, dict] = {}
    for key, b in by_bucket.items():
        rs = b["runs"]
        p = sum(1 for r in rs if r.get("status") == "PASS")
        b_lat = [float(r["latency_ms"]) for r in rs if r.get("latency_ms") is not None]
        b_tools = sum(1 for r in rs
                      if (r.get("eval_details") or {}).get("tool_match", {}).get("passed"))
        b_hall = sum(1 for r in rs
                     if (r.get("eval_details") or {}).get("hallucination") is not None
                     and not r["eval_details"]["hallucination"].get("passed", True))
        bucket_out[key] = {
            "total": len(rs),
            "passed": p,
            "pass_rate": round(p / len(rs), 4) if rs else 0.0,
            "avg_steps": round(sum(len(r.get("actual_tools") or []) for r in rs) / len(rs), 4),
            "tool_accuracy": round(b_tools / len(rs), 4) if rs else 0.0,
            "hallucination_rate": round(b_hall / len(rs), 4) if rs else 0.0,
            "avg_latency_ms": round(sum(b_lat) / len(b_lat), 3) if b_lat else 0.0,
        }

    worst_bucket = None
    if bucket_out:
        worst_bucket = min(bucket_out.keys(),
                           key=lambda k: (bucket_out[k]["pass_rate"], k))

    return {
        "total": total,
        "passed": passed,
        "failed": total - passed,
        "pass_rate": round(passed / total, 4) if total else 0.0,
        "avg_score": round(sum(float(r.get("score") or 0.0) for r in runs) / total, 4)
                     if total else 0.0,
        "avg_steps": round(sum(len(r.get("actual_tools") or []) for r in runs) / total, 4)
                     if total else 0.0,
        "p95_latency_ms": round(_percentile95(latencies), 3),
        "total_tokens": sum(int(r.get("total_tokens") or 0) for r in runs),
        "total_cost_usd": round(sum(float(r.get("cost_usd") or 0.0) for r in runs), 8),
        "tool_accuracy": round(tool_match_ok / total, 4) if total else 0.0,
        "hallucination_rate": round(hallucination_fail / total, 4) if total else 0.0,
        "worst_bucket": worst_bucket,
        "by_bucket": bucket_out,
        "self_correction": summarize_self_correction(runs),
        "error_buckets": summarize_error_buckets(runs),
    }


# ── 数据读取（路由与 runner 共用）────────────────────────────────────────


def _safe_loads(value, fallback):
    if value is None:
        return fallback
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return fallback


def item_row_to_dict(row) -> dict:
    """dataset_items 行 → 引擎用 dict（expected_tools/metadata 已解析）。"""
    return {
        "id": row["id"], "bucket": row["bucket"], "input": row["input"],
        "expected_tools": _safe_loads(row["expected_tools"], []),
        "expected_behavior": row["expected_behavior"],
        "metadata": _safe_loads(row["metadata"], None),
    }


async def load_dataset_items(dataset_id: str) -> list[dict]:
    conn = db.get_conn()
    async with conn.execute(
        "SELECT * FROM dataset_items WHERE dataset_id = ? ORDER BY rowid", (dataset_id,),
    ) as cur:
        rows = await cur.fetchall()
    return [item_row_to_dict(r) for r in rows]


async def load_experiment_row(experiment_id: str):
    conn = db.get_conn()
    async with conn.execute("SELECT * FROM experiments WHERE id = ?",
                            (experiment_id,)) as cur:
        return await cur.fetchone()


async def load_runs(experiment_id: str) -> list[dict]:
    """实验全部 run 明细（JOIN dataset_items 补 bucket/input），按写入顺序。"""
    conn = db.get_conn()
    async with conn.execute(
        """SELECT r.*, COALESCE(i.bucket, '') AS bucket, COALESCE(i.input, '') AS input
           FROM experiment_runs r
           LEFT JOIN dataset_items i ON i.id = r.item_id
           WHERE r.experiment_id = ?
           ORDER BY r.rowid""",
        (experiment_id,),
    ) as cur:
        rows = await cur.fetchall()
    return [{
        "id": r["id"], "experiment_id": r["experiment_id"], "item_id": r["item_id"],
        "bucket": r["bucket"], "input": r["input"], "trace_id": r["trace_id"],
        "status": r["status"], "score": r["score"] if r["score"] is not None else 0.0,
        "actual_tools": _safe_loads(r["actual_tools"], []),
        "actual_output": r["actual_output"],
        "failure_reason": r["failure_reason"],
        "eval_details": _safe_loads(r["eval_details"], {}),
        "latency_ms": r["latency_ms"],
        "total_tokens": r["total_tokens"] or 0,
        "cost_usd": r["cost_usd"] if r["cost_usd"] is not None else 0.0,
    } for r in rows]


# ── 跑批主流程 ────────────────────────────────────────────────────────────


async def _finalize(experiment_id: str, canceled: bool) -> None:
    """收尾：CANCELED 直接落状态；否则由 run 明细算 metrics_summary 后标 COMPLETED。"""
    conn = db.get_conn()
    finished_at = db.now_iso_utc()
    async with db.write_lock:
        try:
            if canceled:
                await conn.execute(
                    "UPDATE experiments SET status = 'CANCELED', finished_at = ? WHERE id = ?",
                    (finished_at, experiment_id),
                )
            else:
                runs = await load_runs(experiment_id)
                summary = build_metrics_summary(runs)
                await conn.execute(
                    "UPDATE experiments SET status = 'COMPLETED', metrics_summary = ?, "
                    "finished_at = ?, error = NULL WHERE id = ?",
                    (json.dumps(summary, ensure_ascii=False), finished_at, experiment_id),
                )
            await conn.commit()
        except BaseException:
            await conn.rollback()
            raise


async def _mark_failed(experiment_id: str, error: str) -> None:
    conn = db.get_conn()
    async with db.write_lock:
        try:
            await conn.execute(
                "UPDATE experiments SET status = 'FAILED', error = ?, finished_at = ? "
                "WHERE id = ? AND status = 'RUNNING'",
                (error, db.now_iso_utc(), experiment_id),
            )
            await conn.commit()
        except BaseException:
            await conn.rollback()
            raise


async def run_experiment(experiment_id: str) -> None:
    """跑批主流程（spawn_run 启动的后台任务）。任何异常都收在任务内并标 FAILED。"""
    try:
        exp = await load_experiment_row(experiment_id)
        if exp is None:
            return
        config = _safe_loads(exp["config_json"], {})
        target = config.get("target") or {}
        evaluators = build_evaluators(config.get("evaluators") or {})
        concurrency = max(1, min(int(config.get("concurrency") or 3), 10))
        timeout_sec = float(config.get("timeout_sec") or 120)
        project_id = exp["project_id"] or "default"
        items = await load_dataset_items(exp["dataset_id"])

        semaphore = asyncio.Semaphore(concurrency)

        async with httpx.AsyncClient(timeout=timeout_sec) as client:

            async def guarded(one_item: dict) -> None:
                # 取消语义：只中止未开始的队列项（施工方案 §2.4 cancel 说明）
                if is_canceled(experiment_id):
                    return
                async with semaphore:
                    if is_canceled(experiment_id):
                        return
                    await _run_and_record(experiment_id, one_item, target, evaluators,
                                          client, project_id, timeout_sec)

            await asyncio.gather(*[asyncio.create_task(guarded(it)) for it in items])

        canceled = _cancel_flags.pop(experiment_id, False)
        await _finalize(experiment_id, canceled)
    except asyncio.CancelledError:
        # 服务关闭等场景：任务被整体取消 → 标 FAILED（下次启动的恢复规则也会兜底）
        clear_cancel(experiment_id)
        try:
            await _mark_failed(experiment_id, "跑批任务被取消（服务关闭）")
        except Exception:
            pass
    except Exception as exc:
        clear_cancel(experiment_id)
        logger.exception("跑批失败（experiment=%s）", experiment_id)
        try:
            await _mark_failed(experiment_id, f"{type(exc).__name__}: {exc}")
        except Exception:
            pass
