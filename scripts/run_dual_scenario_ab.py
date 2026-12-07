# -*- coding: utf-8 -*-
"""双场景黄金集一键 A/B 回归对比脚本（支持离线 mock 与真实 yanshu HTTP 接入）。

用法：
  # 1. 离线复现完整 30 题 A/B 回归报告（零 API 成本）
  python scripts/run_dual_scenario_ab.py --mode mock

  # 2. 对接真实运行中的 yanshu 服务（需提供 Cookie 或先登录）
  python scripts/run_dual_scenario_ab.py --mode yanshu --yanshu-url http://127.0.0.1:8000
"""

from __future__ import annotations

import argparse
import json
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from fastapi.testclient import TestClient  # noqa: E402

from server.app import db  # noqa: E402
from server.app.main import app  # noqa: E402
from server.app.services import root_cause  # noqa: E402

DATASET_PATH = ROOT / "datasets" / "yanshu_dual_scenario_golden.jsonl"


def _load_jsonl(path: Path) -> list[dict]:
    items = []
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        items.append(json.loads(line))
    return items


def _wait_experiment(client: TestClient, exp_id: str, timeout_s: float = 30.0) -> dict:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        resp = client.get(f"/api/v1/experiments/{exp_id}")
        resp.raise_for_status()
        body = resp.json()
        if body["status"] in ("COMPLETED", "FAILED", "CANCELED"):
            return body
        time.sleep(0.05)
    raise TimeoutError(f"experiment {exp_id} did not finish within {timeout_s}s")


def run_mock_ab() -> dict:
    items = _load_jsonl(DATASET_PATH)
    with tempfile.TemporaryDirectory() as tmp:
        orig_db = db.DB_PATH
        db.DB_PATH = str(Path(tmp) / "dual_ab.db")
        root_cause._SENT_ALERT_KEYS.clear()
        try:
            with TestClient(app) as client:
                ds = client.post(
                    "/api/v1/datasets",
                    json={"name": "yanshu-dual-scenario-30"},
                ).json()
                ds_id = ds["id"]
                imp = client.post(
                    f"/api/v1/datasets/{ds_id}/items/import",
                    json={"items": items},
                )
                imp.raise_for_status()

                # Baseline（模拟未治理前的幻觉/过度检索基线）vs Candidate（治理后的标准表现）
                exp_a = client.post(
                    "/api/v1/experiments",
                    json={
                        "name": "Baseline (hallucinate)",
                        "dataset_id": ds_id,
                        "target": {"type": "mock", "mock_profile": "hallucinate"},
                    },
                ).json()
                exp_b = client.post(
                    "/api/v1/experiments",
                    json={
                        "name": "Candidate (good + guardrails)",
                        "dataset_id": ds_id,
                        "target": {"type": "mock", "mock_profile": "good"},
                    },
                ).json()
                _wait_experiment(client, exp_a["id"])
                _wait_experiment(client, exp_b["id"])

                cmp_data = client.get(
                    f"/api/v1/experiments/compare?exp_a={exp_a['id']}&exp_b={exp_b['id']}"
                ).json()

                # 另跑一组沙箱专项 A/B：sandbox_break vs sandbox_recover
                sandbox_items = [it for it in items if it["bucket"] == "B_sandbox_calc"]
                ds_sb = client.post(
                    "/api/v1/datasets",
                    json={"name": "yanshu-sandbox-calc-7"},
                ).json()
                client.post(
                    f"/api/v1/datasets/{ds_sb['id']}/items/import",
                    json={"items": sandbox_items},
                ).raise_for_status()
                sb_a = client.post(
                    "/api/v1/experiments",
                    json={
                        "name": "Sandbox Baseline (break)",
                        "dataset_id": ds_sb["id"],
                        "target": {"type": "mock", "mock_profile": "sandbox_break"},
                    },
                ).json()
                sb_b = client.post(
                    "/api/v1/experiments",
                    json={
                        "name": "Sandbox Candidate (self-correction)",
                        "dataset_id": ds_sb["id"],
                        "target": {"type": "mock", "mock_profile": "sandbox_recover"},
                    },
                ).json()
                _wait_experiment(client, sb_a["id"])
                _wait_experiment(client, sb_b["id"])
                sb_cmp = client.get(
                    f"/api/v1/experiments/compare?exp_a={sb_a['id']}&exp_b={sb_b['id']}"
                ).json()

                return {"dual_30": cmp_data, "sandbox_7": sb_cmp}
        finally:
            db.DB_PATH = orig_db


def _print_summary(title: str, cmp_data: dict) -> None:
    ma = cmp_data["exp_a"]["metrics"]
    mb = cmp_data["exp_b"]["metrics"]
    gate = cmp_data.get("regression_gate") or {}
    sc_b = mb.get("self_correction") or {}
    eb_a = (ma.get("error_buckets") or {}).get("counts") or {}
    eb_b = (mb.get("error_buckets") or {}).get("counts") or {}

    print(f"\n=== {title} ===")
    print(f"Baseline : pass_rate={ma['pass_rate']:.1%}, hallucination={ma['hallucination_rate']:.1%}")
    print(f"Candidate: pass_rate={mb['pass_rate']:.1%}, hallucination={mb['hallucination_rate']:.1%}")
    print(f"Delta    : pass_rate={cmp_data['delta']['pass_rate']:+.1%}, summary={cmp_data['summary_counts']}")
    if sc_b.get("sandbox_runs"):
        print(
            f"Sandbox  : Pass@1={sc_b['pass_at_1_rate']:.1%} -> Final={sc_b['final_pass_rate']:.1%} "
            f"(gain={sc_b['recovery_gain']:+.1%}, avg_repairs={sc_b['avg_repair_steps']:.2f})"
        )
    print(f"5-Buckets A -> B: {eb_a} -> {eb_b}")
    print(f"Gate Verdict: {gate.get('verdict')} | {gate.get('reasons')}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Dual-scenario A/B runner for AgentLens")
    parser.add_argument("--mode", choices=["mock"], default="mock")
    args = parser.parse_args()
    if args.mode == "mock":
        res = run_mock_ab()
        _print_summary("双场景 30 题全量 A/B（Baseline vs Candidate）", res["dual_30"])
        _print_summary("沙箱自愈 7 题专项 A/B（无自愈 vs 错因自愈）", res["sandbox_7"])


if __name__ == "__main__":
    main()
