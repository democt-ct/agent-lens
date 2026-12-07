# -*- coding: utf-8 -*-
"""模型单价表（契约 §3）：启动时读 server/app/pricing.json，按 token 计算成本。

匹配规则（契约 §1.2 第 4 条）：model 去空格、转小写；带 / 前缀的取最后一段再匹配；
查不到 → cost = 0，不报错。

cost_usd = (prompt_tokens * input + completion_tokens * output) / 1_000_000 / cny_per_usd
"""

import json
from pathlib import Path

# 单价表与应用同目录（契约 §5：server/app/pricing.json）
PRICING_FILE = Path(__file__).resolve().parent / "pricing.json"

_data: dict | None = None


def prewarm() -> None:
    """启动时加载单价表；文件缺失或 JSON 非法直接抛异常，让问题在启动期暴露。"""
    _load()


def _load() -> dict:
    global _data
    if _data is None:
        with open(PRICING_FILE, "r", encoding="utf-8") as f:
            _data = json.load(f)
    return _data


def normalize_model(model: str | None) -> str | None:
    """契约 §1.2 第 4 条：去空格、转小写，带 / 的取最后一段（如 dashscope/qwen-plus → qwen-plus）。"""
    if not model:
        return None
    name = model.strip().lower()
    if "/" in name:
        name = name.rsplit("/", 1)[-1]
    return name or None


def calc_cost(model: str | None, prompt_tokens: float, completion_tokens: float) -> float:
    """按单价表算成本；模型未收录或缺 model → 0.0，不报错。"""
    data = _load()
    name = normalize_model(model)
    if not name:
        return 0.0
    entry = (data.get("models") or {}).get(name)
    if not entry:
        return 0.0
    cny_per_usd = float(data.get("cny_per_usd") or 7.2)
    rate_in = float(entry.get("input") or 0.0)
    rate_out = float(entry.get("output") or 0.0)
    return (prompt_tokens * rate_in + completion_tokens * rate_out) / 1_000_000 / cny_per_usd
