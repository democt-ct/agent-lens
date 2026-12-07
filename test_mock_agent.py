# -*- coding: utf-8 -*-
"""模拟被测 Agent（契约 §6）：跑两条 trace 打到本机 AgentLens 服务端。

1) 成功样例「患者用药咨询」：chain/llm/retrieval/tool/llm 五个 span 依次执行；
2) 失败样例「症状自查」：tool 里故意 raise RuntimeError("database locked")，
   脚本 try/except 接住继续，trace 最终 status 应为 ERROR。

先启动服务端：python -m uvicorn server.app.main:app --port 8000
然后运行本脚本：python test_mock_agent.py
浏览器看结果：http://127.0.0.1:8000/traces
"""

import os
import sys
import time
import urllib.request

try:
    from agentlens import Tracer
except ImportError:
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "sdk"))
    from agentlens import Tracer

# 默认按契约往 8000 打点；本机 8000 被其他程序（如 Docker 端口映射）占用时，
# 可用环境变量 AGENTLENS_ENDPOINT 临时指定别的地址，不影响默认行为。
ENDPOINT = os.environ.get("AGENTLENS_ENDPOINT", "http://127.0.0.1:8000")


def preflight() -> None:
    """服务端没起就给友好中文提示，不让用户看一长串栈。"""
    try:
        with urllib.request.urlopen(ENDPOINT + "/api/health", timeout=3):
            return
    except Exception:
        print("连不上 AgentLens 服务端（%s）。" % ENDPOINT)
        print("请先在仓库根目录启动服务端：")
        print("    python -m uvicorn server.app.main:app --port 8000")
        sys.exit(1)


def run_success_case(tracer) -> str:
    """成功样例：患者用药咨询，五个 span 依次执行（span 内 sleep 0.05~0.2 秒）。"""
    question = "阿司匹林和布洛芬能一起吃吗？"
    with tracer.trace("患者用药咨询", session_id="demo-session-001",
                      user_query=question) as t:
        with tracer.span("plan", "chain") as s:
            time.sleep(0.12)
            s.input = {"question": question}
            s.output = {"steps": ["检索相互作用文献", "计算剂量上限", "组织中文回答"]}

        with tracer.span("deepseek-chat", "llm", model="deepseek-chat") as s:
            time.sleep(0.2)
            s.input = [
                {"role": "system", "content": "你是门诊药师助手，回答需谨慎并标注依据。"},
                {"role": "user", "content": question},
            ]
            s.output = "两者同属非甾体抗炎药，合用可能增加胃肠道出血风险，需先检索文献确认。"
            s.set_usage(prompt_tokens=1200, completion_tokens=300)

        with tracer.span("paper_search", "retrieval") as s:
            time.sleep(0.16)
            s.input = "aspirin ibuprofen interaction GI bleeding"
            s.output = [
                "[1] Drug Safety 2023: 阿司匹林与布洛芬同用，上消化道出血风险升高约 2 倍。",
                "[2] FDA 2015 声明: 布洛芬可能减弱阿司匹林的心脏保护作用，建议间隔服药。",
            ]

        with tracer.span("calculator", "tool") as s:
            time.sleep(0.08)
            s.input = "min(2400, 60kg * 15mg/kg)"
            s.output = 900

        with tracer.span("deepseek-chat", "llm", model="deepseek-chat") as s:
            time.sleep(0.18)
            s.input = [{"role": "user",
                        "content": "结合 [1][2] 与剂量计算结果（900mg）组织最终回答"}]
            s.output = "不建议自行同服 [1]：两药合用出血风险升高；成人对乙酰氨基酚日上限见计算结果 900mg。"
            s.set_usage(prompt_tokens=800, completion_tokens=200)

        t.output = "不建议自行同服 [1]：出血风险升高；如需退热镇痛请咨询医师，日剂量上限约 900mg。"
    return t.id


def run_failure_case(tracer) -> str:
    """失败样例：tool 里抛 RuntimeError，脚本接住继续，trace 仍标 ERROR。"""
    with tracer.trace("症状自查", session_id="demo-session-002",
                      user_query="最近头疼发热，帮我自查一下") as t:
        with tracer.span("diagnose", "chain") as s:
            time.sleep(0.1)
            s.input = {"symptoms": ["头疼", "发热"]}
            try:
                with tracer.span("symptom_lookup", "tool") as tool:
                    time.sleep(0.14)
                    tool.input = {"symptom": "头疼+发热"}
                    raise RuntimeError("database locked")
            except RuntimeError as exc:
                tool.output = {"error": str(exc)}
                s.output = {"fallback": "症状库暂不可用，降级为通用建议", "error": str(exc)}
            time.sleep(0.06)
        t.output = "症状库暂时不可用，建议休息补水；如持续高热请就医。"
    return t.id


def main() -> None:
    preflight()
    tracer = Tracer(endpoint=ENDPOINT, project_id="patient-agent",
                    flush_interval=2.0, max_batch=20, queue_size=10000)
    id_success = run_success_case(tracer)
    time.sleep(0.05)
    id_failure = run_failure_case(tracer)
    tracer.flush()
    tracer.close()
    print("已上报 2 条 trace：")
    print("  成功样例（患者用药咨询）: %s/traces/%s" % (ENDPOINT, id_success))
    print("  失败样例（症状自查）    : %s/traces/%s" % (ENDPOINT, id_failure))
    print("浏览器打开 %s/traces 查看列表与瀑布图。" % ENDPOINT)


if __name__ == "__main__":
    main()
