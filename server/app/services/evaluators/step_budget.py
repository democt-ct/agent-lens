# -*- coding: utf-8 -*-
"""step_budget 评分器（施工方案 §3.2 第 2 条）。

- 统计 tool + retrieval 总步数，超过 max_steps 判 FAIL。
  max_steps 取值优先级：item.metadata.max_steps > C 桶默认 1 > 配置 default_max_steps（默认 6）。
- 死循环检测：相邻 3 个工具 Span 的 (name, 规范化 input) 完全相同 → FAIL，loop_detected=true。
"""

import json

from server.app.services.evaluators.base import EvalResult

_TOOL_SPAN_TYPES = ("tool", "retrieval")


def normalize_input(value) -> str:
    """输入规范化：JSON 稳定序列化（键排序），任何类型都能比。"""
    return json.dumps(value, ensure_ascii=False, sort_keys=True, default=str)


class StepBudgetEvaluator:
    name = "step_budget"

    def __init__(self, config: dict | None = None) -> None:
        config = config or {}
        try:
            self.default_max_steps = max(1, int(config.get("default_max_steps") or 6))
        except (TypeError, ValueError):
            self.default_max_steps = 6
        self.detect_loop = bool(config.get("detect_loop", True))

    def _max_steps_for(self, item: dict) -> tuple[int, str]:
        """返回 (max_steps, 来源说明)。"""
        metadata = item.get("metadata") or {}
        raw = metadata.get("max_steps") if isinstance(metadata, dict) else None
        if raw is not None:
            try:
                return max(1, int(raw)), "metadata.max_steps"
            except (TypeError, ValueError):
                pass  # 元数据里不是数字就往下走默认规则，不猜
        if str(item.get("bucket") or "").startswith("C"):
            return 1, "c_bucket_default"
        return self.default_max_steps, "config_default"

    async def evaluate(self, item: dict, spans: list[dict], final_output: str | None) -> EvalResult:
        tool_spans = [s for s in spans if s.get("span_type") in _TOOL_SPAN_TYPES]
        steps = len(tool_spans)
        max_steps, source = self._max_steps_for(item)
        details: dict = {
            "steps": steps,
            "max_steps": max_steps,
            "max_steps_source": source,
            "loop_detected": False,
        }

        # 死循环检测优先：连续 3 次相同 (name, 规范化 input)
        if self.detect_loop and steps >= 3:
            keys = [(s.get("name"), normalize_input(s.get("input"))) for s in tool_spans]
            for i in range(len(keys) - 2):
                if keys[i] == keys[i + 1] == keys[i + 2]:
                    details["loop_detected"] = True
                    return EvalResult(
                        self.name, False, 0.0,
                        f"检测到死循环：连续 3 次相同调用 ({keys[i][0]}, {keys[i][1][:50]}…)",
                        details,
                    )

        if steps > max_steps:
            return EvalResult(
                self.name, False, 0.0,
                f"步数 {steps} 超过上限 {max_steps}（来源：{source}）",
                details,
            )
        return EvalResult(self.name, True, 1.0, f"步数 {steps}/{max_steps} 合规", details)
