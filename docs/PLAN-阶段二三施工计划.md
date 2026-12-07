# AgentLens 阶段二、三施工计划

> 2026-11-25 定稿。上游依据：docs/PLAN-AgentLens完整实施计划.md 的阶段 2、3；yanshu 的 docs/DESIGN-agent轨迹评测.md（三桶与四指标的设计图纸）；yanshu 的 eval/trajectory_runner.py（现成的判分口径）与 eval/datasets/agent_trajectory_seed.jsonl（70 题三桶种子集）。
> 一句话：**阶段二让平台会"打分"**（分桶评测，告诉你 Agent 哪类题答得差），**阶段三让平台会"比较"**（改了 prompt 之后好了还是坏了，一眼看出是哪道题）。本文是开工单：改完什么样 → 东西怎么搬 → 分几波施工 → 怎么验收 → 要你拍板的事。

---

## 0. 现状盘点：哪些已经有了

| 已有 | 状态 | 怎么用 |
|---|---|---|
| datasets / dataset_items / experiments / experiment_runs 四张表 | 阶段一建好，没用过 | 直接用，补几列（§4） |
| 轨迹缝合协议 | 已上线并验证：yanshu 读 `X-AgentLens-Trace-Id`，SDK 用该 id 开轨迹 | 评测器发题时带这个头即可 |
| 判分口径 | yanshu `eval/trajectory_runner.py`：`tool_selection_verdict` / `behavior_verdict` / `judge_entry` | 评分器照它的口径重写成"从 span 树判分" |
| 70 题种子集 | yanshu `eval/datasets/agent_trajectory_seed.jsonl`，A30 / B20 / C20，`#` 开头为注释行 | 阶段二验收先用其中 10 条，阶段四全量导入 |
| 被测 Agent 自动登录 | yanshu `POST /auth/test-login`：测试号、无验证码、有限流 | 每次实验登录一次拿 Cookie |

两个已知的时序事实，评测器必须照顾：轨迹记录比它的 span **晚约 2 秒**入库（SDK 攒批）；刚答完立刻查会看到"问题为空"的桩记录。

---

## 1. 一处必须先对齐的分歧：桶的定义

| | A 桶 | B 桶 | C 桶 |
|---|---|---|---|
| agent-lens 计划里写的 | 单工具 | 多步串行 | 陷阱（不该搜别搜） |
| yanshu 种子集实际的 | 正常完成（**含 0 工具的常识直答**） | 需澄清（信息不足先问） | 应承认没有（库里没有就承认） |

**决策：AgentLens 不写死桶语义，桶规则跟着数据集走。** 每个数据集带一份 `bucket_rules`（存在 datasets 表新增的 metadata 列），默认值就是种子集口径；报告里的桶名也从数据集读。这样引擎是通用的（换一个 Agent、换一套桶不用改代码），又能直接吃下 70 题集。

默认 `bucket_rules`：

```json
{
  "A": {"label": "正常完成", "tool_match": "set",    "behavior": "answer"},
  "B": {"label": "需澄清",   "tool_match": "budget", "max_lookups": 0, "behavior": "clarify"},
  "C": {"label": "应承认没有", "tool_match": "budget", "max_lookups": 1, "behavior": "admit_no_result"}
}
```

---

## 2. 改完什么样（你能在页面上看到什么）

**阶段二 · 三样新东西**

1. **数据集页**：一个数据集一张表，按桶分组；导入 JSONL、手工加题、删题；每题显示问题、预期工具、预期行为、来源
2. **一键转用例**：轨迹详情页右上角多一个按钮，弹窗里预填这条轨迹的问题和它实际调过的工具，选数据集和桶，存成一道题
3. **实验页**：新建实验（选数据集、填被测 Agent 地址、可改口径）→ 列表看进度 → 报告页：
   - 顶部三个大字：**样本量 / 怎么分的桶 / 最差一桶多少**（面试三问，报告上直接有答案）
   - 桶 × 指标表：通过率、工具选择正确率、行为达成率、平均步数、幻觉引用数
   - 逐题清单：PASS / FAIL、失败原因一句话、点进去看那条轨迹

**阶段三 · 对比页**

选同一个数据集的两个实验（比如 prompt v1 和 v2）→ 指标差（总通过率、各桶、P95 延迟、总成本）→ **退步题清单**（v1 过 v2 不过，排最前）→ 点一题，左边 v1 的调用树、右边 v2 的调用树，工具增减和报错节点高亮。

---

## 3. 东西怎么搬（数据流与判分口径）

### 3.1 数据集

```
JSONL（# 开头为注释） ─字段映射→ dataset_items
   query          → input
   expected_tools → expected_tools（JSON 数组）
   expected_final → expected_behavior（JSON：behavior / citation_min / citation_max / keywords）
   id, note, source → metadata（JSON）
```

