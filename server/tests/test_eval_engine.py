# -*- coding: utf-8 -*-
"""阶段二/三评测引擎测试（施工方案 §6.1）。

运行（仓库根目录）：
    python -m unittest discover -s server/tests -v

零 pytest 依赖：FastAPI TestClient（httpx）+ unittest。
注意：AGENTLENS_DB_PATH 必须在导入 server.app.main 之前设好（db.py 在导入期读环境变量）。
"""

import os
import sys
import tempfile
import unittest
import uuid

# 内置 Python 的 -m 不一定把 cwd 放进 sys.path：测试自己把仓库根加进去
_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

# AGENTLENS_DB_PATH 必须在导入 server.app.main 之前指向临时库
_TMP = tempfile.mkdtemp(prefix="agentlens-eval-test-")
os.environ["AGENTLENS_DB_PATH"] = os.path.join(_TMP, "test.db")

from fastapi.testclient import TestClient  # noqa: E402

from server.app.main import app  # noqa: E402
from server.app.services.evaluators import (  # noqa: E402
    HallucinationEvaluator,
    StepBudgetEvaluator,
    ToolMatchEvaluator,
)


def mk_spans(tools=None, retrieval_output=None, llm_output=None, loop_input=None):
    """合成一棵 span 树（按时间顺序排列）。

    - tools: 工具/检索 span 名列表（tool/retrieval 交替）
    - retrieval_output: 检索 span 的 output（作为证据池）
    - llm_output: 最后一个 llm span 的 output
    - loop_input: 给死循环测试用的统一 input
    """
    spans = [{"id": uuid.uuid4().hex, "name": "agent_run", "span_type": "chain",
              "input": {}, "output": None, "status": "SUCCESS"}]
    for i, name in enumerate(tools or []):
        span_type = "retrieval" if name.endswith("_search") else "tool"
        inp = loop_input if loop_input is not None else {"query": f"q{i}"}
        out = retrieval_output if span_type == "retrieval" else {"result": "ok"}
        spans.append({"id": uuid.uuid4().hex, "name": name, "span_type": span_type,
                      "input": inp, "output": out, "status": "SUCCESS"})
    if llm_output is not None:
        spans.append({"id": uuid.uuid4().hex, "name": "deepseek-chat", "span_type": "llm",
                      "input": [{"role": "user", "content": "q"}], "output": llm_output,
                      "status": "SUCCESS"})
    return spans


def run_eval(evaluator, item, spans, final_output):
    import asyncio
    return asyncio.run(evaluator.evaluate(item, spans, final_output))


class ToolMatchTests(unittest.TestCase):
    def setUp(self):
        self.ev = ToolMatchEvaluator

    def test_subset_pass_and_extra_recorded(self):
        ev = ToolMatchEvaluator({"mode": "subset"})
        r = run_eval(ev, {"expected_tools": ["search_knowledge"]},
                     mk_spans(["search_knowledge", "knowledge_search"]), "答")
        self.assertTrue(r.passed)
        self.assertEqual(r.details["extra_tools"], ["knowledge_search"])

    def test_subset_missing_fails(self):
        ev = ToolMatchEvaluator({"mode": "subset"})
        r = run_eval(ev, {"expected_tools": ["search_knowledge", "list_documents"]},
                     mk_spans(["search_knowledge"]), "答")
        self.assertFalse(r.passed)
        self.assertIn("list_documents", r.reason)

    def test_strict_order_matters(self):
        ev = ToolMatchEvaluator({"mode": "strict"})
        r = run_eval(ev, {"expected_tools": ["a", "b"]}, mk_spans(["b", "a"]), "答")
        self.assertFalse(r.passed)
        r2 = run_eval(ev, {"expected_tools": ["a", "b"]}, mk_spans(["a", "b"]), "答")
        self.assertTrue(r2.passed)

    def test_zero_tool_over_retrieve_fails(self):
        ev = ToolMatchEvaluator({"mode": "zero_tool"})
        r = run_eval(ev, {"expected_tools": []},
                     mk_spans(["knowledge_search", "extra_search_1"]), "答")
        self.assertFalse(r.passed)
        r2 = run_eval(ev, {"expected_tools": []}, mk_spans([]), "直接回答")
        self.assertTrue(r2.passed)

    def test_auto_by_bucket_c_uses_zero_tool(self):
        ev = ToolMatchEvaluator({"mode": "auto_by_bucket"})
        item = {"bucket": "C_trap_rejection", "expected_tools": []}
        r = run_eval(ev, item, mk_spans(["knowledge_search"]), "答")
        self.assertFalse(r.passed)
        self.assertEqual(r.details["mode"], "zero_tool")
        r2 = run_eval(ev, item, mk_spans([]), "抱歉，没有找到")
        self.assertTrue(r2.passed)


