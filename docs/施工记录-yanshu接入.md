# 施工记录 —— yanshu（研枢）接入 AgentLens

> 2026-11-25 施工。任务：把 yanshu 的真实 agent 调用树接入 AgentLens 面板，并在聊天界面加「执行轨迹」抽屉。
> 范围：PLAN-AgentLens完整实施计划.md「阶段 4」第 1 条（数据集导入与 70 题评测**不在本次范围**）。

---

## 一、调查结论（设计依据）

### 1. yanshu 架构事实

| 项 | 结论 |
|---|---|
| 聊天 HTTP 入口 | `app/routers/chat.py`。前端发问走 `GET /chat/conversations/{id}/stream`（chat.py:994 `chat_stream_with_history`，前端 chat.js:4375 构造 URL）；兼容入口 `GET /chat/stream`（chat.py:2120）。两者都是 **SSE**（`StreamingResponse`，`data: [DONE]` 收尾），鉴权为 JWT Cookie（`get_current_user`）。 |
| Agent 循环 | `app/services/agent_loop.py`：`run_agent_loop()`（入口）→ 每轮 `chat_stream()`/`chat_complete()`（LLM）→ `execute_tool()`（唯一工具执行点，agent_loop.py:~1050）。`AgentLoopResult` 携带 final_text/steps/tool_results/usage。 |
| 流编排 | `app/services/chat_agent_stream.py` `_agent_event_stream`：`run_agent_loop` 以 `asyncio.ensure_future` 独立 task 运行（`result_out=partial_result` 原地更新），SSE 事件序列 `…[CITATIONS] [ARTIFACTS] [MSG_ID] [STEPS] [RUN] [DONE]`。 |
| 已有观测 | `stage_timer.py`（`stage()`/`record()` 计时）+ `pipeline_observability.py`（`PipelineRecorder` 落 **PostgreSQL 业务表** pipeline_runs/pipeline_steps，喂前端时间线）。这是**落库的 stage 计时机制，不是外发事件流**，且写的是业务库——直接桥接会把 AgentLens span 混进业务表、还要给每条 stage 补 llm 语义。决策：**保留 yanshu 自有观测不动**，AgentLens 侧走独立 SDK 上报（同一执行过程两套观测互不感知）；工具名→span 类型映射保留"检索=retirement、动作=tool"的 stage 语义精神。 |
| 前端 | Jinja2 + HTMX + Alpine + Bootstrap 5；聊天页 `app/templates/chat/chat.html`（extends base.html），页面脚本 `app/static/js/chat.js`（单 `DOMContentLoaded` 作用域，全 CRLF），样式约定 `chat.css`（右侧边缘悬浮按钮 rightbar-expand-btn 模式）。模板规则：页面专用样式放 `extra_head`；改 JS 必须同步升 `?v=` 版本号。 |
| 模型计价 | yanshu 默认 `LLM_MODEL=deepseek-chat`（app/config.py:39），在 AgentLens `pricing.json` 计价表内 → llm span 可算出 cost>0。 |
| 运行形态 | **发现与任务前提不符**：`docker ps` 显示 yanshu 全栈正以 lab-* 容器组运行中（lab-app 映射 127.0.0.1:8000，健康 24h；另有 lab-postgres/redis/searxng/ollama/nginx/celery）。`./app` 以**只读卷**挂载进容器，CMD 为 `uvicorn`（**无 --reload**）→ 文件改动不会热加载到运行中的服务。 |

### 2. 最小侵入钩子决策

- **trace 生命周期放 `agent_loop.run_agent_loop`**（任务建议位置，调查后确认最合适）：该函数是聊天/`/agent/run`/workflow 节点/子智能体所有循环的汇聚点；user_query=`user_message`、session_id=`ctx.conversation_id`（ToolContext 自带，`/agent/run` 等非会话入口为 None）。
- **llm span 放 `chat_complete`/`chat_stream` 函数包装**：循环内 3 个 LLM 调用点（主轮 chat_stream、失败收尾 chat_complete×2）自动全覆盖；`chat_stream` 无 on_token 时内部转调 `chat_complete`（保持既有 patch 兼容），用模块内 `_cv_llm_depth` 计数保证一次逻辑调用只记一条 span。
- **tool/retrieval span 放 `execute_tool` 调用点**（唯一位置）：按工具名映射 span_type（`_RETRIEVAL_TOOLS` = search_knowledge/search_web/search_web_papers/read_document/fetch_web_page）。
- **上下文传递靠 SDK 的 contextvars**（agentlens tracer.py 自带，asyncio 协程安全）：with 嵌套即父子。子智能体嵌套 `run_agent_loop` 时**不另开 trace**（模块内 `_cv_trace_depth` 计数），其 LLM/工具 span 自动挂到父 trace 的 spawn_subagent 节点下。
- **trace_id 回前端**：chat 是 SSE，响应头时机太早（trace 在流内才生成）→ 按任务预案在 **[RUN] 事件载荷加 `agentlens_trace_id` 字段**（向后兼容：快速问答/工作流路径无此字段，前端按钮保持隐藏）。`X-AgentLens-Trace-Id` 请求头（评测缝合协议）在两个聊天 SSE 端点入口读取并存入 contextvar，循环开 trace 时优先采用；无 header 自动生成 uuid4 hex。
- **零侵入纪律**：新模块所有入口 try/except/suppress 降级 no-op；SDK 缺失（容器镜像未装）→ 永久停用不重试；服务端没开 → SDK 队列丢弃只告警；上报字段截断上限 60k 字符防撑爆。

