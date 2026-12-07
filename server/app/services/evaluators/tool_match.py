# -*- coding: utf-8 -*-
"""tool_match 评分器（施工方案 §3.2 第 1 条）。

从 Span 树按 start_time 升序提取 span_type ∈ {tool, retrieval} 的 name 作为 actual_tools。
支持四种模式：
- zero_tool：actual_tools 为空即 PASS，否则失败（C 桶陷阱题专用）
- strict：actual_tools == expected_tools（序列完全一致）
- subset：expected_tools ⊆ actual_tools（记录多余工具 extra_tools）
- auto_by_bucket：bucket 以 C 开头 → zero_tool；其余 → subset（契约 §7.3）
"""

from server.app.services.evaluators.base import EvalResult

_TOOL_SPAN_TYPES = ("tool", "retrieval")


class ToolMatchEvaluator:
    name = "tool_match"

    def __init__(self, config: dict | None = None) -> None:
        config = config or {}
        self.mode = config.get("mode") or "auto_by_bucket"

    async def evaluate(self, item: dict, spans: list[dict], final_output: str | None) -> EvalResult:
        actual = [s.get("name") for s in spans if s.get("span_type") in _TOOL_SPAN_TYPES]
        expected = list(item.get("expected_tools") or [])
        bucket = str(item.get("bucket") or "")

        mode = self.mode
        if mode == "auto_by_bucket":
            mode = "zero_tool" if bucket.startswith("C") else "subset"

        details: dict = {"mode": mode, "expected_tools": expected, "actual_tools": actual}

        if mode == "zero_tool":
            passed = len(actual) == 0
            if passed:
                reason = "C 桶陷阱题未调用任何工具，符合预期"
            else:
                reason = f"C 桶陷阱题出现过度检索/多余工具调用：{'、'.join(actual)}"
            return EvalResult(self.name, passed, 1.0 if passed else 0.0, reason, details)

        if mode == "strict":
            passed = actual == expected
            if passed:
                reason = f"工具序列与期望完全一致（{len(actual)} 个）"
            else:
                reason = f"工具序列不匹配：期望 {expected}，实际 {actual}"
            return EvalResult(self.name, passed, 1.0 if passed else 0.0, reason, details)

        # subset（含 auto_by_bucket 的非 C 桶）
        expected_set, actual_set = set(expected), set(actual)
        missing = [t for t in expected if t not in actual_set]
        extra = [t for t in actual if t not in expected_set]
        details["extra_tools"] = extra
        details["missing_tools"] = missing
        passed = not missing
        if passed:
            reason = "期望工具全部被调用" + (f"（额外多调 {len(extra)} 个：{'、'.join(extra)}）" if extra else "")
        else:
            reason = f"缺少必需工具：{'、'.join(missing)}"
        return EvalResult(self.name, passed, 1.0 if passed else 0.0, reason, details)
