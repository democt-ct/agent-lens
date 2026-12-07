# -*- coding: utf-8 -*-
"""企业级评测扩展测试：确定性硬断言 / 沙箱自愈评分 / 企业锚点反幻觉 / 5桶归因 / 回归门禁与幂等告警。"""

import asyncio
import os
import tempfile
import time
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

from server.app import db
from server.app.main import app
from server.app.services import root_cause
from server.app.services.evaluators.deterministic_assert import DeterministicAssertEvaluator
from server.app.services.evaluators.hallucination import HallucinationEvaluator
from server.app.services.evaluators.self_correction import SelfCorrectionEvaluator


class DeterministicAssertTests(unittest.IsolatedAsyncioTestCase):
    async def test_numeric_tolerance_and_exact_match(self):
        ev = DeterministicAssertEvaluator()
        item = {
            "metadata": {
                "assert": {
                    "expected_number": 128.5,
                    "tolerance": 0.05,
                    "must_contain": ["汇总计算结果"],
                    "must_not_contain": ["猜测"],
                }
            }
        }
        res_ok = await ev.evaluate(item, [], "汇总计算结果为 128.52 MPa。")
        self.assertTrue(res_ok.passed)
        self.assertEqual(res_ok.score, 1.0)

        res_bad = await ev.evaluate(item, [], "汇总计算结果为 999.0（猜测）。")
        self.assertFalse(res_bad.passed)
        self.assertIn("数值断言失败", res_bad.reason)

    async def test_expect_abstention(self):
        ev = DeterministicAssertEvaluator()
        item = {"metadata": {"expect_abstention": True}}
        ok = await ev.evaluate(item, [], "当前文档未覆盖该依据，建议补充对应版本手册。")
        self.assertTrue(ok.passed)
        bad = await ev.evaluate(item, [], "该型号额定电压为 380V。")
        self.assertFalse(bad.passed)
        self.assertIn("拒答断言失败", bad.reason)


class SelfCorrectionEvaluatorTests(unittest.IsolatedAsyncioTestCase):
    async def test_recovery_and_circuit_breaker_boundary(self):
        ev = SelfCorrectionEvaluator()
        spans_recover = [
            {
                "name": "run_code",
                "span_type": "tool",
                "latency_ms": 40.0,
                "output": {
                    "ok": False,
                    "self_correction": {"status": "retryable_error", "error_category": "data_schema_error"},
                },
            },
            {
                "name": "run_code",
                "span_type": "tool",
                "latency_ms": 35.0,
                "output": {
                    "ok": True,
                    "result": {"exit_code": 0, "self_correction": {"status": "passed", "recovered": True}},
                },
            },
        ]
        res = await ev.evaluate({"metadata": {}}, spans_recover, "结果 128.5")
        self.assertTrue(res.passed)
        self.assertFalse(res.details["pass_at_1"])
        self.assertTrue(res.details["final_pass"])
        self.assertTrue(res.details["recovered"])
        self.assertEqual(res.details["repair_steps"], 1)

        spans_broken = [
            {
                "name": "run_code",
                "span_type": "tool",
                "latency_ms": 30.0,
                "output": {
                    "ok": False,
                    "self_correction": {
                        "status": "circuit_broken",
                        "circuit_broken": True,
                        "breaker_reason": "same_error_stack:missing_dependency:dep001",
                        "error_category": "missing_dependency",
                    },
                },
            }
        ]
        # 边界用例：预期熔断 → 通过
        res_boundary = await ev.evaluate({"metadata": {"expect_circuit_breaker": True}}, spans_broken, "已熔断")
        self.assertTrue(res_boundary.passed)
        # 普通计算用例：熔断未产出结果 → 失败
        res_normal = await ev.evaluate({"metadata": {}}, spans_broken, "已熔断")
        self.assertFalse(res_normal.passed)


class EnterpriseAnchorHallucinationTests(unittest.IsolatedAsyncioTestCase):
    async def test_anchor_grounding(self):
        ev = HallucinationEvaluator()
        spans = [
            {
                "name": "search_knowledge",
                "span_type": "retrieval",
                "output": {"matches": [{"citation_anchor": "[spec01#p3#c1]", "content": "限值 1.25 MPa"}]},
            }
        ]
        ok = await ev.evaluate({}, spans, "依据规范 [spec01#p3#c1]，限值为 1.25 MPa。")
        self.assertTrue(ok.passed)
        bad = await ev.evaluate({}, spans, "依据规范 [spec01#p3#c1] 与 [fake99#p9#c9]。")
        self.assertFalse(bad.passed)
        self.assertEqual(bad.details["ungrounded_citations"], ["fake99#p9#c9"])


class EnterpriseCompareAndGateIntegrationTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self._orig_db = db.DB_PATH
        db.DB_PATH = Path(self._tmp.name) / "enterprise_test.db"
        root_cause._SENT_ALERT_KEYS.clear()

    def tearDown(self):
        db.DB_PATH = self._orig_db
        self._tmp.cleanup()

    def _wait_exp(self, client: TestClient, exp_id: str) -> dict:
        for _ in range(80):
            r = client.get(f"/api/v1/experiments/{exp_id}")
            self.assertEqual(r.status_code, 200)
            body = r.json()
            if body["status"] in ("COMPLETED", "FAILED", "CANCELED"):
                return body
            time.sleep(0.05)
        self.fail(f"experiment {exp_id} did not finish")

    def test_sandbox_ab_compare_5buckets_and_idempotent_alert(self):
        with TestClient(app) as client:
            ds = client.post("/api/v1/datasets", json={"name": "enterprise-sandbox-v1"}).json()
            ds_id = ds["id"]
            items = [
                {
                    "bucket": "B_sandbox_calc",
                    "input": "汇总生产批次表的 quantity 总和",
                    "expected_tools": ["run_code"],
                    "metadata": {"assert": {"expected_number": 128.5, "tolerance": 0.01}},
                },
                {
                    "bucket": "D_circuit_breaker",
                    "input": "使用未安装的 cv2 处理图像",
                    "expected_tools": ["run_code"],
                    "metadata": {"expect_circuit_breaker": True},
                },
            ]
            imp = client.post(f"/api/v1/datasets/{ds_id}/items/import", json={"items": items})
            self.assertEqual(imp.status_code, 200)

            # Baseline: sandbox_break（计算题熔断失败，边界题熔断通过 → 50%）
            exp_a = client.post("/api/v1/experiments", json={
                "name": "baseline-break",
                "dataset_id": ds_id,
                "target": {"type": "mock", "mock_profile": "sandbox_break"},
            }).json()
            res_a = self._wait_exp(client, exp_a["id"])
            self.assertEqual(res_a["status"], "COMPLETED")
            self.assertEqual(res_a["metrics_summary"]["error_buckets"]["total_failed"], 1)
            self.assertEqual(
                res_a["metrics_summary"]["error_buckets"]["counts"]["circuit_breaker_timeout"], 1
            )

            # Candidate: sandbox_recover（计算题自愈通过，边界题未熔断失败 → 50%，但出现 1 条退步 → WARN）
            exp_b = client.post("/api/v1/experiments", json={
                "name": "candidate-recover",
                "dataset_id": ds_id,
                "target": {"type": "mock", "mock_profile": "sandbox_recover"},
            }).json()
            res_b = self._wait_exp(client, exp_b["id"])
            self.assertEqual(res_b["status"], "COMPLETED")
            sc = res_b["metrics_summary"]["self_correction"]
            self.assertEqual(sc["sandbox_runs"], 1)
            self.assertEqual(sc["pass_at_1_rate"], 0.0)
            self.assertEqual(sc["final_pass_rate"], 1.0)
            self.assertEqual(sc["recovery_gain"], 1.0)

            cmp_resp = client.get(
                f"/api/v1/experiments/compare?exp_a={exp_a['id']}&exp_b={exp_b['id']}"
            )
            self.assertEqual(cmp_resp.status_code, 200)
            cmp_data = cmp_resp.json()
            self.assertIn(cmp_data["regression_gate"]["verdict"], ("WARN", "BLOCK"))
            self.assertIn("error_bucket_delta", cmp_data["regression_gate"])

            # 幂等告警：第一次发送成功，第二次命中 dedup_key 跳过
            alert1 = client.post("/api/v1/experiments/compare/alert", json={
                "exp_a": exp_a["id"], "exp_b": exp_b["id"],
            }).json()
            self.assertTrue(alert1["alert"]["sent"])
            alert2 = client.post("/api/v1/experiments/compare/alert", json={
                "exp_a": exp_a["id"], "exp_b": exp_b["id"],
            }).json()
            self.assertFalse(alert2["alert"]["sent"])
            self.assertEqual(alert2["alert"]["skipped_reason"], "duplicate_dedup_key")


if __name__ == "__main__":
    unittest.main()