## 二、改动文件清单（yanshu，6 个；未 commit）

| 文件 | 改动 |
|---|---|
| **新增** `app/services/agentlens_observability.py` | Tracer 惰性单例（endpoint 读 `AGENTLENS_ENDPOINT` 默认 `http://127.0.0.1:8800`，project_id="yanshu"，开关 `AGENTLENS_ENABLED` 默认开）；`start_trace_from_headers(headers)`；`TraceScope`（trace 生命周期 + 深度守卫 + result_out.trace_id 回填 + output/状态写入）；`llm_span()` / `tool_span()` 异步上下文管理器（无活动 trace 时 yield None 直通）；`_clip_text/_clip_structure` 截断；`flush()`（测试收尾）。全部标准库 + agentlens，零 yanshu 依赖。 |
| `app/services/agent_loop.py` | ① `AgentLoopResult` 加 `trace_id: str \| None = None`；② `chat_complete`/`chat_stream` 原实现改名 `_chat_complete_impl`/`_chat_stream_impl`，公开名变为打点包装（局部 usage sink 记 span，`_merge_usage` 合并回调用方 sink 保持 yanshu 自己的 token 统计口径不变）；③ `run_agent_loop` 原实现改名 `_run_agent_loop_impl`，公开名变为 `TraceScope` 包装（进 trace、退写 output/status、异常原样上抛标 ERROR）；④ `execute_tool` 调用点包 `tool_span`（outcome["ok"]=False → span ERROR）；⑤ import 三个打点原语。 |
| `app/services/chat_agent_stream.py` | [RUN] 载荷追加 `agentlens_trace_id`（取 `result.trace_id`，向后兼容新增字段）。 |
| `app/routers/chat.py` | 两个聊天 SSE 端点（`chat_stream_with_history`、`chat_stream`）入口各加一行 `start_trace_from_headers(request.headers)` + 顶部 import。 |
| `app/templates/chat/chat.html` | ① extra_head 加抽屉/按钮专用 `<style>`；② 右上角加 `#agentlens-trace-btn`（🔍 执行轨迹，默认 hidden）；③ 加右侧滑出抽屉 `#agentlens-drawer`（头部 + iframe）；④ chat.js 版本号 v=141→142。 |
| `app/static/js/chat.js` | 新增 `AGENTLENS_PUBLIC_URL`（默认 `http://127.0.0.1:8800`，可用 `window.__AGENTLENS_PUBLIC_URL` 覆盖）+ `showAgentlensTrace/openAgentlensDrawer/closeAgentlensDrawer`（iframe src = `${PUBLIC_URL}/traces/{id}?embed=1`，ESC/✕ 关闭）；[RUN] 处理器里读 `agentlens_trace_id` 有值才显示按钮。 |

## 三、验证命令与结果

### 1. 静态检查（宿主机 + 容器）

```powershell
python -m compileall -q <4 个改动 py 文件>        # → OK
node --check app/static/js/chat.js                # → OK
docker compose exec -T app python -m ruff check <4 个改动 py 文件>   # → All checks passed!
```

### 2. yanshu 测试（容器内以**新挂载代码**跑，exec 起独立进程，未动运行中服务）

```powershell
docker compose exec -T app python -m pytest tests/test_agent_loop.py tests/test_agent_loop_guards.py `
  tests/test_subagent.py tests/test_tool_streaming.py tests/test_chat.py tests/test_workflow_engine.py `
  tests/test_deep_research.py tests/test_qa_runs.py tests/test_agent_turn_state.py -q
```

结果：**225 passed, 0 failed**（9 个与改动直接相关的测试文件；未跑全量 1317）。覆盖：LLM 包装不破坏既有 monkeypatch（`agent_loop.chat_complete`/`execute_tool` patch 全兼容）、子智能体嵌套、工具流式、聊天 SSE、workflow/deep_research 对 `chat_complete` 的消费。

