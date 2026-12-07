# -*- coding: utf-8 -*-
"""hallucination 评分器（施工方案 §3.2 第 3 条）——证据链反向溯源。

- 仅当回答包含引用特征时触发校验：[1] 编号、10.xxxx/... DOI、《文档名》。
- 证据池 = 同 Trace 下所有 retrieval span 的 output 文本拼接。
- 引用在证据池中找不到 → passed=False，details.ungrounded_citations 列出具体幻觉引用。
"""

import json
import re

from server.app.services.evaluators.base import EvalResult

_RE_INDEX = re.compile(r"\[(\d{1,3})\]")
_RE_ANCHOR = re.compile(r"\[([A-Za-z0-9_-]{2,64}(?:#p\d+)?#c\d+)\]")
_RE_DOI = re.compile(r"10\.\d{4,9}/[^\s\"'<>，。；）)\]}]+")
_RE_DOC = re.compile(r"《([^》]{1,100})》")


def _strip_trailing(value: str) -> str:
    """DOI 抓取时可能带句尾标点，去掉再比对。"""
    return value.rstrip(".,;。；）)]}，")


class HallucinationEvaluator:
    name = "hallucination"

    def __init__(self, config: dict | None = None) -> None:
        self.config = config or {}

    def _extract_citations(self, text: str) -> list[dict]:
        """从回答里抽取引用特征；去重并保持出现顺序。"""
        found: list[dict] = []
        seen: set[str] = set()

        def push(kind: str, value: str) -> None:
            if value and value not in seen:
                seen.add(value)
                found.append({"kind": kind, "value": value})

        for m in _RE_INDEX.finditer(text):
            push("index", m.group(1))
        for m in _RE_ANCHOR.finditer(text):
            push("anchor", m.group(1))
        for m in _RE_DOI.finditer(text):
            push("doi", _strip_trailing(m.group(0)))
        for m in _RE_DOC.finditer(text):
            push("doc", m.group(1))
        return found

    @staticmethod
    def _evidence_pool(spans: list[dict]) -> str:
        parts: list[str] = []
        for s in spans:
            if s.get("span_type") != "retrieval" or s.get("output") is None:
                continue
            out = s["output"]
            if not isinstance(out, str):
                out = json.dumps(out, ensure_ascii=False, default=str)
            parts.append(out)
        return "\n".join(parts)

    def _needle_for(self, citation: dict) -> str:
        kind, value = citation["kind"], citation["value"]
        if kind == "index":
            return f"[{value}]"
        if kind == "anchor":
            return f"[{value}]"
        if kind == "doc":
            return value  # 文档名原文比对（检索结果 JSON 的 title 通常不带《》书名号）
        return value  # doi 原文比对

    async def evaluate(self, item: dict, spans: list[dict], final_output: str | None) -> EvalResult:
        text = final_output or ""
        citations = self._extract_citations(text)
        if not citations:
            return EvalResult(self.name, True, 1.0, "回答未包含引用特征，不触发反幻觉校验",
                              {"triggered": False, "citations": [], "ungrounded_citations": []})

        pool = self._evidence_pool(spans)
        ungrounded: list[str] = []
        for c in citations:
            if self._needle_for(c) not in pool:
                ungrounded.append(c["value"])

        details = {
            "triggered": True,
            "citations": [c["value"] for c in citations],
            "evidence_pool_chars": len(pool),
            "ungrounded_citations": ungrounded,
        }
        if ungrounded:
            shown = "、".join(ungrounded[:5])
            return EvalResult(self.name, False, 0.0,
                              f"发现 {len(ungrounded)} 处无证据引用：{shown}", details)
        return EvalResult(self.name, True, 1.0, "全部引用均可在检索证据池中溯源", details)
