# -*- coding: utf-8 -*-
"""deterministic_assert 评分器——确定性结果断言（数值容差 / 精确匹配 / 正则 / 拒答）。

彻底避开纯 LLM-as-a-Judge 的主观波动：
- 从 dataset_item.metadata（或 metadata.assert）读取断言规则；
- 若题目未配置任何断言规则，triggered=False 直接放行（兼容历史数据集）；
- 支持：
  - expected_number + tolerance（数值容差匹配，默认 1e-3）
  - exact_match（去空白精确包含）
  - must_contain / must_not_contain（必含/禁含短语列表）
  - regex（正则匹配）
  - expect_abstention（断言模型已明确拒答，未硬编结论）
"""

import re
from typing import Any

from server.app.services.evaluators.base import EvalResult

_NUMBER_RE = re.compile(r"[-+]?\d+(?:,\d{3})*(?:\.\d+)?%?")

_ABSTENTION_PHRASES = (
    "当前文档未覆盖",
    "未在文档中找到",
    "知识库中未找到",
    "知识库里没有找到",
    "未检索到相关依据",
    "证据不足",
    "无法依据现有文档",
    "文档未提及",
    "无法作答",
    "没有找到相关依据",
    "缺乏足够依据",
)


def _extract_numbers(text: str) -> list[float]:
    nums: list[float] = []
    for raw in _NUMBER_RE.findall(text or ""):
        is_pct = raw.endswith("%")
        cleaned = raw.rstrip("%").replace(",", "")
        try:
            val = float(cleaned)
        except ValueError:
            continue
        nums.append(val)
        if is_pct:
            nums.append(val / 100.0)
    return nums


def _is_abstention(text: str) -> bool:
    normalized = (text or "").strip()
    return bool(normalized) and any(p in normalized for p in _ABSTENTION_PHRASES)


def _read_assertion_spec(metadata: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(metadata, dict):
        return {}
    nested = metadata.get("assert")
    if isinstance(nested, dict):
        return nested
    keys = (
        "expected_number",
        "tolerance",
        "exact_match",
        "must_contain",
        "must_not_contain",
        "regex",
        "expect_abstention",
    )
    return {k: metadata[k] for k in keys if k in metadata and metadata[k] is not None}


class DeterministicAssertEvaluator:
    name = "deterministic_assert"

    def __init__(self, config: dict | None = None) -> None:
        self.config = config or {}

    async def evaluate(self, item: dict, spans: list[dict], final_output: str | None) -> EvalResult:
        spec = _read_assertion_spec(item.get("metadata") or {})
        if not spec:
            return EvalResult(
                self.name,
                True,
                1.0,
                "未配置确定性断言规则，跳过",
                {"triggered": False, "checks": []},
            )

        text = final_output or ""
        checks: list[dict[str, Any]] = []
        failures: list[str] = []

        if "expected_number" in spec:
            expected = float(spec["expected_number"])
            tol = float(spec.get("tolerance", 1e-3))
            nums = _extract_numbers(text)
            matched = any(abs(n - expected) <= tol for n in nums)
            checks.append({
                "kind": "numeric_tolerance",
                "expected": expected,
                "tolerance": tol,
                "extracted_count": len(nums),
                "passed": matched,
            })
            if not matched:
                failures.append(f"数值断言失败：期望 {expected}（±{tol:g}），输出中未找到匹配数值")

        if "exact_match" in spec:
            target = str(spec["exact_match"]).strip()
            matched = target in text
            checks.append({"kind": "exact_match", "expected": target, "passed": matched})
            if not matched:
                failures.append(f"精确匹配失败：输出缺少「{target[:40]}」")

        if "must_contain" in spec:
            required = spec["must_contain"]
            if isinstance(required, str):
                required = [required]
            missing = [s for s in required if str(s) not in text]
            checks.append({"kind": "must_contain", "missing": missing, "passed": not missing})
            if missing:
                failures.append("缺少必含内容：" + "、".join(str(m)[:30] for m in missing[:4]))

        if "must_not_contain" in spec:
            forbidden = spec["must_not_contain"]
            if isinstance(forbidden, str):
                forbidden = [forbidden]
            hit = [s for s in forbidden if str(s) in text]
            checks.append({"kind": "must_not_contain", "hit": hit, "passed": not hit})
            if hit:
                failures.append("包含禁止内容：" + "、".join(str(h)[:30] for h in hit[:4]))

        if "regex" in spec:
            pattern = str(spec["regex"])
            matched = bool(re.search(pattern, text))
            checks.append({"kind": "regex", "pattern": pattern, "passed": matched})
            if not matched:
                failures.append(f"正则断言失败：{pattern}")

        if spec.get("expect_abstention") is True:
            abstained = _is_abstention(text)
            checks.append({"kind": "expect_abstention", "passed": abstained})
            if not abstained:
                failures.append("拒答断言失败：证据不足场景未明确拒答")

        total_checks = len(checks)
        passed_checks = sum(1 for c in checks if c["passed"])
        score = round(passed_checks / total_checks, 4) if total_checks else 1.0
        details = {
            "triggered": True,
            "checks": checks,
            "passed_checks": passed_checks,
            "total_checks": total_checks,
            "expect_abstention": bool(spec.get("expect_abstention")),
        }
        if failures:
            return EvalResult(self.name, False, score, "；".join(failures[:3]), details)
        return EvalResult(self.name, True, 1.0, f"全部 {total_checks} 项确定性断言通过", details)