### 3. 观测链路端到端（独立进程直接加载新模块 → 正在运行的 AgentLens 8800）

模拟 `run_agent_loop` 真实调用模式（trace_scope → llm_span → tool_span → finish），合成 trace 的 user_query 明确标注"合成 trace，非真实对话"：

- `GET /api/v1/traces?project_id=yanshu` → 能查到（total≥4）；
- trace 详情：status=SUCCESS，llm span `model=deepseek-chat`，**prompt_tokens=1200 / completion_tokens=300 / cost=0.000667 USD**（计价表命中）；retrieval span（search_web_papers）；子智能体语义：嵌套 trace_scope 不另开 trace，嵌套 llm span 挂父 trace；
- `start_trace_from_headers` 传入自定义 id → trace 采用该 id（缝合协议生效）；无 header → 自动生成 uuid4 hex 并入库；
- `GET /traces/<id>?embed=1` → **HTTP 200**；
- `AGENTLENS_ENABLED=0` → 全部 no-op，零上报（服务端无新 trace）。

### 4. 在线兼容性

- `Invoke-WebRequest http://127.0.0.1:8000/static/js/chat.js?v=142` → 内容含 `agentlens_trace_id`（只读挂载使新 JS 已被运行中容器提供）；旧后端不产生该字段 → 按钮不显示，**向后兼容在真实环境确认**。
- `git diff --check` → 干净；`git status --short` → 恰好 6 个文件（5 M + 1 新增）。

## 四、未完成项与风险

1. **端到端真实对话未跑（需要用户择机重启）**：lab-app 无 --reload，运行中的 uvicorn 还是旧代码；重启属于"动用户正在使用的服务"，本次纪律禁止。生效步骤（由用户执行）：
   ```powershell
   cd D:\zhuomian\agent\yanshu
   docker compose up -d --build app     # 重建并重启 app 容器（db/redis 不动）
   ```
   之后：聊天页发一个问题（工作模式）→ 回答完成后右上角出现「🔍 执行轨迹」→ 点击抽屉内嵌 `http://127.0.0.1:8800/traces/<id>?embed=1`；AgentLens `GET /api/v1/traces?project_id=yanshu` 查到真实 trace（llm span 有 model/tokens/cost，工具调用有 tool/retrieval span）。
2. **SDK 未进容器镜像**：容器内无 `agentlens` 包，重启后上报仍会被新模块静默停用。启用需在镜像里装 SDK，例如 requirements 追加 `-e` 不可行（只读挂载外），可选：把 `agent-lens/sdk` 目录 COPY 进镜像并 `pip install /opt/agentlens-sdk`，或发布 SDK 到内网 PyPI；也可临时 `docker cp` 已装 SDK 的 site-packages——建议走镜像改造（一行 Dockerfile COPY + pip install），改动不影响业务。
3. **`/agent/run` 未接缝合 header**：评测入口 `routers/agent.py::run_agent` 没有 Request 参数；接 header 需加 `request: Request` 形参 + 一行 `start_trace_from_headers(request.headers)`（约 2 行改动），留给 70 题评测接入时一并做。
4. **`.env.example` / README / PROJECT_LOG.md 未更新**：按 yanshu AGENTS.md，环境变量与服务变化应同步文档；因本次功能在重启前对用户不可见，留到重启生效时补（`AGENTLENS_ENDPOINT`、`AGENTLENS_ENABLED` 两个可选 env）。
5. **AgentLens 库里有 4 条合成验证 trace**（project_id=yanshu，user_query 均注明"合成 trace，非真实对话"：`bb22cc33…`、`aa11bb22…`、`05565d95…`、`01234567…`；其中 `01234567…` 含验证脚本早期两次崩溃留下的 2 条 ERROR llm span 残留）。无删除 API，未绕过服务端动 SQLite；可在面板手动忽略，或后续提供清理口。
6. **contextvar 传播依赖 Starlette 同任务语义**：SSE 端点入口 set 的 preferred trace_id 依赖"端点协程与流式响应体同任务"传播到 `run_agent_loop` task；已按代码链路审查 + SDK 语义推断可行，但**未经真实请求验证**（同第 1 条，等重启后用带 header 的 curl 确认）。即使不传播也只是降级为自动生成 id，不影响面板展示。
7. **前端历史消息无轨迹入口**：trace_id 只随本次 SSE 送达，刷新/历史消息不显示按钮（按任务定义"没有 trace_id 时按钮隐藏"）。

## 五、交接备注

