# 施工记录 — 阶段一 server 模块

> 2026-11-24 · 模块：server/ · 依据：docs/契约-API-v1.md（§1 全部接口 + §3 计价 + §5 目录结构）
> 环境：Windows PowerShell 5.1 + Python 3.13 · 冒烟端口 8011 · 临时库 `%TEMP%\agentlens-smoke.db`（开始前已删旧库）
> 结果：**冒烟 31 条断言全部 PASS（PASS=31 FAIL=0），进程已杀、端口已释放、仓库未留测试数据。**

---

## 一、建了哪些文件（共 10 个）

| 文件 | 职责 |
| --- | --- |
| `server/__init__.py` | 包标记，保证 `python -m uvicorn server.app.main:app` 从根目录可导入 |
| `server/requirements.txt` | fastapi / uvicorn / aiosqlite，`>=` 下限不钉小版本 |
| `server/app/__init__.py` | 应用包标记 |
| `server/app/main.py` | FastAPI 实例、路由注册、CORS（localhost:5173 + 127.0.0.1:5173）、/api/health、静态托管 + SPA 回退 |
| `server/app/db.py` | aiosqlite 单连接 + asyncio.Lock 写锁；WAL PRAGMA；7 张表 + 2 索引建表 SQL；AGENTLENS_DB_PATH 解析与自动建目录 |
| `server/app/pricing.py` | 读 pricing.json、模型名归一化匹配、cost 计算 |
| `server/app/pricing.json` | 契约 §3 单价表原样 |
| `server/app/routers/__init__.py` | 路由包标记 |
| `server/app/routers/ingest.py` | POST /api/v1/ingest，契约 §1.2 五条写入语义 |
| `server/app/routers/traces.py` | GET /api/v1/traces、/traces/{id}、/api/v1/projects |

## 二、启动方式（冒烟）

```powershell
# 依赖就绪检查：python -c "import fastapi, uvicorn, aiosqlite"  → 通过（第 1 次轮询即就绪）
$env:AGENTLENS_DB_PATH = "$env:TEMP\agentlens-smoke.db"
Remove-Item "$env:TEMP\agentlens-smoke.db*" -ErrorAction SilentlyContinue   # 删旧库
$p = Start-Process -FilePath "python" -ArgumentList "-m","uvicorn","server.app.main:app","--port","8011" `
     -WorkingDirectory "D:\zhuomian\agent\agent-lens" -WindowStyle Hidden `
     -RedirectStandardOutput uvicorn-out.log -RedirectStandardError uvicorn-err.log -PassThru
# → PID 45720 写入 uvicorn.pid；health 轮询 1 秒内返回 ok
```

> 备注：本会话的 exec 工具不允许前台调用留下常驻子进程（首次执行返回 exec_process_tree_termination_unconfirmed），但命令本身已生效——uvicorn 确实以独立进程启动（PID 45720）、环境变量生效、端口 8011 监听，与 Start-Process -PassThru 语义一致，后续按此继续。

冒烟脚本：`%TEMP%\agentlens-smoke\smoke_server.py`（纯 stdlib：urllib + uuid + json），逐条断言打印 PASS/FAIL 与实际数字，FAIL>0 时退出码 1。

## 三、断言清单（命令 → 实际结果）

| # | 断言 | 请求 | 实际结果 |
| --- | --- | --- | --- |
| 1 | 健康检查 | `GET /api/health`（轮询直至 ok） | `{"ok": true, "db": "C:\\Users\\democt\\AppData\\Local\\Temp\\agentlens-smoke.db", "traces": 0}` ✅ |
| 2 | ingest 响应 traces=1 | `POST /api/v1/ingest`（1 trace + 3 嵌套 span：chain→llm(deepseek-chat, 1200/300)→tool） | `{"ok": true, "traces": 1, "spans": 3}` ✅ |
| 2 | ingest 响应 spans=3 | 同上 | `spans: 3` ✅ |
| 2b | 空批次 400 | `POST /api/v1/ingest` `{}` | `400 {"detail": "empty batch"}` ✅ |
| 2c | 非法 span_type 422 | `POST` 带 `span_type: "bogus"` | `422`（pydantic 校验）✅ |
| 3 | 列表 total=1 | `GET /api/v1/traces` | `total: 1` ✅ |
| 3 | span_count=3 | 同上 items[0] | `span_count: 3` ✅ |
| 3 | cost≈0.000667（±1e-6） | 同上 items[0] | `cost_usd = 0.0006666666666666666`，偏差 3.3e-7 ✅ |
| 3 | total_tokens=1500 | 同上 items[0] | `total_tokens: 1500` ✅ |
| 3 | id 匹配 + project_id 默认 | 同上 items[0] | `id = e9209458…647`，`project_id = "default"` ✅ |
| 3b | q 模糊匹配 | `GET /api/v1/traces?q=阿司匹林` | `total: 1` ✅ |
| 3b | project_id 筛选 | `GET /api/v1/traces?project_id=nope` | `total: 0` ✅ |
| 3b | 分页 | `GET /api/v1/traces?limit=1&offset=0` | `limit: 1`，items 长度 1 ✅ |
| 4 | 详情根节点唯一 | `GET /api/v1/traces/{t1}` | `spans` 长度 1 ✅ |
| 4 | 根 children=1 | 同上 | 长度 1 ✅ |
| 4 | 孙节点=1 | 同上 | 长度 1，calculator / tool / parent_id=llm / output=2 ✅ |
| 4 | input 解析成对象 | 同上根节点 | `{"question": "阿司匹林饭前还是饭后"}`（dict）✅ |
| 4 | output 解析成对象 | 同上根节点 | `{"steps": ["retrieve", "calc", "answer"]}`（dict）✅ |
| 4 | llm input 解析成数组 | 同上 llm 节点 | list 类型 ✅ |
| 4 | llm tokens 与成本 | 同上 llm 节点 | `1200 / 300`，`cost = 0.0006666…` ✅ |
| 4 | trace 回传 id | 同上 trace 字段 | `trace.id = t1` ✅ |
| 5 | 纯 span 批次建桩 | `POST /api/v1/ingest`（仅 1 span，新 trace_id） | `{"ok": true, "traces": 1, "spans": 1}`（桩计入 traces）✅ |
| 5 | 列表 total=2 | `GET /api/v1/traces` | `total: 2` ✅ |
| 5 | 桩 trace 字段 | 同上查 t2 | `user_query: null`，`status: "SUCCESS"`，`project_id: "default"` ✅ |
| 6 | 重发幂等（响应） | 原样重发第 2 步批次 | `{"ok": true, "traces": 1, "spans": 3}` ✅ |
| 6 | 重发幂等（列表） | `GET /api/v1/traces` | `total: 2`（仍是 2）✅ |
| 6 | t1 汇总不被重发破坏 | 同上查 t1 | `total_tokens: 1500`，`cost_usd: 0.0006666…`，`span_count: 3` ✅ |
| 7 | 不存在 trace 404 | `GET /api/v1/traces/not-exist` | `404 {"detail": "trace not found"}` ✅ |
| 7 | projects 含 default | `GET /api/v1/projects` | `[{"id": "default", "name": "default", "trace_count": 2}]` ✅ |
| 7 | 首页返回 | `GET /` | `200`，HTML（web/dist 已由网页模块产出，走了静态托管分支；JSON 提示分支代码在 main.py spa()）✅ |
| 汇总 | — | — | **PASS=31 FAIL=0，exit=0** |

