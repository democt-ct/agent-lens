# AgentLens 接口契约 v1（阶段一：可观测底座与看诊台）

> 2026-11-24 定稿。服务端 `server/`、SDK `sdk/`、网页 `web/` 三方并行施工，**全部以本文件为准**；要改字段先改这里。
> 通用约定：ID 为 uuid4 的 hex 字符串；时间一律 ISO 8601 UTC（如 `2026-11-24T08:00:00.123+00:00`）；接口全部 JSON；错误统一 `{"detail": "..."}`。
> 服务端口 8000。前端开发服务器 5173，`/api` 代理到 8000。

---

## 1. 接口清单

### 1.1 `GET /api/health`

```json
{"ok": true, "db": "server/data/agentlens.db", "traces": 123}
```

### 1.2 `POST /api/v1/ingest` —— 批量写入（SDK 唯一入口）

请求：

```ts
interface BatchIngestRequest {
  project_id?: string;      // 可选，默认 "default"；作为 traces[].project_id 的缺省值
  traces?: TraceIn[];
  spans?: SpanIn[];
}

interface TraceIn {
  id: string;               // 必填，trace_id
  project_id?: string;      // 缺省取顶层 project_id，再缺省 "default"
  session_id?: string | null;
  user_query?: string | null;
  output?: string | null;
  status?: "SUCCESS" | "ERROR" | "TIMEOUT";   // 缺省 SUCCESS
  latency_ms?: number | null;
  created_at?: string;      // ISO 8601；缺省 = 服务端当前 UTC 时间
}

interface SpanIn {
  id: string;
  trace_id: string;
  parent_id?: string | null; // 父 span 的 id；根节点为 null
  name: string;              // 如 "paper_search" / "deepseek-chat"
  span_type: "llm" | "tool" | "retrieval" | "chain";
  input?: any;               // 任意 JSON 值；服务端存 JSON 字符串
  output?: any;
  status?: "SUCCESS" | "ERROR" | "TIMEOUT";
  latency_ms?: number | null;
  model?: string | null;     // llm 类型必填，用于计价
  prompt_tokens?: number;    // 缺省 0
  completion_tokens?: number;// 缺省 0
  cost_usd?: number | null;  // null/缺省 → 服务端按 model 查单价表计算；显式给数则原样存
  start_time?: string;       // ISO 8601
  end_time?: string;
}
```

响应 200：

```json
{"ok": true, "traces": 2, "spans": 9}
```

写入语义（服务端必须做到）：

1. 先写 traces，再写 spans；同一 id 重复出现用 **upsert**（`INSERT ... ON CONFLICT(id) DO UPDATE`），SDK 重发不会产生重复行。**不要**用 `INSERT OR REPLACE`（会先删旧行，带子节点时出外键问题），也不要开 `PRAGMA foreign_keys`。
2. span 的 `trace_id` 在 traces 表里不存在 → 自动建一条**桩 trace**（project_id 取顶层 project_id 或 "default"，user_query 为 NULL，status SUCCESS），保证 span 不丢。
3. 写完 span 后，对本批涉及的每个 trace_id 重算：`total_tokens = SUM(prompt_tokens + completion_tokens)`，`cost_usd = SUM(span.cost_usd)`，写回 traces 表。
4. cost 计算：`model` 去空格、转小写后匹配 `server/app/pricing.json`；带 `/` 前缀的（如 `dashscope/qwen-plus`）取最后一段再匹配；查不到 → cost = 0，不报错。单价表结构见 §3。
5. 校验失败 422（FastAPI 默认格式即可）；traces 与 spans 都为空 → 400 `{"detail":"empty batch"}`。

### 1.3 `GET /api/v1/traces` —— 分页列表

查询参数：`project_id`（可选）、`status`（可选）、`q`（可选，模糊匹配 user_query / output / id）、`limit`（默认 50，最大 200）、`offset`（默认 0）。按 `created_at` 倒序。