- 打点链路一句话：`run_agent_loop`（开/收 trace）→ contextvar 上下文 → `chat_complete/chat_stream`（llm span，token 从 usage sink 回填）→ `execute_tool`（tool/retrieval span，ok=false → ERROR）→ SDK 后台线程批量 POST `/api/v1/ingest`。
- 抽屉地址可配：聊天页控制台 `window.__AGENTLENS_PUBLIC_URL = "http://<host>:8800"` 可覆盖默认值。
- 70 题评测（阶段 4 第 2 条）开工前：先做未完成项 2（SDK 进镜像）与 3（/agent/run 接 header），runner 按 `X-AgentLens-Trace-Id` 缝合即可复用本次全部打点。

## 六、2026-11-25 上线记录（主控执行）

- **前置检查**：yanshu 最近 20 分钟无聊天请求；容器内 `http://host.docker.internal:8800/api/health` 返回 200（Docker Desktop 下可直达宿主机回环端口）。
- **生效方式**：不重建镜像。`docker-compose.yml` app 服务加 `AGENTLENS_ENDPOINT=http://host.docker.internal:8800`、`AGENTLENS_ENABLED=1`，并以只读卷挂载 `../agent-lens/sdk/agentlens` → `/app/agentlens`（uvicorn 把 /app 放在 sys.path 上，`import agentlens` 直接可用）。备份：`docker-compose.yml.bak-autoclaw-20261125-agentlens`。`docker compose up -d app` 重建容器约 15 秒，health 200。
- **真实端到端**：`gui-test/_verify_agentlens_e2e.py`（测试账号登录 + `mode=agent` 真实提问，不打印密码）跑两次：第一次 trace `2b238133…` 暴露两个问题——① trace 的 user_query 是拼接了知识库快照的完整提示词；② yanshu 实际模型为 MiniMax-M3.1-Flash，单价表没有 → 成本 0。修复：`agentlens_observability.py` 新增 `_display_query`（取最后一个空行分隔的段落）；AgentLens `pricing.json` 补 `minimax-m3.1-flash`（官方价 $0.15 / $0.60 每百万 tokens 折人民币 1.08 / 4.32）。第二次 trace `86db3faf…`：问题显示为用户原话，MiniMax-M3.1-Flash 4146 入 / 1205 出，cost **$0.001345**，面板详情页正常。第一次的测试 trace 已删除。
- **副作用说明**：测试账号 `gui_tester@example.com` 下新增 2 条会话（第二次为 `7232e1de-2546-4e6c-bc9a-9008b12d2161`），两次真实模型调用合计约 1.1 万 tokens。
- **仍未做**：`/agent/run` 接 header；快速问答模式不产生轨迹。
- **2026-11-25 晚补充（浏览器真实使用时发现并修复）**：浏览器里的聊天走 `/chat/conversations/{id}/stream`，问题含「演示」时命中工作流桥接 `_flow_bridge_stream`，其收尾 `[RUN]` 不带 `agentlens_trace_id` → 前端按钮不显示（轨迹本身正常入库，13 步）。修复：`agentlens_observability.ensure_trace_id()` 新增；桥接入口取本次请求的轨迹 id（后台任务继承上下文，循环入口用同一 id 开 trace），收尾随 `[RUN]` 下发。重启 app 容器后复测：按钮出现，抽屉 iframe 指向 `/traces/404c4781…?embed=1`，轨迹 24 步 / 68.3 s / 135,264 tokens / $0.022967。另：轨迹记录比其 span 晚约 2 秒入库（SDK 攒批），刚答完立刻查列表会看到问题为空的桩记录，属正常。
- **2026-11-25 阶段二三前置收尾（施工方案 §0.3）**：`routers/agent.py` 的 `run_agent` 加 `request: Request` 形参 + `start_trace_from_headers(request.headers)`（`/agent/run` 也走缝合协议）。ruff 通过；相关 9 个测试文件 196 个用例通过。**缝合协议真实请求验证通过**：带自定义 `X-AgentLens-Trace-Id` 调 `/agent/run`（gui-test/_verify_agentlens_stitch.py），平台按同一 id 收到轨迹（project=yanshu，1396 tokens，$0.000249）。实测接口形状已补进 agent-lens 契约 §7.5。
- **运维事件**：Docker Desktop 于 2026-11-25 20:30 正常退出（exit 0，非崩溃），yanshu 全栈随之不可用；22:16 重新拉起后 11 个容器自启、health 200。期间一次用残缺环境变量启动导致「Error acquiring launcher lock」误报，改由资源管理器启动后恢复；旧锁文件已改名备份为 `*.lock.bak-20261125`（可删）。
- **yanshu 仓库改动（未 commit）**：`app/routers/chat.py`、`app/services/agent_loop.py`、`app/services/chat_agent_stream.py`、`app/services/agentlens_observability.py`（新）、`app/static/js/chat.js`、`app/templates/chat/chat.html`、`docker-compose.yml`、`gui-test/_verify_agentlens_e2e.py`（新）、`PROJECT_LOG.md`。
