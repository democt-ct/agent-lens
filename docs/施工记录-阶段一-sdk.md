# 施工记录 —— 阶段一 · SDK 模块（sdk/ + test_mock_agent.py）

日期：2026-11-24。依据：`docs/契约-API-v1.md`（§1.2 ingest、§2 SDK、§6 模拟脚本）+ 任务补充要求。

## 1. 建了哪些文件

| 文件 | 说明 |
| --- | --- |
| `sdk/agentlens/tracer.py` | SDK 核心：Tracer / trace() / span() / 后台刷批线程 / 上报 |
| `sdk/agentlens/__init__.py` | 导出 Tracer，`__version__ = "0.1.0"` |
| `sdk/pyproject.toml` | name=agentlens, version=0.1.0, requires-python>=3.10, 无依赖, setuptools 后端, packages=["agentlens"] |
| `sdk/README.md` | 29 行用法说明 |
| `sdk/tests/test_tracer_offline.py` | 离线自测：unittest + http.server 桩服务器（随机端口），覆盖 a–f |
| `test_mock_agent.py`（仓库根） | 契约 §6：两条 trace（成功五 span / 失败 ERROR），打印两条详情页链接 |

未触碰 server/、web/、根目录其他文件。

## 2. 关键实现决策

- **仅标准库白名单**：contextvars、threading、collections.deque、urllib.request、json、uuid、time、logging、atexit（外加 `__future__` 编译指令）。时间戳用 `time.gmtime` + 毫秒拼 ISO 8601（如 `2026-11-24T08:00:00.123+00:00`），不引 datetime/typing。
- **上下文**：三个 ContextVar（当前 trace 句柄 / 当前 trace_id / 当前活动 span），进出用 token 精确还原；线程间天然隔离，多线程打点不串 trace。
- **异常语义**：span `__exit__` 见异常 → 该 span.status=ERROR，并**立即**把所在 trace 句柄标 ERROR（这样异常即使被业务层接住——§6 失败样例——trace 仍是 ERROR）；chain 只有异常真穿过它才 ERROR。`__exit__` 返回 False，异常原样抛出不吞。
- **队列与刷批**：`deque(maxlen=queue_size)` 满了自动丢最老；元素 `{"kind": "trace"/"span", "data": {...}}`；len≥max_batch 时 `Event.set()` 提前唤醒守护线程，否则每 flush_interval 醒一次；每次刷批把队列清空，合成一个 `{"project_id", "traces", "spans"}`（键序 traces 在前）。取队列用逐条 `popleft()` 而非整体迭代——deque 被并发 append 时迭代会抛 RuntimeError。
- **上报**：`urllib.request` POST `{endpoint}/api/v1/ingest`，超时 5 秒；网络错误 / 非 2xx / 序列化失败 → `logging.warning`（logger 名 `agentlens`）并丢弃本批，绝不向业务线程抛。`json.dumps(..., default=str)` 兜底防用户塞不可序列化对象。
- **flush()/close()**：公开 flush() 加锁（等锁上限 5 秒防卡死）并循环冲到队列为空；构造时 `atexit.register(self.flush)`；close() 先 flush 再停线程（Event + join 10 秒），幂等。
- **trace name 不上报**：契约 TraceIn 无 name 字段，`trace("名称", ...)` 的第一参数仅本地标识。
- **隐式 trace**：span 没包在 trace() 里时给隐式 trace_id（同上下文连续隐式 span 共用；嵌套隐式 span 成树），服务端桩 trace 兜底，span 不丢。
- **test_mock_agent.py 的两处自主决定**：① 端口 8000 被本机 Docker（com.docker.backend.exe，PID 25328，容器端口映射）占用，桩服务器无法绑 8000，故加环境变量 `AGENTLENS_ENDPOINT` 覆盖端点，**默认值仍是契约的 `http://127.0.0.1:8000`**，默认行为不变；② 成功样例五个 span 按契约箭头顺序做**顺序根 span**（契约只有失败样例写明"嵌套"），失败样例 chain「diagnose」内嵌 tool「symptom_lookup」。

## 3. 验证记录

### 3.1 离线单测

命令：`$env:PYTHONIOENCODING='utf-8'; python -m unittest discover -s sdk/tests -v`

结果：**Ran 8 tests in 6.547s — OK**（exit 0）。8 个用例对应断言：

