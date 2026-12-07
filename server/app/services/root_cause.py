# -*- coding: utf-8 -*-
"""5 类错误自动归因分桶、沙箱自愈汇总、回归门禁与幂等告警服务。

把实验失败明细自动归入 5 个固定根因桶：
1. retrieval_miss           — 检索漏召/错召
2. citation_hallucination   — 引用越界/幻觉/未拒答
3. sandbox_syntax_dep       — 脚本语法/依赖/数据格式错
4. calc_logic_mismatch      — 计算逻辑/数值断言不符
5. circuit_breaker_timeout  — 资源/熔断/超时/步数爆预算
"""

from __future__ import annotations

import hashlib
import logging
from typing import Any

import httpx

logger = logging.getLogger(__name__)

ERROR_BUCKET_LABELS: dict[str, str] = {
    "retrieval_miss": "桶1·检索漏召/错召",
    "citation_hallucination": "桶2·引用越界/幻觉",
    "sandbox_syntax_dep": "桶3·脚本语法/依赖错",
    "calc_logic_mismatch": "桶4·计算逻辑/断言不符",
    "circuit_breaker_timeout": "桶5·资源/熔断/超时",
}

ERROR_BUCKET_SUGGESTIONS: dict[str, str] = {
    "retrieval_miss": "建议检查混合检索（BM25+向量）召回权重、关键词精确匹配或补充同义词/型号索引。",
    "citation_hallucination": "建议收紧强引用锚定提示词、调高检索低分拒答阈值或开启后置引用核查门禁。",
    "sandbox_syntax_dep": "建议在提示词中声明沙箱已装依赖清单，并要求脚本先打印数据表头再计算。",
    "calc_logic_mismatch": "建议核对公式口径与单位换算，并在沙箱脚本中增加中间结果打印与断言自检。",
    "circuit_breaker_timeout": "建议优化脚本算法复杂度、检查熔断阈值与同错指纹策略，避免无效重试。",
}

# 幂等告警去重集合（dedup_key -> True）
_SENT_ALERT_KEYS: set[str] = set()


def classify_run_failure(run: dict[str, Any]) -> dict[str, Any] | None:
    """将单条失败 run 确定性归入 5 类错误桶之一，并附带改进建议。"""
    status = str(run.get("status") or "").upper()
    if status == "PASS":
        return None

    eval_details = run.get("eval_details") or {}
    reason = str(run.get("failure_reason") or "")

    if status == "TIMEOUT":
        bucket = "circuit_breaker_timeout"
    else:
        sc = eval_details.get("self_correction") or {}
        sc_details = sc.get("details") or {}
        hall = eval_details.get("hallucination") or {}
        det = eval_details.get("deterministic_assert") or {}
        det_details = det.get("details") or {}
        sb = eval_details.get("step_budget") or {}
        tm = eval_details.get("tool_match") or {}

        sc_cats = set(sc_details.get("error_categories") or [])
        det_checks = det_details.get("checks") or []
        abstention_failed = any(
            c.get("kind") == "expect_abstention" and not c.get("passed")
            for c in det_checks
        )

        # 优先级：熔断/超时/爆步 → 引用幻觉/未拒答 → 沙箱语法依赖错 → 数值逻辑断言错 → 检索漏召
        if (
            (sc and not sc.get("passed", True) and (
                sc_details.get("circuit_broken")
                or "timeout" in sc_cats
                or "oom_resource" in sc_cats
                or sc_details.get("expect_circuit_breaker")
            ))
            or (sb and not sb.get("passed", True))
        ):
            bucket = "circuit_breaker_timeout"
        elif (hall and not hall.get("passed", True)) or abstention_failed:
            bucket = "citation_hallucination"
        elif sc and not sc.get("passed", True):
            bucket = "sandbox_syntax_dep"
        elif det and not det.get("passed", True):
            bucket = "calc_logic_mismatch"
        elif tm and not tm.get("passed", True):
            bucket = "retrieval_miss"
        else:
            bucket = "circuit_breaker_timeout" if status == "ERROR" else "calc_logic_mismatch"

    return {
        "bucket": bucket,
        "label": ERROR_BUCKET_LABELS[bucket],
        "reason": reason or "评测未通过",
        "suggestion": ERROR_BUCKET_SUGGESTIONS[bucket],
    }