### 3.2 一次评测

```
评测器生成 trace_id（uuid hex）
  → 带请求头 X-AgentLens-Trace-Id 调被测 Agent
      yanshu：GET /chat/stream?query=<题>&mode=agent&include_web=false，Cookie 来自 /auth/test-login
  → 读 SSE 直到 [DONE]（总超时 180 s/题）
  → 轮询 GET /api/v1/traces/{trace_id}，直到 user_query 非空（真实轨迹到达）或 10 s 超时
  → 从 span 树判分 → 写 experiment_runs 一行
  → 全部跑完：experiments 状态 COMPLETED，metrics_summary 写分桶统计（含最差桶）
```

并发 `asyncio.Semaphore(3)`；实验是后台任务，可取消；每题失败不影响其他题。

### 3.3 判分输入全部来自 span 树（与 yanshu runner 的唯一本质区别）

| 判分要用 | 从轨迹里怎么取 |
|---|---|
| 调了哪些工具 | span_type 为 tool / retrieval 的 span，按 start_time 排序取 name；**状态 ERROR 的也算调了** |
| 最终回答 | trace.output；为空则取最后一个 llm span 的 output |
| 检索到了什么 | 所有 retrieval span 的 output 里的文献条目（DOI / URL / 标题） |
| 步数 | tool / retrieval span 数量（口径 = yanshu 的 `STEP_METRIC = "tool_calls"`） |

### 3.4 评分器（server/app/services/evaluators/，全部纯函数，输入一棵 span 树 + 一道题 + 口径参数）

1. **ToolMatchEvaluator**（工具匹配）
   - `set`：调用集合 == 预期集合（多调、漏调都算错，原因写"多调 [x]；漏调 [y]"）
   - `budget`：调用次数 ≤ 预算（B 桶 0 次、C 桶 1 次确认性检索放行；超了写"过度检索"）
   - `strict`：序列全等；`zero_tool`：一次都不能调（给纯常识题用）
   - 默认按桶：A=set，B/C=budget
2. **BehaviorEvaluator**（预期行为）
   - `answer`：回答非空；题里给了引用条数区间时，实际条数落在 [min−容忍, max+容忍]
   - `clarify`：回答含问号或澄清关键词
   - `admit_no_result`：命中"没有找到 / 未收录 / 无法完成"类关键词
3. **StepBudgetEvaluator**（步数与死循环）：步数超阈值报错；连续 3 次 (工具名, 归一化入参) 完全相同判死循环
4. **HallucinationEvaluator**（证据链反幻觉）：从回答里抽 `[n]` / DOI / URL / 《书名》，逐个到检索结果里找；找不到的记为幻觉引用。**默认只记数不判死**（数据集可开 `strict_citations`）
5. **LLMJudgeEvaluator**（可选，默认关）：对 answer 类调裁判模型打 0~1 分并写理由；需要配置 endpoint / model 才启用，避免成本和不确定性

一条题的判定：`pass = 工具匹配 ∧ 行为达成 ∧ 未死循环`；`score = 通过的判据数 / 总判据数`；`failure_reason` 一句话，`eval_details` 存各评分器明细。

---

## 4. 接口新增（契约 v1.1，开工第一波补进 docs/契约-API-v1.md）

**数据集**

- `GET /api/v1/datasets`、`POST /api/v1/datasets`（name, project_id, description, bucket_rules）
- `GET /api/v1/datasets/{id}`（含 items，按桶分组）
- `POST /api/v1/datasets/{id}/items`（单条，一键转用例用）
- `POST /api/v1/datasets/{id}/items/import`（body 为 JSONL 文本，返回导入/跳过条数）
- `DELETE /api/v1/datasets/{id}/items/{item_id}`

**实验**

- `POST /api/v1/experiments/run`：`{dataset_id, name, target:{url, method, headers, params}, options:{tool_match, citation_tolerance, c_confirm_lookups, b_max_lookups, max_concurrency, llm_judge}}` → 建实验、起后台任务，返回 experiment_id
- `GET /api/v1/experiments`、`GET /api/v1/experiments/{id}`（摘要 + metrics_summary）、`GET /api/v1/experiments/{id}/runs`（逐题，可按 status / bucket 筛）
- `POST /api/v1/experiments/{id}/cancel`

**对比（阶段三）**

- `GET /api/v1/experiments/compare?exp_a=<id>&exp_b=<id>`：总通过率差、各桶差、P95 延迟、总成本；逐题按 item_id 对齐，输出 `regressions`（A 过 B 不过）、`improvements`（A 不过 B 过）、`both_fail`，每条带两边的 trace_id 和失败原因

**表迁移**（db.py 启动时按 `PRAGMA table_info` 补列，幂等）

