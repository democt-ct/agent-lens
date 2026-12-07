# -*- coding: utf-8 -*-
"""AgentLens SDK 离线自测（不依赖真实服务端）。

用 unittest + http.server 在线程里起桩服务器（随机端口）收 POST、解析 JSON 存列表，
覆盖任务补充要求的 a–f，及阶段二施工方案 §0.2 的大批量分片上报（g）：
a) 嵌套 with 的 parent_id 关系与同一 trace_id
b) trace_id= 显式传入时所有 span 跟随
c) 业务抛异常 → 原异常上抛、span/trace 标 ERROR（含异常被接住仍标 ERROR 的情形）
d) 服务端 500 / 端口未开 → flush() 不抛、只 warning
e) max_batch=3 连打 5 个 span，不手动 flush，1 秒内桩服务器收齐
f) set_usage 的 tokens 与 model 落到 payload；span 都有 start_time/end_time/latency_ms
g) 30 条混合条目 + max_batch=7：桩服务器收到多个 ≤7 的请求，且总量守恒

运行：python -m unittest discover -s sdk/tests -v
"""

import json
import os
import socket
import sys
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# 让本测试不 pip install 也能直接 import agentlens（把 sdk/ 目录塞进 sys.path）。
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from agentlens import Tracer  # noqa: E402


class _StubState:
    """桩服务器的共享状态：收到的请求列表 + 故障开关。"""

    def __init__(self):
        self.lock = threading.Lock()
        self.requests = []   # 依次收到的 JSON body（dict）
        self.fail = False    # True → /api/v1/ingest 一律回 500


def _make_handler(state):
    class _StubHandler(BaseHTTPRequestHandler):
        def _reply(self, code, obj):
            body = json.dumps(obj).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            self._reply(200, {"ok": True})

        def do_POST(self):
            n = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(n)
            try:
                data = json.loads(raw.decode("utf-8"))
            except Exception:
                self._reply(400, {"detail": "stub: bad json"})
                return
            if self.path == "/api/v1/ingest" and not state.fail:
                with state.lock:
                    state.requests.append(data)
                self._reply(200, {"ok": True,
                                  "traces": len(data.get("traces", [])),
                                  "spans": len(data.get("spans", []))})
            else:
                self._reply(500, {"detail": "stub forced failure"})

        def log_message(self, fmt, *args):  # 静默，避免刷屏
            pass

    return _StubHandler


