# AgentLens —— 独立可观测与分桶评测平台完整实施计划

> **项目定位**：轻量自托管 Agent 可观测性（Observability）、分桶轨迹评测（Bucket Evaluation）与 A/B 回归对比平台。  
> **根目录**：`D:\zhuomian\agent\agent-lens\`  
> **核心原则**：通用解耦（不绑特定业务）、单进程零外置依赖（SQLite WAL + FastAPI + 静态前端打包）、面向 AI 全自动施工（Prompt + 验收判据闭环）。

---

## 一、 系统架构与技术选型

```
[ 被测 Agent 集群 (Python yanshu / Node zhuli / 任意 HTTP Agent) ]
        │
        ├─ 方式 1: HTTP 透传注入 Header `X-AgentLens-Trace-Id` (评测主动发题)
        └─ 方式 2: 轻量 SDK / 代理异步上报 (正常运行打点)
        ▼
┌─────────────────────────────────────────────────────────────────┐
│               AgentLens 服务端 (FastAPI 8000 端口)               │
│                                                                 │
│  [API 路由]                                                      │
│    ├── POST /api/v1/ingest           批量 Span / Trace 异步写入  │
│    ├── GET  /api/v1/traces           查询与瀑布流树状接口        │
│    ├── CRUD /api/v1/datasets         分桶数据集管理与一键用例录入│
│    ├── POST /api/v1/experiments/run  并发评测调度器              │
│    └── GET  /api/v1/experiments/diff A/B 双树横向对比接口        │
│                                                                 │
│  [评测评分器 Evaluators]                                         │
│    ├── 轨迹工具判定器 (ToolEvaluator: 严格序列 / 集合容差 / 零工具)│
│    ├── 步数与死循环守卫 (StepBudgetEvaluator)                    │
│    ├── 证据链反向溯源防幻觉 (HallucinationEvaluator)            │
│    └── LLM-as-a-Judge 裁判 (LLMJudgeEvaluator)                  │
│                                                                 │
│  [持久层 SQLite (WAL Mode)]                                     │
│    ├── traces / spans (可观测调用树)                            │
│    └── datasets / experiments / experiment_runs (评测与实验)    │
│                                                                 │
│  [静态前端托管 (React + Vite + Tailwind 产物)]                  │
│    └── GET /* -> 静态资源 / 瀑布图看板 / 抽屉式嵌入 (?embed=1) │
└─────────────────────────────────────────────────────────────────┘
```

---

## 二、 核心数据库表设计 (SQLite WAL)

```sql
-- 1. 项目隔离表
CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- 2. Trace 根记录（单次完整会话/请求）
CREATE TABLE IF NOT EXISTS traces (
    id TEXT PRIMARY KEY,             -- trace_id
    project_id TEXT NOT NULL,
    session_id TEXT,
    user_query TEXT,
    output TEXT,
    status TEXT DEFAULT 'SUCCESS',   -- SUCCESS | ERROR | TIMEOUT
    latency_ms INTEGER,
    total_tokens INTEGER DEFAULT 0,
    cost_usd REAL DEFAULT 0.0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- 3. Span 节点表（树状调用步骤）
CREATE TABLE IF NOT EXISTS spans (
    id TEXT PRIMARY KEY,
    trace_id TEXT NOT NULL,
    parent_id TEXT,                  -- 支持树状父子层级
    name TEXT NOT NULL,              -- 如 "paper_search", "deepseek-chat"
    span_type TEXT NOT NULL,         -- 'llm' | 'tool' | 'retrieval' | 'chain'
    input TEXT,                      -- JSON string
    output TEXT,                     -- JSON string
    status TEXT DEFAULT 'SUCCESS',
    latency_ms INTEGER,
    model TEXT,
    prompt_tokens INTEGER DEFAULT 0,
    completion_tokens INTEGER DEFAULT 0,
    cost_usd REAL DEFAULT 0.0,
    start_time TIMESTAMP,
    end_time TIMESTAMP,
    FOREIGN KEY(trace_id) REFERENCES traces(id)
);
CREATE INDEX IF NOT EXISTS idx_traces_proj ON traces(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_spans_trace ON spans(trace_id);

-- 4. 评测数据集与用例
CREATE TABLE IF NOT EXISTS datasets (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS dataset_items (
    id TEXT PRIMARY KEY,
    dataset_id TEXT NOT NULL,
    bucket TEXT NOT NULL,            -- 'A_single_tool' | 'B_multi_step' | 'C_trap_rejection'
    input TEXT NOT NULL,             -- 用户 Prompt / 考题
    expected_tools TEXT,             -- 预期工具 JSON 数组，如 ["paper_search"]
    expected_behavior TEXT,          -- 预期行为: "refusal" | "normal_answer"
    metadata TEXT                    -- 扩展字段
);

-- 5. 评测实验与批次
CREATE TABLE IF NOT EXISTS experiments (
    id TEXT PRIMARY KEY,
    dataset_id TEXT NOT NULL,
    name TEXT NOT NULL,              -- 如 "Prompt-v2.1 对比基线"
    status TEXT DEFAULT 'RUNNING',   -- RUNNING | COMPLETED | FAILED
    total_count INTEGER DEFAULT 0,
    passed_count INTEGER DEFAULT 0,
    metrics_summary TEXT,            -- 分桶统计 JSON
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS experiment_runs (
    id TEXT PRIMARY KEY,
    experiment_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    trace_id TEXT,                   -- 缝合生成的完整 Trace ID
    status TEXT,                     -- PASS | FAIL
    actual_tools TEXT,               -- 实际调用工具列表 JSON
    actual_output TEXT,
    score REAL,
    failure_reason TEXT,             -- 失败归因
    eval_details TEXT                -- 各评分器明细 JSON
);
```

---

## 三、 四阶段落地执行计划（可直接指派给 AI）

### 阶段 1：可观测底座与看诊台（P1）
* **施工范围**：`server/`、`sdk/`、`web/` 基础框架
* **AI 提示词**：
  ```text
  【任务目标】：初始化 AgentLens 阶段一：FastAPI + SQLite WAL 存储 + 批量 Ingest API + 轻量 Python SDK + 前端瀑布流看板。
  【根目录】：D:\zhuomian\agent\agent-lens\
  【具体要求】：
  1. server/：
     - 使用 FastAPI + aiosqlite，启动时自动执行 PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; 初始化表结构。
     - POST /api/v1/ingest：接收 BatchIngestRequest（含 traces 与 spans），事务批量写入。
     - GET /api/v1/traces：分页筛选；GET /api/v1/traces/{id}：组装嵌套 Span 树。
     - 内置国产常用模型单价表（DeepSeek-V3/R1、Qwen-2.5 全系、GLM-4），自动计算 cost_usd。
  2. sdk/agentlens/：
     - contextvars 维护当前 trace_id 和 active_span_id。
     - 上下文管理器语法：with tracer.trace("query"): with tracer.span("search", "tool"): ...
     - 内存环形队列 + 后台守护线程（满 20 条或每 2 秒批量刷到 /ingest，网络失败本地丢弃不阻塞业务）。
  3. web/：
     - React + Vite + Tailwind CSS，开发 Traces 列表页与 Trace 详情页。
     - 详情页左侧展示 Span 树甘特瀑布图（耗时比例条、状态红绿标识、类型 Badge），右侧查看具体 Span 的输入输出 JSON 与 Token/成本详情。
     - 支持 URL 参数 ?embed=1（隐藏侧边栏，供抽屉模式内嵌）。
  【验收标准】：
     - 运行 python test_mock_agent.py 模拟产生包含 LLM + Tool + Retrieval 的复合调用，SDK 成功上报。
     - 打开前端页面能看到完整的树状结构与成本计算。
  ```

---

### 阶段 2：通用评测引擎与分桶管理（P2）
* **施工范围**：`server/app/services/evaluator.py`、`runner.py`、前端 Dataset 模块
* **AI 提示词**：
  ```text
  【任务目标】：构建 AgentLens 阶段二：分桶数据集管理 + 通用 HTTP 评测执行器 + 三类自动化评分器。
  【根目录】：D:\zhuomian\agent\agent-lens\
  【具体要求】：
  1. 数据集管理：
     - POST /api/v1/datasets/{id}/items/import：支持导入 JSONL（含 bucket: A/B/C、input、expected_tools、expected_behavior）。
     - 在阶段一的 Trace 详情页右上角增加「一键转用例」：自动抓取当前 Trace 的 query 和工具列表弹窗填入，选定 bucket 后入库。
  2. 通用评测调度器 (server/app/services/runner.py)：
     - Target 适配器支持 HTTP 模式：接收 target_url（如 http://127.0.0.1:8001/chat）。
     - 并发控制：asyncio.Semaphore(3)（防止压垮本地 Agent 或触发 API 429）。
     - 跨进程 Trace 缝合协议：向被测 Agent 发请求时带上 Header `X-AgentLens-Trace-Id: <uuid>`。
     - 被测 Agent 执行完成后，评测器等待 500ms，直接按 trace_id 查询本地已写入的完整 Span 树进行判定。
  3. 评分器套件 (server/app/services/evaluators/)：
     - ToolMatchEvaluator：支持 strict（严格顺序相等）、subset（包含必需工具）、zero_tool（专测 C 桶：调用了检索工具即判 0 分）。
     - StepBudgetEvaluator：步数是否超过阈值，是否存在连续 3 次相同入参的死循环。
     - HallucinationEvaluator：自动提取模型最终输出里的引用标识（如 [1] / DOI），与同 Trace 下 retrieval span 的 chunks 进行比对，出现未收录源即判定幻觉。
     - LLMJudgeEvaluator：针对开放性问答调用本地或 API 裁判模型打分并输出判分依据。
  【验收标准】：
     - 导入 10 条样本题（含 A/B/C 三桶），启动评测任务。
     - 跑完后自动产出总通过率、分桶得分表（A桶单工具率、B桶链路率、C桶拒答率）。
  ```

---

### 阶段 3：A/B 竞技场与调用树 Diff 对比看板（P3）
* **施工范围**：`server/app/api/experiments.py`、前端 A/B 对比页
* **AI 提示词**：
  ```text
  【任务目标】：构建 AgentLens 阶段三：A/B 对比评测看板与调用树左右并排 Diff 视图。
  【根目录】：D:\zhuomian\agent\agent-lens\
  【具体要求】：
  1. 对比聚合接口：
     - GET /api/v1/experiments/compare?exp_a=<id>&exp_b=<id>：
       对比两批次在同一数据集下的指标差异（总通过率变化、各桶通过率 Diff、P95 延迟对比、总 Token 成本对比）。
       按「退步项优先（A过B不过）」排序列出用例差异清单。
  2. 前端 A/B 竞技场页面 (web/src/pages/ExperimentCompare.tsx)：
     - 顶部：雷达图或横向柱状图展示两大版本的 准确率 vs 延迟 vs 成本。
     - 中间：退步用例预警列表（高亮标注：如“Prompt 改动后，C 桶陷阱题出现过度检索”）。
     - 底部核心：双树并排 Diff（Side-by-Side Trace Diff）：
       点击任意一条用例，左侧展开版本 A 的 Span 调用瀑布树，右侧展开版本 B 的 Span 调用瀑布树，不同节点（工具增减、参数变更、报错节点）用红绿色高亮。
  【验收标准】：
     - 创建同一个数据集的两个实验批次（模拟 v1 缺陷版 与 v2 修复版）。
     - 页面能清晰标出哪道题从 FAIL 变成 PASS，并能左右对照看调用的工具步骤差异。
  ```

---

### 阶段 4：集成研枢 (yanshu) 与全流程闭环（P4）
* **施工范围**：`D:\zhuomian\agent\yanshu\` 接入 SDK，`agent-lens` 托管运行
* **AI 提示词**：
  ```text
  【任务目标】：将 yanshu（研枢）接入 AgentLens，导入 70 条黄金评测集并跑通全自动化评测。
  【代码路径】：
     - 被测项目：D:\zhuomian\agent\yanshu
     - 平台项目：D:\zhuomian\agent\agent-lens
  【具体要求】：
  1. yanshu 改造（无侵入）：
     - 在 yanshu 安装/引入 agentlens SDK。
     - 在 app/services/agent_loop.py 中读取请求头 X-AgentLens-Trace-Id；若存在则以该 ID 开启 trace，在工具调用与 LLM 生成前后打点 span。
     - yanshu 前端聊天界面右上角加「🔍 执行轨迹」按钮，点击弹出抽屉嵌入 http://localhost:8000/traces/{trace_id}?embed=1。
  2. 数据集灌入：
     - 读取 yanshu/docs/DESIGN-agent轨迹评测.md 中设计的三桶用例，整理为 70 条标准 jsonl 导入 AgentLens。
  3. 实跑与回归：
     - 通过 AgentLens 对 yanshu 触发一次全量 70 题评测，生成首期《研枢 Agent 决策与轨迹评估报告》。
  【验收标准】：
     - yanshu 页面能直接调出 AgentLens 轨迹抽屉。
     - AgentLens 上成功跑出 70 条分桶评测数据，最差桶（C 桶）和各指标口径与设计图纸吻合。
  ```

---

## 四、 面试硬核问答与设计取舍背书

在向面试官介绍该项目时，重点阐述以下决策逻辑：

1. **为什么自研而不直接用 Langfuse？**
   - **部署成本**：Langfuse v4 生产级依赖 6 个组件（PG + ClickHouse + Redis + S3 + Worker + Web），中小团队单机部署运维代价极大；AgentLens 基于 **SQLite WAL**，单进程单端口搞定，毫秒级冷启动。
   - **闭环核心不同**：通用平台偏向“被动收集日志”；AgentLens 核心是**“分桶主动评测 + 坏例一键入库 + 轨迹双树并排 Diff”**的调优闭环。
   - **本土化**：开箱即用的国产主流大模型 Token 计价，企业级微信/Webhook 告警。

2. **如何实现解耦的“白盒”评测？**
   - 传统评测要么是黑盒（只看 Agent 最终回答），要么强耦合代码。
   - AgentLens 提出 **`Target Adapter + Trace-Id 缝合协议`**：评测引擎通过 HTTP Header 注入 `X-AgentLens-Trace-Id`，被测 Agent 内部 SDK 照常上报；评测引擎凭此 ID 直接拉取完整的执行树做工具和步数审计，实现**跨语言、零业务耦合的白盒轨迹判定**。

3. **评测分桶与反幻觉设计的方法论**：
   - **A 桶单工具 / B 桶多步串行 / C 桶陷阱**：重点在 C 桶（常识题不该搜、明确没有的承认没有），解决 Agent“过度检索、逢问必搜”的行业通病。
   - **证据链溯源校验**：自动提取回答中的引用符号，反向比对 Trace 内部 Retrieval Span 真实返回的文档切片，杜绝“回答看着对、引用纯造假”的模型幻觉。