## 四、契约 §1.2 五条写入语义 → 代码落实位置

| 契约条款 | 落实位置 |
| --- | --- |
| 1. 先 traces 后 spans，upsert 用 `ON CONFLICT(id) DO UPDATE`，不用 INSERT OR REPLACE、不开 foreign_keys | ingest.py:62-68（trace upsert）、91（span upsert）、db.py:139-140（PRAGMA 与不开 FK 注释） |
| 2. 桩 trace（user_query=NULL、status=SUCCESS） | ingest.py:78-83（STUB_INSERT_SQL）、177-187（执行逻辑） |
| 3. 写完 span 按本批涉及 trace_id 重算 total_tokens / cost_usd 回写 | ingest.py:109-118（RECOMPUTE_SQL_TEMPLATE）、210-213 |
| 4. model 归一化匹配单价表，查不到 cost=0 | pricing.py:32（normalize_model：strip+lower+取 `/` 最后一段）、pricing.py:42（calc_cost）、ingest.py:200（调用点） |
| 5. 422（pydantic）/ 空批次 400 | ingest.py:159（`400 empty batch`）；422 由 pydantic 模型校验自动返回（冒烟 2c 实测） |

## 五、数据层与静态托管核对

- WAL 证据：杀进程后 `%TEMP%` 下有 `agentlens-smoke.db`(4096B) + `agentlens-smoke.db-wal`(164832B) + `agentlens-smoke.db-shm`(32768B)，`journal_mode=WAL` 生效。
- 建表：7 张表（projects/traces/spans/datasets/dataset_items/experiments/experiment_runs）+ idx_traces_proj、idx_spans_trace 全部建上（db.py:77-78 及 SCHEMA_SQL）。
- 库路径环境变量：health 返回的 db 指向临时库（环境变量覆盖生效）；默认分支 `server/data/agentlens.db` 相对仓库根解析（db.py `_resolve_db_path`）。
- 未污染仓库：`server/data/` 在仓库中不存在（冒烟全程用临时库）。
- SPA 回退：`/api/` 前缀未匹配路径返回 404 JSON；dist 内命中文件给文件、否则回退 index.html；防目录穿越（resolve 后 is_relative_to 校验）。GET / 实测返回 web/dist/index.html（网页模块已产出 dist）。

## 六、收尾清理

- `Stop-Process -Id 45720 -Force` → 进程消失；
- `Get-NetTCPConnection -LocalPort 8011 -State Listen` → 空，端口已释放（首次查询看到的 pid=0 条目为 TIME_WAIT 残留，无监听）；
- 测试库与脚本均在 `%TEMP%\agentlens-smoke\` 与 `%TEMP%\agentlens-smoke.db*`，仓库零污染。

## 七、没做 / 风险

1. **阶段一未做**：datasets/experiments 相关接口（表已建）；projects 表无写入入口，`/api/v1/projects` 的 projects 表分支待阶段二用例导入后才有数据。
2. **重发覆盖 created_at**：upsert 会把 `excluded.created_at` 写回（重发且未显式传时间时 trace 会"刷新"创建时间）。契约未规定取早期值，现按字面 upsert 处理；如需保留首见时间改一行 SQL 即可。
3. **时间归一化**：入库时间统一转 ISO 8601 UTC（保证 created_at 排序稳定）；解析失败原样入库不报错。极端混合时区格式排序可能有小误差。
4. **CORS**：契约要求 localhost:5173，实现额外放行了等价的 `http://127.0.0.1:5173`（本机访问常见写法，超集无风险）。
5. **limit>200**：用 FastAPI Query(le=200) 返回 422（契约"最大 200"按校验失败处理，非静默截断）。
6. 并发写入用单连接 + asyncio.Lock 串行化，满足第一版要求；高并发吞吐未压测（阶段一不要求）。