```ts
interface TraceOut {
  id: string; project_id: string; session_id: string | null;
  user_query: string | null; output: string | null;
  status: string; latency_ms: number | null;
  total_tokens: number; cost_usd: number; created_at: string;
  span_count: number;          // 该 trace 下 span 数
}

{ "items": TraceOut[], "total": 123, "limit": 50, "offset": 0 }
```

### 1.4 `GET /api/v1/traces/{trace_id}` —— 详情（嵌套 Span 树）

```ts
interface SpanOut {
  id: string; trace_id: string; parent_id: string | null;
  name: string; span_type: string;
  input: any; output: any;     // 服务端把存的 JSON 字符串解析后返回；解析失败给原字符串
  status: string; latency_ms: number | null; model: string | null;
  prompt_tokens: number; completion_tokens: number; cost_usd: number;
  start_time: string | null; end_time: string | null;
  children: SpanOut[];         // 子节点，按 start_time 升序
}

{ "trace": TraceOut, "spans": SpanOut[] }   // spans 只含根节点（parent_id 为 null 或指向不存在的节点）
```

404 → `{"detail":"trace not found"}`。

### 1.5 `GET /api/v1/projects`

```json
[{"id": "default", "name": "default", "trace_count": 12}]
```

projects 表没有的 project_id，列表里也要出现（从 traces 表聚合），name 就等于 id。

### 1.6 静态前端托管

- `web/dist/index.html` 存在：`GET /` 返回它；任何**不以 `/api/` 开头**且在 dist 里找不到对应文件的路径（如 `/traces/abc`）也返回 `index.html`（单页应用回退）；`/assets/*` 等静态文件直接给文件。
- 不存在：`GET /` 返回 `{"service":"AgentLens","frontend":"not built","hint":"cd web && npm install && npm run build"}`。
- 缓存头（2026-11-25 补）：`index.html` 与单页回退响应带 `Cache-Control: no-cache`（重新构建后浏览器立刻拿到新页面）；`assets/*`（文件名带内容哈希）带 `Cache-Control: public, max-age=31536000, immutable`。
- 服务端启动时自动建 `server/data/` 目录，库文件 `server/data/agentlens.db`（可用环境变量 `AGENTLENS_DB_PATH` 覆盖）。CORS 允许 `http://localhost:5173`。

---

## 2. SDK 使用面（`sdk/agentlens/`，仅标准库，零第三方依赖）

```python
from agentlens import Tracer

tracer = Tracer(endpoint="http://127.0.0.1:8000", project_id="patient-agent",
                flush_interval=2.0,   # 每 2 秒刷一次
                max_batch=20,          # 攒满 20 条也立刻刷
                queue_size=10000)      # 环形队列上限，满了丢最老的

with tracer.trace("answer_question", user_query=q, session_id=sid) as t:
    # trace_id 可显式传入（阶段二"缝合协议"用）：tracer.trace(..., trace_id=incoming_id)
    with tracer.span("plan", "chain") as s:
        s.input = {"question": q}
        s.output = {"plan": [...]}
    with tracer.span("deepseek-chat", "llm", model="deepseek-chat") as s:
        s.input = messages
        s.output = text
        s.set_usage(prompt_tokens=1200, completion_tokens=300)
    t.output = answer
tracer.flush()    # 阻塞到队列清空；atexit 也会自动调
tracer.close()
```

必须满足：

- `contextvars` 维护当前 trace_id 与"当前活动 span"，`with` 嵌套即父子关系（parent_id = 创建时活动的 span）。
- `trace` / `span` 退出时记录 latency_ms（真实计时）、start_time / end_time（ISO 8601 UTC）。
- 业务代码块抛异常 → 该 span 状态 ERROR，trace 状态 ERROR，**异常原样抛出**不吞。
- 后台守护线程刷队列；用 `urllib.request` POST；网络失败/非 2xx → 丢弃本批并 `logging.warning`，**绝不向业务线程抛异常**。
- 线程安全（多线程同时打点不会串 trace）。
- 安装方式（2026-11-24 实测）：`python -m pip install setuptools` 后 `python -m pip install -e ./sdk --no-build-isolation`（直接 `pip install -e ./sdk` 在本机会因 pip 隔离构建找不到 setuptools 而失败）；也能直接 `sys.path.insert(0, "sdk")` 后 import。

