# -*- coding: utf-8 -*-
"""llm_judge 评分器（施工方案 §3.2 第 4 条）——LLM-as-a-Judge，可选、默认关闭。

- httpx 调 OpenAI 兼容 /chat/completions，temperature=0，要求严格输出 JSON {"score": 1..5, "reason": "..."}。
- 归一化得分 = score/5；passed = score >= pass_threshold（默认 4）。
- 配置缺省回退环境变量：AGENTLENS_JUDGE_BASE_URL / AGENTLENS_JUDGE_API_KEY / AGENTLENS_JUDGE_MODEL。
- 任何失败（未配置 / 网络 / 输出非法）都降级：passed=True、details.degraded=True，
  聚合时既不计分也不影响 pass/fail，绝不崩掉整批。
"""

import json
import os

import httpx

from server.app.services.evaluators.base import EvalResult


def _parse_judge_json(content: str) -> dict | None:
    """宽容解析裁判输出：剥 ``` 围栏、截取首尾大括号。解析失败返回 None。"""
    if not content:
        return None
    text = content.strip()
    if text.startswith("```"):
        text = text.strip("`")
        if text.startswith("json"):
            text = text[4:]
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        data = json.loads(text[start:end + 1])
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


class LLMJudgeEvaluator:
    name = "llm_judge"

    def __init__(self, config: dict | None = None) -> None:
        config = config or {}
        self.base_url = config.get("base_url") or os.environ.get("AGENTLENS_JUDGE_BASE_URL")
        self.api_key = config.get("api_key") or os.environ.get("AGENTLENS_JUDGE_API_KEY")
        self.model = config.get("model") or os.environ.get("AGENTLENS_JUDGE_MODEL")
        try:
            self.pass_threshold = float(config.get("pass_threshold") or 4.0)
        except (TypeError, ValueError):
            self.pass_threshold = 4.0

    def _degraded(self, reason: str, error: str | None = None) -> EvalResult:
        return EvalResult(self.name, True, 0.0, reason,
                          {"degraded": True, "error": error or reason})

    async def evaluate(self, item: dict, spans: list[dict], final_output: str | None) -> EvalResult:
        if not (final_output or "").strip():
            return self._degraded("无最终输出，llm_judge 跳过")
        if not self.base_url or not self.model:
            return self._degraded("llm_judge 未配置 base_url/model，已降级跳过")

        expected_tools = list(item.get("expected_tools") or [])
        user_prompt = (
            "请对一个 AI Agent 的回答做质量评分（1-5 分）。\n"
            f"【用户输入】\n{item.get('input') or ''}\n\n"
            f"【Agent 回答】\n{final_output}\n\n"
            f"【期望调用的工具】{expected_tools or '（无特殊要求）'}\n\n"
            "从「有帮助性」和「忠实度（是否编造事实/引用）」两方面综合打分，"
            '只输出严格 JSON：{"score": 1..5 的整数, "reason": "50 字内理由"}'
        )
        payload = {
            "model": self.model,
            "messages": [{"role": "user", "content": user_prompt}],
            "temperature": 0,
        }
        headers = {"Authorization": f"Bearer {self.api_key}"} if self.api_key else {}

        try:
            async with httpx.AsyncClient(timeout=30.0) as client:
                resp = await client.post(
                    self.base_url.rstrip("/") + "/chat/completions",
                    json=payload, headers=headers,
                )
                resp.raise_for_status()
                data = resp.json()
            content = (data.get("choices") or [{}])[0].get("message", {}).get("content")
        except Exception as exc:  # 网络 / 非 2xx / 结构异常 → 降级不崩
            return self._degraded(f"llm_judge 调用失败，已降级跳过：{exc}", str(exc))

        parsed = _parse_judge_json(content or "")
        if not parsed or parsed.get("score") is None:
            return self._degraded("llm_judge 输出不是约定 JSON，已降级跳过",
                                  (content or "")[:200])
        try:
            score_1_5 = max(1, min(5, int(parsed["score"])))
        except (TypeError, ValueError):
            return self._degraded("llm_judge 的 score 不是数字，已降级跳过",
                                  (content or "")[:200])
        passed = score_1_5 >= self.pass_threshold
        return EvalResult(
            self.name, passed, score_1_5 / 5.0,
            str(parsed.get("reason") or f"裁判打分 {score_1_5}/5"),
            {"score_1_5": score_1_5, "pass_threshold": self.pass_threshold, "degraded": False},
        )
