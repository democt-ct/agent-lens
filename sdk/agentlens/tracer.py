# -*- coding: utf-8 -*-
"""AgentLens 打点 SDK（契约 §2）。

仅标准库、零第三方依赖：
- contextvars 维护"当前 trace / 当前活动 span"，with 嵌套即父子关系，多线程打点互不串扰；
- 后台守护线程攒批上报：队列攒满 max_batch 提前唤醒，否则每 flush_interval 刷一次；
- 上报失败（网络错误 / 非 2xx）只 logging.warning 并丢弃本批，绝不向业务线程抛异常。
"""

from __future__ import annotations

import atexit
import collections
import contextvars
import json
import logging
import threading
import time
import urllib.request
import uuid

logger = logging.getLogger("agentlens")

_INGEST_PATH = "/api/v1/ingest"   # 契约 §1.2：SDK 唯一上报入口
_REQUEST_TIMEOUT = 5.0            # 单次上报超时（秒）
_VALID_SPAN_TYPES = ("llm", "tool", "retrieval", "chain")

# ── 打点上下文（contextvars，线程/协程各自独立，多线程不会串 trace）──────
# 当前所属 trace 的句柄；span 没包在 trace() 里时为 None（走隐式 trace_id）。
_cv_trace: contextvars.ContextVar = contextvars.ContextVar(
    "agentlens_current_trace", default=None)
# 当前生效的 trace_id（隐式 span 共用，避免同一上下文里的隐式 span 各奔东西）。
_cv_trace_id: contextvars.ContextVar = contextvars.ContextVar(
    "agentlens_current_trace_id", default=None)
# 当前活动 span：新 span 的 parent 取自它。
_cv_span: contextvars.ContextVar = contextvars.ContextVar(
    "agentlens_current_span", default=None)


def _now_iso() -> str:
    """当前 UTC 时间，ISO 8601（如 2026-11-24T08:00:00.123+00:00）。"""
    t = time.time()
    secs = int(t)
    millis = int(round((t - secs) * 1000.0))
    if millis >= 1000:  # 浮点进位保护
        secs += 1
        millis -= 1000
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(secs)) + ".%03d+00:00" % millis


def _new_id() -> str:
    """uuid4 的 hex 字符串，与契约的 ID 约定一致。"""
    return uuid.uuid4().hex


class _TraceHandle:
    """trace() 返回的上下文管理器；业务代码直接读写 output / status 等属性。"""

    __slots__ = ("id", "session_id", "user_query", "output", "status",
                 "latency_ms", "created_at", "_tracer", "_t0",
                 "_tok_trace", "_tok_trace_id", "_tok_span")

    def __init__(self, tracer, trace_id: str, session_id, user_query) -> None:
        self.id = trace_id
        self.session_id = session_id
        self.user_query = user_query
        self.output = None            # 业务代码在 with 块里直接赋值
        self.status = "SUCCESS"       # 块内任何 span 出错都会把它改成 ERROR
        self.latency_ms = None        # 退出时用真实计时填
        self.created_at = _now_iso()
        self._tracer = tracer
        self._t0 = time.perf_counter()

    def __enter__(self):
        # 进入 trace：把上下文切到本 trace，活动 span 清空（从根 span 开始）。
        # 旧值用 token 记住，退出时恢复，保证嵌套/交叉使用也能还原。
        self._tok_trace = _cv_trace.set(self)
        self._tok_trace_id = _cv_trace_id.set(self.id)
        self._tok_span = _cv_span.set(None)
        return self

    def __exit__(self, exc_type, exc, tb) -> bool:
        if exc_type is not None:
            self.status = "ERROR"
        self.latency_ms = round((time.perf_counter() - self._t0) * 1000.0, 3)
        _cv_span.reset(self._tok_span)
        _cv_trace_id.reset(self._tok_trace_id)
        _cv_trace.reset(self._tok_trace)
        # trace 记录在退出时才入队，因此同批里可能比它的 span 晚；
        # 服务端有桩 trace + upsert 兜底，SDK 只保证同批里 traces 排在 spans 前。
        self._tracer._enqueue("trace", self._payload())
        return False  # 异常原样抛出，不吞

    def _payload(self) -> dict:
        """按契约 §1.2 TraceIn 组装；project_id 由顶层补，不重复发。"""
        return {
            "id": self.id,
            "session_id": self.session_id,
            "user_query": self.user_query,
            "output": self.output,
            "status": self.status,
            "latency_ms": self.latency_ms,
            "created_at": self.created_at,
        }