---

## 3. 单价表 `server/app/pricing.json`

```json
{
  "_note": "参考单价：人民币元 / 百万 tokens，2026-11 按各家公开定价页整理的近似值，随时可改；未收录模型 cost=0",
  "cny_per_usd": 7.2,
  "models": {
    "deepseek-chat":     {"label": "DeepSeek-V3",    "input": 2.0, "output": 8.0},
    "deepseek-reasoner": {"label": "DeepSeek-R1",    "input": 4.0, "output": 16.0},
    "qwen-turbo":        {"label": "Qwen-2.5 Turbo", "input": 0.3, "output": 0.6},
    "qwen-plus":         {"label": "Qwen-2.5 Plus",  "input": 0.8, "output": 2.0},
    "qwen-max":          {"label": "Qwen-2.5 Max",   "input": 2.4, "output": 9.6},
    "glm-4-flash":       {"label": "GLM-4 Flash",    "input": 0.0, "output": 0.0},
    "glm-4-air":         {"label": "GLM-4 Air",      "input": 1.0, "output": 1.0},
    "glm-4-plus":        {"label": "GLM-4 Plus",     "input": 5.0, "output": 10.0}
  }
}
```

`cost_usd = (prompt_tokens * input + completion_tokens * output) / 1_000_000 / cny_per_usd`。
例：deepseek-chat 1200 入 / 300 出 → (2400 + 2400) / 1e6 / 7.2 ≈ **0.000667 USD**。

---

## 4. 网页（`web/`，Vite + React + TypeScript + Tailwind v4）

- 路由：`/` → 重定向 `/traces`；`/traces` 列表页；`/traces/:id` 详情页。URL 参数 `?embed=1` 时隐藏顶栏/侧边栏/返回按钮，只留内容（供抽屉内嵌）。
- 列表页：筛选（项目下拉 ← `/api/v1/projects`、状态下拉、关键词）、表格列：时间 / 用户问题（截断） / 状态徽标 / 延迟 / Tokens / 成本 / Span 数；点击行进详情；上一页/下一页；空状态提示「还没有数据，先运行 python test_mock_agent.py」。
- 详情页：顶部摘要（trace id、状态、用户问题、最终输出可折叠、总耗时、总 tokens、总成本、span 数）；左侧 **Span 树瀑布图**，右侧 **Span 检视器**。
- 瀑布图：每行 = 缩进（按深度）+ 名称 + 类型徽标（llm / tool / retrieval / chain，四色）+ 状态点 + 耗时条；条的位置/宽度 = `(start_time - 最早 start_time) / 总时长`，用真实时间不用累计；ERROR/TIMEOUT 行红色标识；行可点击，选中高亮。
- 检视器：名称、类型、模型、状态、开始/结束时间、耗时、prompt/completion tokens、成本；输入 / 输出两块 JSON 折叠展示（`JSON.stringify(x, null, 2)`）。
- 文案用中文；界面干净可读，浅色为主。
- `vite.config.ts` 里 `server.proxy["/api"]` 默认指向 `http://127.0.0.1:8000`，可用环境变量 `AGENTLENS_API` 覆盖（本机 8000 被占时：`$env:AGENTLENS_API="http://127.0.0.1:8800"; npm run dev`）；`npm run build` 产出 `web/dist/`，由服务端托管（这条路不走代理，端口跟着服务端走）。

---

## 5. 目录与运行

