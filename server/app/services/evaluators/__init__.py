# -*- coding: utf-8 -*-
"""评分器集合（施工方案 §3.2）：tool_match / step_budget / hallucination / llm_judge。"""

from server.app.services.evaluators.base import EVALUATOR_ORDER, EvalResult
from server.app.services.evaluators.deterministic_assert import DeterministicAssertEvaluator
from server.app.services.evaluators.hallucination import HallucinationEvaluator
from server.app.services.evaluators.llm_judge import LLMJudgeEvaluator
from server.app.services.evaluators.self_correction import SelfCorrectionEvaluator
from server.app.services.evaluators.step_budget import StepBudgetEvaluator
from server.app.services.evaluators.tool_match import ToolMatchEvaluator

__all__ = [
    "EVALUATOR_ORDER",
    "EvalResult",
    "ToolMatchEvaluator",
    "StepBudgetEvaluator",
    "HallucinationEvaluator",
    "DeterministicAssertEvaluator",
    "SelfCorrectionEvaluator",
    "LLMJudgeEvaluator",
    "build_evaluators",
]


def build_evaluators(config: dict | None) -> list:
    """按 EvaluatorConfig 构建启用的评分器实例（顺序固定，见 base.EVALUATOR_ORDER）。

    默认值按契约 §2.4：tool_match / step_budget / hallucination 默认启用，llm_judge 默认关闭。
    """
    config = config or {}

    def _enabled(section: dict, default: bool) -> bool:
        return bool(section.get("enabled", default)) if isinstance(section, dict) else default

    tool_match_cfg = config.get("tool_match") or {}
    step_budget_cfg = config.get("step_budget") or {}
    hallucination_cfg = config.get("hallucination") or {}
    det_assert_cfg = config.get("deterministic_assert") or {}
    self_corr_cfg = config.get("self_correction") or {}
    llm_judge_cfg = config.get("llm_judge") or {}

    out: list = []
    if _enabled(tool_match_cfg, True):
        out.append(ToolMatchEvaluator(tool_match_cfg))
    if _enabled(step_budget_cfg, True):
        out.append(StepBudgetEvaluator(step_budget_cfg))
    if _enabled(hallucination_cfg, True):
        out.append(HallucinationEvaluator(hallucination_cfg))
    if _enabled(det_assert_cfg, True):
        out.append(DeterministicAssertEvaluator(det_assert_cfg))
    if _enabled(self_corr_cfg, True):
        out.append(SelfCorrectionEvaluator(self_corr_cfg))
    if _enabled(llm_judge_cfg, False):
        out.append(LLMJudgeEvaluator(llm_judge_cfg))
    return out
