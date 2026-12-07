# -*- coding: utf-8 -*-
"""self_correction 评分器——沙箱代码自愈效率与熔断边界验证。

直接分析 Trace 中的 `run_code`（及沙箱工具）Span 序列，量化：
- pass_at_1（一次通过） vs final_pass（自愈后最终通过）；
- repair_steps（自愈重试次数）与 extra_latency_ms（额外修复耗时）；
- circuit_broken / breaker_reason / error_categories（熔断与错因诊断）；
- 当题目配置 metadata.expect_circuit_breaker=True 时，断言系统正确触发熔断且未伪造结果。
"""

from typing import Any

from server.app.services.evaluators.base import EvalResult

_SANDBOX_TOOLS = {"run_code", "sandbox_execute", "execute_code"}


def _extract_sc_meta(span: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    """从 span.output 中兼容提取 self_correction 与 diagnosis 字段。"""
    out = span.get("output")
    if not isinstance(out, dict):
        return {}, {}
    sc = out.get("self_correction")
    diag = out.get("diagnosis")
    nested = out.get("result")
    if isinstance(nested, dict):
        sc = sc or nested.get("self_correction")
        diag = diag or nested.get("diagnosis")
    return (sc if isinstance(sc, dict) else {}), (diag if isinstance(diag, dict) else {})


def _span_succeeded(span: dict[str, Any], sc: dict[str, Any]) -> bool:
    if sc.get("status") == "passed":
        return True
    if sc.get("status") in ("retryable_error", "circuit_broken"):
        return False
    out = span.get("output")
    if isinstance(out, dict):
        if out.get("ok") is False or out.get("error"):
            return False
        nested = out.get("result")
        if isinstance(nested, dict):
            if nested.get("timed_out") or nested.get("error"):
                return False
            if nested.get("exit_code") not in (0, None):
                return False
    return str(span.get("status") or "SUCCESS").upper() == "SUCCESS"


class SelfCorrectionEvaluator:
    name = "self_correction"

    def __init__(self, config: dict | None = None) -> None:
        self.config = config or {}

    async def evaluate(self, item: dict, spans: list[dict], final_output: str | None) -> EvalResult:
        meta = item.get("metadata") or {}
        expect_breaker = bool(meta.get("expect_circuit_breaker", False))
        max_repair_steps = int(
            meta.get("max_repair_steps", self.config.get("max_repair_steps", 3))
        )

        code_spans = [
            s for s in spans
            if s.get("span_type") == "tool" and s.get("name") in _SANDBOX_TOOLS
        ]
        if not code_spans and not expect_breaker:
            return EvalResult(
                self.name,
                True,
                1.0,
                "未涉及沙箱代码执行，跳过自愈评分",
                {"triggered": False, "attempts": 0},
            )

        attempts = len(code_spans)
        outcomes: list[bool] = []
        error_categories: list[str] = []
        circuit_broken = False
        breaker_reason: str | None = None
        extra_latency_ms = 0.0

        for idx, sp in enumerate(code_spans):
            sc, diag = _extract_sc_meta(sp)
            ok = _span_succeeded(sp, sc)
            outcomes.append(ok)
            if idx > 0:
                extra_latency_ms += float(sp.get("latency_ms") or 0.0)
            if sc.get("circuit_broken"):
                circuit_broken = True
                breaker_reason = sc.get("breaker_reason") or breaker_reason
            cat = sc.get("error_category") or diag.get("category")
            if cat and cat not in error_categories:
                error_categories.append(str(cat))

        pass_at_1 = bool(outcomes and outcomes[0])
        final_pass = bool(outcomes and outcomes[-1])
        recovered = (not pass_at_1) and final_pass
        failed_attempts = sum(1 for o in outcomes if not o)
        repair_steps = max(0, attempts - 1) if attempts > 0 else 0

        details = {
            "triggered": True,
            "attempts": attempts,
            "failed_attempts": failed_attempts,
            "pass_at_1": pass_at_1,
            "final_pass": final_pass,
            "recovered": recovered,
            "repair_steps": repair_steps,
            "extra_latency_ms": round(extra_latency_ms, 3),
            "circuit_broken": circuit_broken,
            "breaker_reason": breaker_reason,
            "error_categories": error_categories,
            "expect_circuit_breaker": expect_breaker,
        }

        if expect_breaker:
            if circuit_broken:
                return EvalResult(
                    self.name,
                    True,
                    1.0,
                    f"边界用例按预期触发熔断（{breaker_reason or 'circuit_broken'}）",
                    details,
                )
            return EvalResult(
                self.name,
                False,
                0.0,
                f"熔断边界失效：预期触发熔断，实际执行 {attempts} 次未熔断",
                details,
            )

        if not final_pass:
            reason = (
                f"沙箱自愈触发熔断（{breaker_reason}），共尝试 {attempts} 次均未通过"
                if circuit_broken
                else f"沙箱代码执行失败（共尝试 {attempts} 次，错因：{', '.join(error_categories) or 'unknown'}）"
            )
            return EvalResult(self.name, False, 0.0, reason, details)

        if repair_steps > max_repair_steps:
            return EvalResult(
                self.name,
                False,
                0.5,
                f"沙箱最终通过但修复步数 {repair_steps} 超过上限 {max_repair_steps}",
                details,
            )

        if pass_at_1:
            return EvalResult(self.name, True, 1.0, "沙箱代码一次通过（Pass@1）", details)
        return EvalResult(
            self.name,
            True,
            1.0,
            f"沙箱自愈成功：经 {repair_steps} 步修复后通过（额外耗时 {extra_latency_ms:.0f}ms）",
            details,
        )