class _SpanHandle:
    """span() 返回的上下文管理器；input/output 直接赋值，token 用 set_usage()。"""

    __slots__ = ("id", "trace_id", "parent_id", "name", "span_type", "model",
                 "input", "output", "status", "prompt_tokens", "completion_tokens",
                 "start_time", "end_time", "latency_ms",
                 "_tracer", "_trace_handle", "_t0", "_tok_span", "_tok_trace_id")

    def __init__(self, tracer, name: str, span_type: str, model) -> None:
        self.id = _new_id()
        self.trace_id = None          # __enter__ 时根据上下文确定
        self.parent_id = None         # __enter__ 时取"当前活动 span"
        self.name = name
        self.span_type = span_type
        self.model = model            # llm 类型的模型名，来自构造参数
        self.input = None
        self.output = None
        self.status = "SUCCESS"
        self.prompt_tokens = 0
        self.completion_tokens = 0
        self.start_time = None
        self.end_time = None
        self.latency_ms = None
        self._tracer = tracer
        self._trace_handle = None
        self._t0 = 0.0
        self._tok_span = None
        self._tok_trace_id = None

    def set_usage(self, prompt_tokens: int = 0, completion_tokens: int = 0) -> None:
        """记录本次 LLM 调用的 token 用量（成本由服务端按单价表计算）。"""
        self.prompt_tokens = prompt_tokens
        self.completion_tokens = completion_tokens

    def __enter__(self):
        # 确定所属 trace：优先取当前 trace；没有 trace 包着就给隐式 trace_id
        #（服务端会用桩 trace 兜底，span 不丢）。
        self._trace_handle = _cv_trace.get()
        if self._trace_handle is not None:
            self.trace_id = self._trace_handle.id
        else:
            trace_id = _cv_trace_id.get() or _new_id()
            self.trace_id = trace_id
            self._tok_trace_id = _cv_trace_id.set(trace_id)
        # 父 span = 创建时活动的 span（只认同一 trace 里的）。
        parent = _cv_span.get()
        if parent is not None and parent.trace_id == self.trace_id:
            self.parent_id = parent.id
        self._tok_span = _cv_span.set(self)
        self.start_time = _now_iso()
        self._t0 = time.perf_counter()
        return self

    def __exit__(self, exc_type, exc, tb) -> bool:
        self.end_time = _now_iso()
        self.latency_ms = round((time.perf_counter() - self._t0) * 1000.0, 3)
        if exc_type is not None:
            self.status = "ERROR"
            # 所在 trace 一并标 ERROR：即使异常随后被业务层接住（§6 失败样例），
            # trace 也要能看出这次运行出过事。
            if self._trace_handle is not None:
                self._trace_handle.status = "ERROR"
        _cv_span.reset(self._tok_span)
        if self._tok_trace_id is not None:
            _cv_trace_id.reset(self._tok_trace_id)
        self._tracer._enqueue("span", self._payload())
        return False  # 异常原样抛出，不吞

    def _payload(self) -> dict:
        """按契约 §1.2 SpanIn 组装；cost_usd 缺省，由服务端按 model 计价。"""
        return {
            "id": self.id,
            "trace_id": self.trace_id,
            "parent_id": self.parent_id,
            "name": self.name,
            "span_type": self.span_type,
            "input": self.input,
            "output": self.output,
            "status": self.status,
            "latency_ms": self.latency_ms,
            "model": self.model,
            "prompt_tokens": self.prompt_tokens,
            "completion_tokens": self.completion_tokens,
            "start_time": self.start_time,
            "end_time": self.end_time,
        }