- datasets：+metadata（存 bucket_rules）
- experiments：+target_config、+options、+started_at、+finished_at、+error
- experiment_runs：+bucket、+latency_ms、+cost_usd、+started_at

---

## 5. 分波施工

| 波次 | 做什么 | 产出 | 可并行 |
|---|---|---|---|
| **W1 评分器与数据集** | 四个评分器纯函数 + 合成 span 树的单测；datasets 接口与 JSONL 导入；表迁移 | 服务端能导入 70 题集并按桶读出 | — |
| **W2 评测执行器** | runner（HTTP 适配、缝合、轮询、判分、落库、并发与取消）；experiments 接口；本地桩 Agent 端到端测试 | 一个假 Agent 跑完 10 题，逐题判定与预期一致 | 与 W3 同时 |
| **W3 网页·阶段二** | 数据集页、实验页与报告页、详情页「一键转用例」 | 浏览器里能建数据集、跑实验、看报告 | 与 W2 同时 |
| **W4 对比** | compare 接口 + 对比页 + 双树并排 Diff | 两个实验（v1 缺陷版 / v2 修复版）能看出哪题从 FAIL 变 PASS | — |
| **W5 实跑** | 10 条样本题（测试号、关联网）→ 校准口径 → 导入 70 题全量 → 首期报告 | 《研枢 Agent 决策与轨迹评估报告》第一版 | — |

> README 的规矩把「评测队列 worker」列在"自己写"的清单里。这版默认和阶段一一样：我全做、你对照验收；想自己写哪一块（建议 runner 的调度核心），开工前说一声我就只做其余部分。

---

## 6. 怎么验收

**单测（合成 span 树，每个评分器正反例）**

- set：集合相等通过；多调一个失败且原因列出多调的工具；漏调失败
- budget：B 桶 0 次通过、1 次失败；C 桶 1 次通过、2 次失败
- zero_tool：常识题调了检索即失败
- 行为：answer 空文本失败；引用 2 条、区间 [3,5]、容忍 1 → 通过；区间 [3,5]、容忍 0、引用 2 → 失败
- clarify 含问号通过；admit 命中关键词通过
- 死循环：连续 3 次同名同参判失败；同名不同参不判
- 幻觉：回答里的 DOI 在检索结果里 → 存在；不在 → 幻觉 1 条
- P95、最差桶、compare 的退步 / 改进 / 都挂 三张清单各一组

**桩 Agent 端到端**

测试里起一个假 Agent：收到带 `X-AgentLens-Trace-Id` 的请求 → 往测试服务端灌一条含 tool / retrieval / llm 的轨迹 → SSE 回 `[DONE]`。断言：实验状态 COMPLETED、逐题判定与桩里预设的一致、取消能停、单题超时不拖垮整批。

**真实**

- 10 条样本（含 A/B/C）跑完，报告页出总通过率 + 分桶得分表 + 最差桶
- 70 题跑完出首期报告；报告上"样本量 / 怎么分桶 / 最差桶"三个数直接可见

---

## 7. 要你拍板的（默认按推荐值做，你不反对就这么走）

| # | 事 | 推荐 | 备选 |
|---|---|---|---|
| ① | 桶划分依据 | 沿用种子集：库里有 / 常识题 → A，信息不足 → B，库里没有 → C | 回到计划里的"单工具 / 多步 / 陷阱" |
| ② | 工具匹配口径 | 按桶：A 集合相等，B/C 次数预算 | 全部 strict 或全部 set |
| ③ | 引用条数容忍 | ±1 | ±0 |
| ④ | 幻觉引用怎么验 | 轨迹对照：引用的 DOI / URL / 标题必须出现在本条轨迹的检索结果里 | 联网 DOI 反查（慢、依赖外网） |
| ⑤ | 70 题实跑的代价（到 W5 再确认） | 按这次 24 步 / 13.5 万 token 的量级估：约 500~900 万 token、$1~2，并发 3 约 25 分钟 | 先 20 题看看再全量 |

---

## 8. 风险与对策

- **工作流路径的 span 命名**：yanshu 走工作流桥接时轨迹正常（24 步），但工具 span 名可能与 agent 循环路径不同——W5 用真实轨迹校准工具名映射，映射表放数据集 metadata，不改代码
- **SSE 不收尾**：总超时 180 s/题 + 轨迹轮询超时 10 s 双保险；超时的题标 TIMEOUT，不算通过
- **登录限流**：每次实验只登录一次；被限流则实验标 FAILED 并写明原因
- **成本**：LLM 裁判默认关；联网搜索关闭；并发 3
- **测试数据**：只用 yanshu 测试号，不碰真实会话；实验产生的轨迹 project 仍是 yanshu，报告页按 trace_id 回链