```
agent-lens/
├── server/
│   ├── requirements.txt
│   └── app/
│       ├── __init__.py
│       ├── main.py          # FastAPI 实例、路由注册、静态托管、CORS、/api/health
│       ├── db.py            # aiosqlite 连接、PRAGMA、建表、关库
│       ├── pricing.py       # 读单价表、算 cost
│       ├── pricing.json
│       └── routers/
│           ├── __init__.py
│           ├── ingest.py    # POST /api/v1/ingest
│           └── traces.py    # GET /api/v1/traces、/traces/{id}、/projects
├── sdk/
│   ├── pyproject.toml
│   ├── README.md            # 三十行以内的用法说明
│   ├── tests/test_tracer_offline.py   # 离线自测（stdlib unittest + 本地桩服务器）
│   └── agentlens/
│       ├── __init__.py      # 导出 Tracer
│       └── tracer.py
├── web/                     # 见 §4
├── test_mock_agent.py       # 模拟被测 Agent（见 §6）
└── .gitignore
```

启动：

```powershell
# 本机 8000 被 Docker 容器 lab-app 占用（2026-11-24），实际用 8800；契约里的 8000 是设计默认值
python -m uvicorn server.app.main:app --port 8800      # 在仓库根目录执行
$env:AGENTLENS_ENDPOINT="http://127.0.0.1:8800"; python test_mock_agent.py   # 另开一个终端，往 8800 打点（默认 8000）
# 浏览器打开 http://127.0.0.1:8800/traces
```

依赖：`server/requirements.txt` = fastapi、uvicorn、aiosqlite（不钉小版本，`>=` 即可）。

---

## 6. 模拟被测 Agent `test_mock_agent.py`（仓库根目录）

模拟一个"患者问答 Agent"跑两条 trace，然后 `flush()` 并打印两条 trace 的详情页链接：

1. **成功样例**：trace「患者用药咨询」→ span chain「plan」→ span llm「deepseek-chat」（1200 入 / 300 出，input 为 messages 列表，output 为文本）→ span retrieval「paper_search」（input 查询词，output 为带 `[1] [2]` 编号的文献片段列表）→ span tool「calculator」（input 表达式，output 数值）→ span llm「deepseek-chat」（800 入 / 200 出，output 引用了 `[1]`）→ trace.output 为最终回答。
2. **失败样例**：trace「症状自查」→ span chain「diagnose」里再嵌 span tool「symptom_lookup」，tool 里故意 `raise RuntimeError("database locked")`（验证 ERROR 状态与异常透传，脚本里 try/except 接住继续）；trace 最终 status 应为 ERROR。

每个 span 之间 `time.sleep(0.05~0.2)` 让瀑布图有真实耗时。脚本开头：若 `import agentlens` 失败则 `sys.path.insert(0, os.path.join(os.path.dirname(__file__), "sdk"))`。服务端没起时脚本要给出友好提示（"先启动服务端：python -m uvicorn server.app.main:app --port 8000"），不要栈溢出式报错。

---

## 7. 阶段二、三接口补充（契约 v2 配套，2026-11-25）

> 完整契约见 docs/契约与施工方案-阶段二三-评测体系.md §2、§4；本节只补它引用到但没有写全的类型与口径。冲突时以施工方案为准。

### 7.1 数据集

```ts
interface DatasetItemOut {
  id: string; dataset_id: string; bucket: string; input: string;
  expected_tools: string[];            // 库里存 JSON 字符串，接口一律返回数组；C 桶陷阱题即 []
  expected_behavior: string | null;    // 缺省 "normal_answer"
  metadata: Record<string, any> | null;
}
```

- `DELETE /api/v1/datasets/{id}` → 200 `{"ok":true,"deleted_items":N}`；不存在 404
- 导入接口 `POST /api/v1/datasets/{id}/items/import`：body 为 `{"items": [...]}` 或 `{"jsonl": "..."}`（`#` 开头为注释行）；响应 `{"ok":true,"imported":N,"skipped":N,"errors":[...]}`，单条格式错误只跳过该条并写进 errors

### 7.2 实验