class TracerOfflineTest(unittest.TestCase):
    """每个用例独享一个随机端口桩服务器与独立 Tracer。"""

    def setUp(self):
        self.state = _StubState()
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), _make_handler(self.state))
        self.httpd.daemon_threads = True
        self.port = self.httpd.server_address[1]
        self.srv_thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.srv_thread.start()
        self.tracers = []

    def tearDown(self):
        for t in self.tracers:
            t.close()
        self.httpd.shutdown()
        self.httpd.server_close()

    # ── 工具 ─────────────────────────────────────────────────────────────
    def make_tracer(self, **kw):
        kw.setdefault("endpoint", "http://127.0.0.1:%d" % self.port)
        t = Tracer(**kw)
        self.tracers.append(t)
        return t

    def wait_requests(self, min_count, timeout=2.0):
        deadline = time.time() + timeout
        while time.time() < deadline:
            with self.state.lock:
                if len(self.state.requests) >= min_count:
                    return list(self.state.requests)
            time.sleep(0.02)
        with self.state.lock:
            return list(self.state.requests)

    @staticmethod
    def all_traces(reqs):
        return [t for r in reqs for t in r.get("traces", [])]

    @staticmethod
    def all_spans(reqs):
        return [s for r in reqs for s in r.get("spans", [])]

    # a) 嵌套关系
    def test_a_nested_parent_relations_and_same_trace_id(self):
        tracer = self.make_tracer(project_id="proj-a")
        with tracer.trace("root-trace", user_query="问题1", session_id="sess-1") as t:
            with tracer.span("plan", "chain") as chain:
                chain.input = {"step": 1}
                with tracer.span("chat", "llm", model="deepseek-chat") as llm:
                    llm.output = "ok"
        tracer.flush()
        reqs = self.wait_requests(1)
        self.assertEqual(len(reqs), 1)
        self.assertEqual(reqs[0]["project_id"], "proj-a")
        traces, spans = self.all_traces(reqs), self.all_spans(reqs)
        self.assertEqual(len(traces), 1)
        self.assertEqual(len(spans), 2)
        tr = traces[0]
        self.assertEqual(tr["id"], t.id)
        self.assertEqual(tr["user_query"], "问题1")
        self.assertEqual(tr["session_id"], "sess-1")
        self.assertEqual(tr["status"], "SUCCESS")
        by_name = {s["name"]: s for s in spans}
        chain_s, llm_s = by_name["plan"], by_name["chat"]
        self.assertIsNone(chain_s["parent_id"])                  # chain 是根
        self.assertEqual(llm_s["parent_id"], chain_s["id"])      # llm 的父是 chain
        self.assertEqual(chain_s["trace_id"], t.id)              # 同一 trace_id
        self.assertEqual(llm_s["trace_id"], t.id)
        self.assertEqual(chain_s["span_type"], "chain")
        self.assertEqual(llm_s["span_type"], "llm")
        self.assertEqual(llm_s["model"], "deepseek-chat")

    # b) 显式 trace_id
    def test_b_explicit_trace_id_followed_by_all_spans(self):
        tracer = self.make_tracer()
        tid = "abcdef12" * 4  # 32 位 hex，模拟上游传入
        with tracer.trace("stitched", trace_id=tid, user_query="缝合") as t:
            with tracer.span("outer", "chain"):
                with tracer.span("inner", "tool"):
                    pass
        tracer.flush()
        reqs = self.wait_requests(1)
        traces, spans = self.all_traces(reqs), self.all_spans(reqs)
        self.assertEqual(t.id, tid)
        self.assertEqual([tr["id"] for tr in traces], [tid])
        self.assertEqual(len(spans), 2)
        for s in spans:
            self.assertEqual(s["trace_id"], tid)
        # 显式 trace_id 下嵌套关系同样成立
        by_name = {s["name"]: s for s in spans}
        self.assertIsNone(by_name["outer"]["parent_id"])
        self.assertEqual(by_name["inner"]["parent_id"], by_name["outer"]["id"])

    # c) 异常透传 + ERROR 标记
    def test_c_exception_propagates_and_marks_error(self):
        tracer = self.make_tracer()
        boom = RuntimeError("database locked")
        with self.assertRaises(RuntimeError) as caught:
            with tracer.trace("t-err", user_query="q") as t:
                with tracer.span("chain", "chain") as chain:
                    with tracer.span("tool", "tool") as tool:
                        raise boom
        self.assertIs(caught.exception, boom)          # 原异常原样抛出
        self.assertEqual(tool.status, "ERROR")
        self.assertEqual(chain.status, "ERROR")        # 异常也穿过了 chain
        self.assertEqual(t.status, "ERROR")
        tracer.flush()
        reqs = self.wait_requests(1)
        traces = self.all_traces(reqs)
        spans = self.all_spans(reqs)
        self.assertEqual(traces[0]["status"], "ERROR")
        status_by_name = {s["name"]: s["status"] for s in spans}
        self.assertEqual(status_by_name["tool"], "ERROR")
        self.assertEqual(status_by_name["chain"], "ERROR")

    def test_c2_caught_exception_still_marks_trace_error(self):
        """§6 失败样例的语义：异常被业务接住，span ERROR、trace 仍 ERROR。"""
        tracer = self.make_tracer()
        with tracer.trace("t-catch", user_query="自查") as t:
            with tracer.span("diagnose", "chain") as chain:
                try:
                    with tracer.span("symptom_lookup", "tool") as tool:
                        raise RuntimeError("database locked")
                except RuntimeError:
                    pass
        self.assertEqual(tool.status, "ERROR")
        self.assertEqual(chain.status, "SUCCESS")      # 异常没穿过 chain
        self.assertEqual(t.status, "ERROR")            # 但 trace 知道出过事
        tracer.flush()
        reqs = self.wait_requests(1)
        traces = self.all_traces(reqs)
        self.assertEqual(traces[0]["status"], "ERROR")

    # d) 上报失败不抛
    def test_d1_server_500_flush_does_not_raise(self):
        self.state.fail = True
        tracer = self.make_tracer()
        with tracer.trace("t", user_query="q"):
            with tracer.span("s", "chain"):
                pass
        with self.assertLogs("agentlens", level="WARNING") as logs:
            tracer.flush()                              # 不应抛异常
        self.assertTrue(any("上报失败" in m for m in logs.output))

    def test_d2_closed_port_flush_does_not_raise(self):
        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        sock.close()                                    # 端口立刻没人听
        tracer = Tracer(endpoint="http://127.0.0.1:%d" % port)
        self.tracers.append(tracer)
        with tracer.trace("t"):
            with tracer.span("s", "tool"):
                pass
        with self.assertLogs("agentlens", level="WARNING"):
            tracer.flush()                              # 连接拒绝 → 只 warning
        tracer.close()

    # e) max_batch 自动刷（守护线程提前唤醒生效）
    def test_e_max_batch_3_flushes_5_spans_within_1s(self):
        tracer = self.make_tracer(max_batch=3, flush_interval=0.25)
        for i in range(5):
            with tracer.span("auto-%d" % i, "tool"):
                time.sleep(0.02)
        deadline = time.time() + 1.0
        received = 0
        while time.time() < deadline:
            with self.state.lock:
                received = sum(len(r.get("spans", [])) for r in self.state.requests)
            if received >= 5:
                break
            time.sleep(0.02)
        with self.state.lock:
            received = sum(len(r.get("spans", [])) for r in self.state.requests)
            names = {s["name"] for r in self.state.requests for s in r.get("spans", [])}
        self.assertGreaterEqual(
            received, 5, "1 秒内桩服务器未收齐 5 个 span（提前唤醒未生效或定时刷过慢）")
        self.assertEqual(names, {"auto-%d" % i for i in range(5)})

    # f) usage / model / 时间字段
    def test_f_usage_model_and_timing_fields(self):
        tracer = self.make_tracer()   # project_id 缺省 default
        with tracer.trace("t") as t:
            with tracer.span("llm-call", "llm", model="deepseek-chat") as s:
                time.sleep(0.05)
                s.input = {"messages": [{"role": "user", "content": "hi"}]}
                s.output = "hello"
                s.set_usage(prompt_tokens=1200, completion_tokens=300)
            with tracer.span("plain", "chain") as c:
                c.input = [1, 2, 3]
        tracer.flush()
        reqs = self.wait_requests(1)
        self.assertEqual(len(reqs), 1)
        r = reqs[0]
        self.assertEqual(r["project_id"], "default")
        # 同一批里 traces 排在 spans 前（键序即序列化顺序）
        keys = list(r.keys())
        self.assertIn("traces", keys)
        self.assertIn("spans", keys)
        self.assertLess(keys.index("traces"), keys.index("spans"))
        spans = self.all_spans(reqs)
        traces = self.all_traces(reqs)
        llm = {x["name"]: x for x in spans}["llm-call"]
        self.assertEqual(llm["model"], "deepseek-chat")
        self.assertEqual(llm["prompt_tokens"], 1200)
        self.assertEqual(llm["completion_tokens"], 300)
        self.assertEqual(llm["status"], "SUCCESS")
        self.assertGreaterEqual(llm["latency_ms"], 40.0)   # 真实计时：睡了 50ms
        for x in spans:
            self.assertTrue(x["start_time"] and x["end_time"])
            self.assertIsInstance(x["latency_ms"], (int, float))
            self.assertGreaterEqual(x["latency_ms"], 0)
            self.assertIn(x["status"], ("SUCCESS", "ERROR", "TIMEOUT"))
        tr = traces[0]
        self.assertEqual(tr["id"], t.id)
        self.assertGreaterEqual(tr["latency_ms"], 0)
        self.assertTrue(tr["created_at"])
        # ISO 8601 UTC 形如 2026-11-24T08:00:00.123+00:00
        self.assertIn("T", tr["created_at"])
        self.assertIn("+00:00", tr["created_at"])
        self.assertEqual(c.status, "SUCCESS")
        self.assertEqual(s.status, "SUCCESS")

    # g) 大批量分片上报（阶段二施工方案 §0.2）：每片 ≤ max_batch，总量守恒
    def test_g_large_batch_is_sliced_by_max_batch(self):
        tracer = self.make_tracer(max_batch=7, flush_interval=5.0)
        trace_ids = set()
        for i in range(12):
            tid = "%032d" % i
            trace_ids.add(tid)
            with tracer.trace("t-%d" % i, trace_id=tid, user_query="问题%d" % i):
                pass
        for i in range(18):
            with tracer.span("s-%02d" % i, "tool"):
                pass
        deadline = time.time() + 5.0
        while time.time() < deadline:  # 等桩服务器收齐 30 条（12 traces + 18 spans）
            with self.state.lock:
                total = sum(len(r.get("traces", [])) + len(r.get("spans", []))
                            for r in self.state.requests)
            if total >= 30:
                break
            time.sleep(0.02)
        tracer.flush()  # 幂等兕底：确保队列真正清空
        with self.state.lock:
            reqs = list(self.state.requests)
        self.assertTrue(reqs, "5 秒内桩服务器未收到任何分片请求")
        for r in reqs:
            n = len(r.get("traces", [])) + len(r.get("spans", []))
            self.assertLessEqual(n, 7, "单片超过 max_batch，分片逻辑未生效")
        got_traces, got_spans = self.all_traces(reqs), self.all_spans(reqs)
        self.assertEqual(len(got_traces), 12, "分片上报后 trace 总数不守恒")
        self.assertEqual(len(got_spans), 18, "分片上报后 span 总数不守恒")
        self.assertEqual({t["id"] for t in got_traces}, trace_ids)
        self.assertGreaterEqual(len(reqs), 5,  # ⌈30/7⌉=5 片：并发下可能更多，但不会更少
                         "分片请求数少于预期，疑似仍有大包合并上报")


if __name__ == "__main__":
    unittest.main()