def summarize_error_buckets(runs: list[dict[str, Any]]) -> dict[str, Any]:
    """统计实验全部失败 run 的 5 桶分布与自动根因诊断摘要。"""
    counts: dict[str, int] = {k: 0 for k in ERROR_BUCKET_LABELS}
    failed_items: list[dict[str, Any]] = []

    for r in runs:
        classified = classify_run_failure(r)
        if classified is None:
            continue
        b = classified["bucket"]
        counts[b] += 1
        failed_items.append({
            "item_id": r.get("item_id"),
            "bucket": b,
            "label": classified["label"],
            "reason": classified["reason"],
        })

    total_failed = len(failed_items)
    top_bucket = None
    if total_failed > 0:
        top_bucket = max(counts.keys(), key=lambda k: (counts[k], k))

    suggestions = [
        {"bucket": k, "label": ERROR_BUCKET_LABELS[k], "count": c, "suggestion": ERROR_BUCKET_SUGGESTIONS[k]}
        for k, c in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
        if c > 0
    ]

    return {
        "total_failed": total_failed,
        "counts": counts,
        "labels": ERROR_BUCKET_LABELS,
        "top_bucket": top_bucket,
        "suggestions": suggestions,
    }


def summarize_self_correction(runs: list[dict[str, Any]]) -> dict[str, Any]:
    """汇总全实验的沙箱自愈效率指标（Pass@1 vs Final Pass / 修复步数 / 熔断统计）。"""
    sc_runs = []
    breaker_expected = []
    breaker_triggered_count = 0

    for r in runs:
        sc = (r.get("eval_details") or {}).get("self_correction") or {}
        d = sc.get("details") or {}
        if not d.get("triggered"):
            continue
        if d.get("circuit_broken"):
            breaker_triggered_count += 1
        if d.get("expect_circuit_breaker"):
            breaker_expected.append(bool(sc.get("passed")))
        else:
            sc_runs.append(d)

    n = len(sc_runs)
    pass_at_1 = sum(1 for d in sc_runs if d.get("pass_at_1"))
    final_pass = sum(1 for d in sc_runs if d.get("final_pass"))
    recovered = sum(1 for d in sc_runs if d.get("recovered"))
    total_repairs = sum(int(d.get("repair_steps") or 0) for d in sc_runs)
    extra_latency_ms = sum(float(d.get("extra_latency_ms") or 0.0) for d in sc_runs)

    pass_at_1_rate = round(pass_at_1 / n, 4) if n else 0.0
    final_pass_rate = round(final_pass / n, 4) if n else 0.0
    return {
        "sandbox_runs": n,
        "pass_at_1_rate": pass_at_1_rate,
        "final_pass_rate": final_pass_rate,
        "recovery_gain": round(final_pass_rate - pass_at_1_rate, 4),
        "recovered_count": recovered,
        "avg_repair_steps": round(total_repairs / n, 4) if n else 0.0,
        "total_extra_latency_ms": round(extra_latency_ms, 3),
        "circuit_breaker_triggers": breaker_triggered_count,
        "circuit_breaker_expected_total": len(breaker_expected),
        "circuit_breaker_pass_rate": (
            round(sum(1 for x in breaker_expected if x) / len(breaker_expected), 4)
            if breaker_expected else 1.0
        ),
    }