```ts
interface ExperimentOut {
  id: string; dataset_id: string; project_id: string; name: string; tag: string | null;
  status: "RUNNING" | "COMPLETED" | "FAILED" | "CANCELED";
  total_count: number; completed_count: number; passed_count: number;
  metrics_summary: MetricsSummary | null;    // 结构见施工方案 §2.4
  config: { target: TargetConfig; evaluators: EvaluatorConfig; concurrency: number; timeout_sec: number };
  created_at: string; finished_at: string | null; error: string | null;
}

interface ExperimentRunOut {
  id: string; experiment_id: string; item_id: string; bucket: string; input: string;
  trace_id: string | null;
  status: "PASS" | "FAIL" | "TIMEOUT" | "ERROR";
  score: number;                          // 启用评分器得分的均值；pass/fail 型 1.0/0.0，llm_judge 为 score/5
  actual_tools: string[];                 // 按 start_time 升序的 tool/retrieval span 名，ERROR 的也算
  actual_output: string | null;           // trace.output，为空则取 HTTP 响应 output_path 的值
  failure_reason: string | null;          // 首个失败评分器的简明原因
  eval_details: Record<string, { passed: boolean; score: number; reason: string; details: object }>;
  latency_ms: number | null; total_tokens: number; cost_usd: number;
}
```

- `status` 口径：全部启用评分器 pass → PASS；任一 fail → FAIL；超时 → TIMEOUT；请求异常 → ERROR
- `POST /api/v1/experiments` → 200 返回 ExperimentOut（已起后台任务）；`tag` 存在 `config_json.tag`
- `GET /api/v1/experiments/{id}` → ExperimentOut 并带 `runs: ExperimentRunOut[]`
- `POST /api/v1/experiments/{id}/cancel` → 200 `{"ok":true,"status":"CANCELED"}`；实验已结束返回 409
- `DELETE /api/v1/experiments/{id}` → 200 `{"ok":true,"deleted_runs":N}`

### 7.3 评分器结果与指标口径

- `EvalResult = { name, passed, score, reason, details }`；聚合时 `failure_reason` 取第一个 `passed=false` 的 `reason`
- `tool_match.auto_by_bucket`：bucket 以 `C` 开头（`C_trap_rejection` 或种子集的 `C`）→ zero_tool；其余 → subset
- `hallucination` 失败时 `details.ungrounded_citations` 列出未溯源的引用
- `metrics_summary`：`tool_accuracy` = tool_match 通过数 / 已完成 run 数；`hallucination_rate` = 幻觉失败 run 数 / 已完成 run 数；`p95_latency_ms` 按 run 的 `latency_ms` 取 95 分位；`worst_bucket` = 通过率最低的桶

### 7.4 mock Target（零成本回归）

- `good`：预期工具各调一次，回答带真实引用（引用取自自身 retrieval span 的 output）
- `over_retrieve`：在预期之外多调 2–3 个检索工具（C 桶会调检索 → zero_tool 失败）
- `hallucinate`：回答里带一个证据池中不存在的 DOI
- mock 写入 traces/spans 走服务端内部 ingest 路径（保证树结构与计价一致），`project_id="mock"`，`session_id` 带 `mock:<profile>` 便于清理

### 7.5 yanshu 预设（HTTP Target，2026-11-25 实测）

- `url: http://127.0.0.1:8000/agent/run`，`method: POST`，`Content-Type: application/json`
- `body_template: {"message": "{{input}}"}`（可选 `max_rounds`、`total_budget_s`，不传则跟随 yanshu 配置）
- 响应 JSON：`{answer, stopped_reason, rounds_used, steps[], llm_error}` → **`output_path: "answer"`**；模型不可用时返回 502
- 鉴权：JWT Cookie（`access_token`）。测试号可用 `POST /auth/test-login`（空表单）一键获取，有限流；Cookie 由用户在新建实验表单里粘贴
- 缝合已实测：请求头 `X-AgentLens-Trace-Id` 指定的 id 原样成为平台里的 trace id（gui-test/_verify_agentlens_stitch.py，2026-11-25）