- a) `test_a_nested_parent_relations_and_same_trace_id`：chain.parent_id=None、llm.parent_id==chain.id、两者 trace_id==trace.id；trace 的 user_query/session_id/status 原样落 payload；顶层 project_id=proj-a。
- b) `test_b_explicit_trace_id_followed_by_all_spans`：trace_id="abcdef12"×4 显式传入 → trace 记录 id 与两个 span 的 trace_id 全部等于它，嵌套关系同时成立。
- c) `test_c_exception_propagates_and_marks_error`：测试捕获到**原** RuntimeError 对象（assertIs），tool/chain span 与 trace payload 均 ERROR。
- c2) `test_c2_caught_exception_still_marks_trace_error`：异常被 try/except 接住 → tool span ERROR、chain span SUCCESS、trace payload 仍 ERROR（§6 失败样例语义）。
- d1) `test_d1_server_500_flush_does_not_raise`：桩服务器对 ingest 回 500 → flush() 不抛，assertLogs 捕到 `agentlens` WARNING 且文案含"上报失败"。
- d2) `test_d2_closed_port_flush_does_not_raise`：endpoint 指向 bind 后立刻关闭的端口 → 连接拒绝，flush() 不抛、只有 WARNING。
- e) `test_e_max_batch_3_flushes_5_spans_within_1s`：max_batch=3、flush_interval=0.25，连打 5 个 span 不手动 flush，轮询 1 秒内桩服务器收齐 5 个 span、名字齐全（守护线程提前唤醒生效）。
- f) `test_f_usage_model_and_timing_fields`：set_usage(1200/300) 与 model=deepseek-chat 原样落 payload；每个 span 都有非空 start_time/end_time、latency_ms≥0（真睡了 50ms 的 span latency_ms≥40）；trace 有 latency_ms 与 ISO 8601 UTC created_at；同一批键序 traces 在 spans 前；project_id 缺省为 "default"。

### 3.2 pyproject 校验

`python -c "import tomllib; ..."` → `name=agentlens version=0.1.0 python=>=3.10 deps=[] backend=setuptools.build_meta packages=['agentlens']`。未实际执行 `pip install -e ./sdk`（不污染全局环境）；免安装路径（sys.path.insert）已被单测与 mock 脚本实际验证。

### 3.3 临时桩服务器 + test_mock_agent.py

因本机 8000 被 Docker 占用，桩服务器起在 127.0.0.1:18080，脚本以 `AGENTLENS_ENDPOINT=http://127.0.0.1:18080` 运行：

1. 桩脚本写到 `%TEMP%\agentlens_stage1_sdk\stub_server.py`（http.server 线程桩，GET /api/health 回 ok，POST /api/v1/ingest 解析 JSON 落盘 received.json），后台启动，日志确认 `STUB READY on port 18080`。
2. `python test_mock_agent.py` → **exit 0**，输出：
   - 成功样例链接 `…/traces/b4c39960415a4de68291928d90f50a69`
   - 失败样例链接 `…/traces/887991039a7644b68c6fe36d146364b2`
3. received.json 断言（python 脚本逐条 assert，输出 `ALL ASSERTIONS PASSED`）：
   - 批次数 1；键序 `['project_id','traces','spans']`（traces 在 spans 前）；
   - project_id=patient-agent；
   - 2 条 trace：状态 {SUCCESS, ERROR}，user_query 分别为两条样例的问题，latency_ms 非空；
   - 7 个 span：唯一 ERROR span 是 symptom_lookup（trace_id 属于失败 trace）；diagnose（chain）SUCCESS——异常被脚本接住；两条 deepseek-chat 的 (prompt,completion) 为 (1200,300)/(800,200)、model=deepseek-chat；
   - 所有 span 有 start_time/end_time 且 latency_ms≥0（实测 80~301ms，与 sleep 一致）；
   - 无孤儿 span（每个 span.trace_id ∈ 本批 trace id 集合）；
   - 脚本输出恰含 2 个 `/traces/` 链接，且两个链接的 id 与 received 的 trace id 一一对应。
4. 清理：`taskkill /T /F /PID 27924`（桩进程，18080 复核无监听）→ `Remove-Item -Recurse -Force %TEMP%\agentlens_stage1_sdk` → `CLEANED=True`。未污染 server/data（全程未启动真实服务端）。

### 3.4 未做 / 风险

- **未与真实 FastAPI 服务端联调**（本模块只对桩服务器验证；字段与路径按契约 §1.2 实现，联调属集成阶段）。
- `pip install -e ./sdk` 未实际执行，仅 tomllib 校验 + sys.path 路径实测；setuptools 后端为声明性配置。
- SDK 不会自动产生 TIMEOUT 状态（契约未要求）。
- 同一批内 traces 前 spans 后已保证；**跨批**的先后顺序依赖服务端桩 trace + upsert 兜底（契约 §1.2 明确兜底）。
- flush() 与后台线程并发时等锁上限 5 秒，超时跳过并告警（极端场景该批延后到下个周期）。
- 隐式 trace（span 不包在 trace 里）语义为自主设计：同上下文连续隐式 span 共用一个 trace_id，服务端以桩 trace 收纳。