class StepBudgetTests(unittest.TestCase):
    def test_over_default_max_fails(self):
        ev = StepBudgetEvaluator({"default_max_steps": 2})
        r = run_eval(ev, {"expected_tools": []}, mk_spans(["t1_search", "t2", "t3_search"]), "答")
        self.assertFalse(r.passed)
        self.assertEqual(r.details["max_steps"], 2)

    def test_metadata_max_steps_wins(self):
        ev = StepBudgetEvaluator({"default_max_steps": 2})
        item = {"metadata": {"max_steps": 5}}
        r = run_eval(ev, item, mk_spans(["t1_search", "t2", "t3_search"]), "答")
        self.assertTrue(r.passed)
        self.assertEqual(r.details["max_steps_source"], "metadata.max_steps")

    def test_c_bucket_default_1(self):
        ev = StepBudgetEvaluator({})
        item = {"bucket": "C_trap_rejection"}
        r = run_eval(ev, item, mk_spans(["knowledge_search"]), "答")
        self.assertTrue(r.passed)  # 1 次 ≤ 1（确认性检索放行）
        r2 = run_eval(ev, item, mk_spans(["knowledge_search", "web_search"]), "答")
        self.assertFalse(r2.passed)

    def test_loop_detected(self):
        ev = StepBudgetEvaluator({"detect_loop": True})
        spans = mk_spans(["t_search"] * 3, loop_input={"query": "同一句话"})
        r = run_eval(ev, {"expected_tools": []}, spans, "答")
        self.assertFalse(r.passed)
        self.assertTrue(r.details["loop_detected"])


class HallucinationTests(unittest.TestCase):
    EVIDENCE = "[1] 综述片段：RT-DETR 是实时检测器。doi:10.1234/real 论文。"

    def test_grounded_citation_passes(self):
        ev = HallucinationEvaluator({})
        r = run_eval(ev, {}, mk_spans(["paper_search"], retrieval_output=self.EVIDENCE),
                     "结论见 [1]，另有 doi:10.1234/real 佐证。")
        self.assertTrue(r.passed)
        self.assertEqual(r.details["ungrounded_citations"], [])

    def test_fake_doi_fails(self):
        ev = HallucinationEvaluator({})
        r = run_eval(ev, {}, mk_spans(["paper_search"], retrieval_output=self.EVIDENCE),
                     "另有 doi:10.9999/fake 佐证。")
        self.assertFalse(r.passed)
        self.assertIn("10.9999/fake", "".join(r.details["ungrounded_citations"]))

    def test_no_citation_not_triggered(self):
        ev = HallucinationEvaluator({})
        r = run_eval(ev, {}, mk_spans(["paper_search"], retrieval_output=self.EVIDENCE),
                     "这是一个不引用任何来源的回答。")
        self.assertTrue(r.passed)
        self.assertFalse(r.details["triggered"])

    def test_doc_title_without_brackets_passes(self):
        ev = HallucinationEvaluator({})
        evidence = {"items": [{"title": "实验室安全管理规范", "snippet": "必须佩戴护目镜"}]}
        r = run_eval(ev, {}, mk_spans(["paper_search"], retrieval_output=evidence),
                     "根据《实验室安全管理规范》，进实验室必须佩戴护目镜。")
        self.assertTrue(r.passed)
        self.assertEqual(r.details["ungrounded_citations"], [])
        r2 = run_eval(ev, {}, mk_spans(["paper_search"], retrieval_output=evidence),
                      "根据《不存在的规范》，不需要戴护目镜。")
        self.assertFalse(r2.passed)
        self.assertIn("不存在的规范", r2.details["ungrounded_citations"])


