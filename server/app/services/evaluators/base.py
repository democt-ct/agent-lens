# -*- coding: utf-8 -*-
"""评分器公共定义（施工方案 §3.2）。

EvalResult 是四类评分器的统一返回结构（契约 §7.3）：
- passed / score / reason / details
- 聚合口径：failure_reason 取第一个 passed=false 的 reason；
  score = 各（未降级）评分器得分的均值；pass/fail 型得分 1.0/0.0，llm_judge 为 score/5
"""

from dataclasses import dataclass, field


@dataclass
class EvalResult:
    """单个评分器的判定结果。

    details.degraded = True 表示该评分器本次不可用已降级跳过（如 llm_judge 调用失败），
    聚合时既不计入得分均值，也不影响 pass/fail（评分器故障不拖垮整批）。
    """

    name: str
    passed: bool
    score: float
    reason: str
    details: dict = field(default_factory=dict)


# 评分器固定执行顺序（决定 failure_reason 取谁）
EVALUATOR_ORDER = (
    "tool_match",
    "step_budget",
    "hallucination",
    "deterministic_assert",
    "self_correction",
    "llm_judge",
)