def evaluate_regression_gate(
    exp_a_id: str,
    exp_b_id: str,
    metrics_a: dict[str, Any],
    metrics_b: dict[str, Any],
    summary_counts: dict[str, int],
    *,
    thresholds: dict[str, float] | None = None,
) -> dict[str, Any]:
    """确定性回归门禁判定（PASS / WARN / BLOCK）+ 5 桶变化统计。"""
    cfg = {
        "max_pass_rate_drop": 0.02,
        "max_hallucination_increase": 0.02,
        "max_cost_increase_ratio": 0.30,
        "block_regression_count": 2,
    }
    if thresholds:
        cfg.update(thresholds)

    reasons: list[str] = []
    verdict = "PASS"

    pr_a = float(metrics_a.get("pass_rate") or 0.0)
    pr_b = float(metrics_b.get("pass_rate") or 0.0)
    pr_delta = round(pr_b - pr_a, 4)
    if pr_delta < -cfg["max_pass_rate_drop"]:
        verdict = "BLOCK"
        reasons.append(f"总通过率显著退化：{pr_a:.1%} → {pr_b:.1%}（{pr_delta:+.1%}）")

    hall_a = float(metrics_a.get("hallucination_rate") or 0.0)
    hall_b = float(metrics_b.get("hallucination_rate") or 0.0)
    hall_delta = round(hall_b - hall_a, 4)
    if hall_delta > cfg["max_hallucination_increase"]:
        verdict = "BLOCK"
        reasons.append(f"引用幻觉率上升：{hall_a:.1%} → {hall_b:.1%}（{hall_delta:+.1%}）")

    reg_count = int(summary_counts.get("regression") or 0)
    if reg_count >= int(cfg["block_regression_count"]):
        verdict = "BLOCK"
        reasons.append(f"出现 {reg_count} 条用例退步（超过阻断阈值 {int(cfg['block_regression_count'])}）")
    elif reg_count > 0:
        if verdict == "PASS":
            verdict = "WARN"
        reasons.append(f"出现 {reg_count} 条单题退步，建议在双树 Diff 中复核")

    cost_a = float(metrics_a.get("total_cost_usd") or 0.0)
    cost_b = float(metrics_b.get("total_cost_usd") or 0.0)
    if cost_a > 0 and (cost_b - cost_a) / cost_a > cfg["max_cost_increase_ratio"]:
        if verdict == "PASS":
            verdict = "WARN"
        ratio = (cost_b - cost_a) / cost_a
        reasons.append(f"总成本上升 {ratio:.1%}（${cost_a:.6f} → ${cost_b:.6f}）")

    # 5 桶变化：负数表示该类错误减少（变好），正数表示新增错误（退化）
    eb_a = (metrics_a.get("error_buckets") or {}).get("counts") or {}
    eb_b = (metrics_b.get("error_buckets") or {}).get("counts") or {}
    error_bucket_delta = {
        k: int(eb_b.get(k, 0)) - int(eb_a.get(k, 0))
        for k in ERROR_BUCKET_LABELS
    }

    if not reasons:
        reasons.append("所有核心指标与回归门禁均通过，可安全放行。")

    raw_key = f"{exp_a_id}:{exp_b_id}:{verdict}:{pr_delta}:{reg_count}"
    dedup_key = hashlib.sha1(raw_key.encode("utf-8")).hexdigest()[:16]
    return {
        "verdict": verdict,
        "reasons": reasons,
        "error_bucket_delta": error_bucket_delta,
        "dedup_key": dedup_key,
    }


async def send_idempotent_alert(
    gate_result: dict[str, Any],
    *,
    webhook_url: str | None = None,
    exp_a_name: str = "Baseline",
    exp_b_name: str = "Candidate",
) -> dict[str, Any]:
    """幂等发送回归告警（同一 dedup_key 只发一次；未配 webhook 时返回模拟回执）。"""
    dedup_key = str(gate_result.get("dedup_key") or "")
    verdict = str(gate_result.get("verdict") or "PASS")
    if verdict == "PASS":
        return {"sent": False, "skipped_reason": "verdict_is_pass", "dedup_key": dedup_key}
    if dedup_key in _SENT_ALERT_KEYS:
        return {"sent": False, "skipped_reason": "duplicate_dedup_key", "dedup_key": dedup_key}

    summary_text = (
        f"[AgentLens 回归门禁 {verdict}] {exp_a_name} -> {exp_b_name}\n"
        + "\n".join(f"- {r}" for r in (gate_result.get("reasons") or []))
    )
    payload = {
        "msgtype": "markdown",
        "markdown": {"content": summary_text},
        "text": {"content": summary_text},
        "agentlens_gate": gate_result,
    }

    if webhook_url:
        try:
            async with httpx.AsyncClient(timeout=8.0) as client:
                resp = await client.post(webhook_url, json=payload)
                resp.raise_for_status()
        except Exception as exc:
            logger.warning("agentlens alert webhook failed: %s", exc)
            return {"sent": False, "error": str(exc), "dedup_key": dedup_key}

    _SENT_ALERT_KEYS.add(dedup_key)
    return {
        "sent": True,
        "delivered_via": "webhook" if webhook_url else "dry_run",
        "dedup_key": dedup_key,
        "message": summary_text,
    }