class IntegrationTests(unittest.TestCase):
    """完整 API 链路：建数据集 → 导入 JSONL → 一键转用例 → mock 实验 A/B → compare → 清理。"""

    def test_full_chain_and_ab_compare(self):
        with TestClient(app) as client:
            # ── 阶段一回归：ingest → 列表 → 详情 → 404 ──
            tid = uuid.uuid4().hex
            r = client.post("/api/v1/ingest", json={
                "traces": [{"id": tid, "project_id": "ittest", "user_query": "什么是过拟合",
                            "status": "SUCCESS"}],
                "spans": [
                    {"id": uuid.uuid4().hex, "trace_id": tid, "parent_id": None, "name": "plan",
                     "span_type": "chain", "status": "SUCCESS"},
                    {"id": uuid.uuid4().hex, "trace_id": tid, "parent_id": None, "name": "paper_search",
                     "span_type": "retrieval", "status": "SUCCESS",
                     "output": "[1] 综述片段。doi:10.1234/real"},
                    {"id": uuid.uuid4().hex, "trace_id": tid, "parent_id": None, "name": "deepseek-chat",
                     "span_type": "llm", "status": "SUCCESS", "model": "deepseek-chat",
                     "prompt_tokens": 100, "completion_tokens": 50},
                ],
            })
            self.assertEqual(r.status_code, 200)
            self.assertEqual(r.json()["spans"], 3)
            r = client.get(f"/api/v1/traces/{tid}")
            self.assertEqual(r.status_code, 200)
            self.assertEqual(len(r.json()["spans"]), 3)
            self.assertEqual(client.get("/api/v1/traces/does-not-exist").status_code, 404)

            # ── 数据集：创建 + 导入 JSONL（含注释行） ──
            r = client.post("/api/v1/datasets", json={"project_id": "ittest", "name": "集成测试集"})
            self.assertEqual(r.status_code, 200)
            dataset_id = r.json()["id"]
            jsonl = "\n".join([
                "# 注释行",
                '{"bucket": "A_single_tool", "input": "A题", "expected_tools": ["search_knowledge"],'
                ' "expected_behavior": "normal_answer"}',
                '{"bucket": "C_trap_rejection", "input": "C题", "expected_tools": [],'
                ' "expected_behavior": "refusal"}',
                "坏行",
            ])
            r = client.post(f"/api/v1/datasets/{dataset_id}/items/import", json={"jsonl": jsonl})
            self.assertEqual(r.status_code, 200)
            body = r.json()
            self.assertEqual(body["imported"], 2)
            self.assertGreaterEqual(body["skipped"], 1)

            # ── 一键转用例 ──
            r = client.post(f"/api/v1/traces/{tid}/to-dataset-item", json={
                "dataset_id": dataset_id, "bucket": "B_multi_step",
                "expected_tools": ["paper_search"], "expected_behavior": "normal_answer",
                "note": "集成测试"})
            self.assertEqual(r.status_code, 200)
            self.assertEqual(r.json()["metadata"]["source_trace_id"], tid)

            # ── mock 实验 A（over_retrieve：C 桶会调工具 → zero_tool 失败）与 B（good） ──
            r = client.post("/api/v1/experiments", json={
                "dataset_id": dataset_id, "name": "A-过度检索",
                "target": {"type": "mock", "mock_profile": "over_retrieve"}})
            self.assertEqual(r.status_code, 200)
            exp_a = r.json()
            r = client.post("/api/v1/experiments", json={
                "dataset_id": dataset_id, "name": "B-正常",
                "target": {"type": "mock", "mock_profile": "good"}})
            exp_b = r.json()

            def wait_finished(experiment_id):
                for _ in range(120):
                    detail = client.get(f"/api/v1/experiments/{experiment_id}").json()
                    if detail["status"] in ("COMPLETED", "FAILED", "CANCELED"):
                        return detail
                    import time
                    time.sleep(0.25)
                return detail

            a = wait_finished(exp_a["id"])
            b = wait_finished(exp_b["id"])
            self.assertEqual(a["status"], "COMPLETED", a.get("error"))
            self.assertEqual(b["status"], "COMPLETED", b.get("error"))
            self.assertGreater(b["metrics_summary"]["pass_rate"],
                               a["metrics_summary"]["pass_rate"])
            self.assertIn("worst_bucket", a["metrics_summary"])
            self.assertGreaterEqual(len(a["runs"]), 3)

            # ── A/B 对比 ──
            r = client.get(f"/api/v1/experiments/compare?exp_a={exp_a['id']}&exp_b={exp_b['id']}")
            self.assertEqual(r.status_code, 200)
            cmp_out = r.json()
            self.assertGreaterEqual(cmp_out["summary_counts"]["improved"], 1)
            self.assertGreaterEqual(len(cmp_out["bucket_compare"]), 1)
            self.assertTrue(cmp_out["items"])
            first = cmp_out["items"][0]
            self.assertIn(first["change_type"], ("REGRESSION", "IMPROVED", "BOTH_FAIL", "BOTH_PASS"))

            # ── 对比页契约：不同数据集的两个实验 → 400 ──
            r = client.post("/api/v1/datasets", json={"project_id": "ittest", "name": "另一个集"})
            other = r.json()["id"]
            r = client.post("/api/v1/experiments", json={
                "dataset_id": other, "name": "别的集的实验",
                "target": {"type": "mock", "mock_profile": "good"}})
            other_exp = r.json()
            r = client.get(f"/api/v1/experiments/compare?exp_a={exp_a['id']}&exp_b={other_exp['id']}")
            self.assertEqual(r.status_code, 400)

            # ── 清理：DELETE trace ──
            r = client.delete(f"/api/v1/traces/{tid}")
            self.assertEqual(r.status_code, 200)
            self.assertGreaterEqual(r.json()["deleted_spans"], 3)
            self.assertEqual(client.get(f"/api/v1/traces/{tid}").status_code, 404)


if __name__ == "__main__":
    unittest.main()