class Tracer:
    """AgentLens 打点器：线程安全、后台批量上报、业务线程永不因上报阻塞报错。

    构造参数（契约 §2）：
    - endpoint:      服务端地址，如 "http://127.0.0.1:8000"（SDK 自动拼 /api/v1/ingest）
    - project_id:    项目标识，默认 "default"，作为本 tracer 所有数据的顶层 project_id
    - flush_interval: 后台线程定时刷批间隔（秒）
    - max_batch:     队列攒满这么多条立刻刷
    - queue_size:    环形队列上限，满了丢最老的
    """

    def __init__(self, endpoint: str, project_id: str = "default",
                 flush_interval: float = 2.0, max_batch: int = 20,
                 queue_size: int = 10000) -> None:
        self._endpoint = endpoint.rstrip("/")
        self._project_id = project_id
        self._flush_interval = max(float(flush_interval), 0.05)
        self._max_batch = max(int(max_batch), 1)
        # 环形队列：deque(maxlen=...) 超上限自动丢最老（契约 §2）。
        self._queue = collections.deque(maxlen=max(int(queue_size), 1))
        self._lock = threading.Lock()   # 串行化"取队列 + 上报"
        self._wake = threading.Event()  # 攒满 max_batch 时提前唤醒后台线程
        self._stop = threading.Event()  # close() 停线程
        self._closed = False
        self._worker = threading.Thread(target=self._worker_loop,
                                        name="agentlens-flusher", daemon=True)
        self._worker.start()
        # 进程退出前尽力补一刀（幂等：队列为空时什么都不做）。
        atexit.register(self.flush)

    # ── 打点入口 ─────────────────────────────────────────────────────────
    def trace(self, name: str = "", *, trace_id=None,
              session_id=None, user_query=None) -> _TraceHandle:
        """创建一条 trace（上下文管理器）。

        trace_id 可显式传入（阶段二"缝合协议"用）；不传则生成 uuid4 hex。
        name 仅本地标识用：契约 TraceIn 没有该字段，不随 payload 上报。
        """
        return _TraceHandle(self, trace_id or _new_id(), session_id, user_query)

    def span(self, name: str, span_type: str, *, model=None) -> _SpanHandle:
        """创建一个 span（上下文管理器）；span_type ∈ {llm, tool, retrieval, chain}。"""
        if span_type not in _VALID_SPAN_TYPES:
            raise ValueError(
                "span_type 必须是 %s 之一，收到：%r" % ("/".join(_VALID_SPAN_TYPES), span_type))
        return _SpanHandle(self, name, span_type, model)

    # ── 队列与后台线程 ───────────────────────────────────────────────────
    def _enqueue(self, kind: str, data: dict) -> None:
        """入队（满了丢最老）；攒满 max_batch 立刻唤醒后台线程刷批。"""
        self._queue.append({"kind": kind, "data": data})
        if len(self._queue) >= self._max_batch:
            self._wake.set()

    def _worker_loop(self) -> None:
        while not self._stop.is_set():
            self._wake.wait(timeout=self._flush_interval)  # 提前唤醒 或 定时醒
            self._wake.clear()
            with self._lock:
                self._drain_locked()

    def _drain_locked(self) -> None:
        """按 _max_batch 分片循环刷完队列（阶段二施工方案 §0.2）。

        必须已持有 self._lock。每片最多取 self._max_batch 条、合成一个独立请求，
        循环刷完，避免批量评测高并发时单次 JSON 请求体过大；
        某片上报失败只丢弃该片，后续片继续。
        逐条 popleft 而不是整体迭代：deque 在被其他线程 append 时迭代会抛 RuntimeError。
        """
        while self._queue:
            batch: list[dict] = []
            try:
                for _ in range(self._max_batch):
                    batch.append(self._queue.popleft())
            except IndexError:
                pass  # 队列被并发取空即结束本片
            self._send_batch(batch)

    def _send_batch(self, batch: list[dict]) -> None:
        """把一片条目合成一个 BatchIngestRequest 上报（traces 在前、spans 在后）。

        失败（网络/非 2xx/序列化）只 logging.warning 并丢弃本片，绝不向业务线程抛异常。
        """
        traces = [it["data"] for it in batch if it["kind"] == "trace"]
        spans = [it["data"] for it in batch if it["kind"] == "span"]
        payload = {"project_id": self._project_id, "traces": traces, "spans": spans}
        try:
            req = urllib.request.Request(
                self._endpoint + _INGEST_PATH,
                data=json.dumps(payload, ensure_ascii=False, default=str).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=_REQUEST_TIMEOUT) as resp:
                if not (200 <= resp.status < 300):
                    raise RuntimeError("HTTP %s" % resp.status)
        except Exception as exc:  # 网络/非 2xx/序列化失败：只告警并丢弃，绝不外抛
            logger.warning("AgentLens 上报失败，本片已丢弃（traces=%d spans=%d）：%s",
                           len(traces), len(spans), exc)

    def flush(self) -> None:
        """阻塞直到队列清空。公开方法加锁；atexit 也会自动调。

        等锁上限 5 秒（后台线程可能正在上报慢请求），超时跳过并告警，避免卡死调用方。
        """
        if not self._lock.acquire(timeout=5.0):
            logger.warning("AgentLens flush() 等锁超时（后台线程可能正在上报），本次跳过")
            return
        try:
            while self._queue:
                self._drain_locked()
        finally:
            self._lock.release()

    def close(self) -> None:
        """停掉后台线程并冲掉剩余队列；之后可安全丢弃本对象。"""
        if self._closed:
            return
        self.flush()
        self._stop.set()
        self._wake.set()
        if self._worker.is_alive():
            self._worker.join(timeout=10.0)
        self._closed = True
