# AgentLens SDK（agentlens）

轻量打点 SDK：仅 Python 标准库、零第三方依赖，把 Agent 的 trace/span 批量推送到 AgentLens 服务端。

## 安装

```powershell
python -m pip install setuptools                      # 本机 Python 3.13 没带 setuptools，先补上
python -m pip install -e ./sdk --no-build-isolation   # 可编辑安装：改 SDK 源码不用重装（2026-11-24 实测通过）
```

> 直接 `pip install -e ./sdk` 在本机会因 pip 隔离构建环境找不到 setuptools 而失败，所以用上面两步。
> 免安装用法：`sys.path.insert(0, "sdk")` 后 `import agentlens`（仓库里的 test_mock_agent.py 就是这样用的）。
> 服务端端口：设计默认 8000；本机 8000 被 Docker 占用，实际跑在 8800。

## 快速上手

```python
from agentlens import Tracer

tracer = Tracer(endpoint="http://127.0.0.1:8800",  # 服务端地址（本机实际跑在 8800）
                project_id="patient-agent",         # 项目标识
                flush_interval=2.0,                 # 每 2 秒自动刷一批
                max_batch=20,                       # 攒满 20 条立刻刷
                queue_size=10000)                   # 内存环形队列上限，满了丢最老的

with tracer.trace("answer_question", user_query=q, session_id=sid) as t:
    with tracer.span("plan", "chain") as s:          # with 嵌套即父子 span
        s.input = {"question": q}
        s.output = {"plan": [...]}
    with tracer.span("deepseek-chat", "llm", model="deepseek-chat") as s:
        s.input = messages
        s.output = text
        s.set_usage(prompt_tokens=1200, completion_tokens=300)
    t.output = answer

tracer.flush()   # 阻塞到队列清空；进程退出时 atexit 也会自动补一次
tracer.close()   # 停掉后台上报线程
```

行为要点：业务代码抛异常 → 该 span 与 trace 标 ERROR，异常原样上抛；网络失败 / 非 2xx → 只记
logging.warning 并丢弃本批，绝不影响业务线程；`tracer.trace(..., trace_id=xxx)` 可显式指定
trace_id（阶段二"缝合协议"用）。
