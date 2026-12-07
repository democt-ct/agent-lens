# AgentLens · 轻量自托管 Agent 可观测与 A/B 回归评测平台

> 调研 Langfuse v4（6 组件、生产需 K8s）对中小团队单机私有化过重后，自研轻量自托管观测与评测平台：打通零侵入线上轨迹追踪、国产模型成本核算与分桶 A/B 回归对比，已实战接入 [研枢（Yanshu）](https://github.com/democt-ct/yanshu) 生产链路。

![Python](https://img.shields.io/badge/Python-3.12-3776ab?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-async-009688?logo=fastapi&logoColor=white)
![SQLite WAL](https://img.shields.io/badge/SQLite-WAL%20idempotent-003b57?logo=sqlite&logoColor=white)
![React + TypeScript](https://img.shields.io/badge/React%20%2B%20TypeScript-Vite%207-61dafb?logo=react&logoColor=black)
![Zero-Dep SDK](https://img.shields.io/badge/SDK-Zero%20Third--Party%20Deps-3fa34d)

---

## 30 秒看懂核心工程亮点

| 维度 | 痛点与架构设计 | 落地成果 |
| :--- | :--- | :--- |
| **零依赖纯标准库 SDK** | 业务项目接重型可观测 SDK 易引入依赖冲突与延迟；纯 Python 标准库实现 `contextvars` 异步调用树 + 有界队列后台攒批 + 故障静默降级 | 单机吞吐无阻塞；断网或服务端下线时零侵入兜底，不影响主业务 |
| **单机轻量存储与国产计价** | SQLite WAL 模式支持高并发读与幂等分片入库；内置 DeepSeek / MiniMax 等国产大模型阶梯单价表 | 零中间件依赖一键启动；穿透 **24 步 / 13.5 万 Token** 长链路精确核算成本 |
| **线上线下缝合与 A/B 回归** | 设计 `X-AgentLens-Trace-Id` 缝合协议打通线上轨迹与离线评测；支持轨迹一键转分桶用例、`Semaphore` 并发跑批、4 类评分器、异常日志聚合与双树并排 Diff | 15 题三桶实测定位并治理过度检索与越权写工具（`save_note`）缺陷 |
| **研枢真实排障与治理战果** | 接入研枢上线即捕获并修复「提示词快照污染」「MiniMax 计价缺失」「工作流桥接断链」3 项隐蔽缺陷；Prompt 治理前后同集 A/B 回归对比 | **均分 0.40→0.76 · 工具准确率 66.7%→80.0% · 幻觉率 53.3%→20.0% · Token 成本直降 63.7%** |

---

## 系统架构与数据闭环

```mermaid
flowchart LR
    APP[业务 Agent · 如研枢 /agent/run] -->|contextvars + 有界队列| SDK[Zero-Dep Python SDK]
    SDK -->|批量分片 POST /ingest| API[FastAPI 服务端]
    API -->|WAL 幂等入库| DB[(SQLite · traces / spans / datasets / runs)]
    DB --> UI[React + TS 观测面板<br/>瀑布图 · 异常问题日志 · 双树 Diff]
    RUNNER[评测 Runner · Semaphore 并发] -->|注入 X-AgentLens-Trace-Id| APP
    RUNNER -->|4 类评分器 + 最差桶聚合| DB
```

---

## 核心界面预览

### 1. A/B 双树并排 Diff（V1 过度检索 vs V2 约束治理 · Token 成本直降 63.7%）
![A/B 双树并排 Diff](docs/screenshots/compare-dual-tree.png)

### 2. 实验报告与异常问题日志聚合（分桶通过率 · 根因分类统计 · 一键溯源轨迹）
![实验详情与异常问题日志](docs/screenshots/experiment-detail-issues.png)

### 3. 长链路执行瀑布图（异步 Span 树 · Token 与国产模型成本核算）
![研枢长链路瀑布图](docs/screenshots/trace-waterfall.png)

---

## 快速启动与 3 行 SDK 接入

### 1. 本地启动（服务端 + 面板）

```bash
# 1) 启动 FastAPI 服务端（内置前端构建产物托管，默认 8800 端口）
pip install -r server/requirements.txt
python -m uvicorn server.app.main:app --host 127.0.0.1 --port 8800

# 2) （可选）前端热更新开发模式
cd web && npm install && npm run dev
```

### 2. 业务 Agent 接入示例（零外部依赖）

```python
from agentlens import Tracer

tracer = Tracer(endpoint="http://127.0.0.1:8800", project_id="yanshu")

with tracer.trace(user_query="对比 LGP-DETR 与 Lite-DETR") as trace:
    with tracer.span("llm", name="MiniMax-M3.1-Flash", model="minimax-m3.1-flash") as llm:
        llm.set_usage(prompt_tokens=1200, completion_tokens=300)
    with tracer.span("retrieval", name="search_knowledge"):
        ...
```

---

## 工程文档索引

- 选型论证：[为什么不用 Langfuse](docs/面试弹药-为什么不用Langfuse.md)
- 接口与数据结构契约：[契约-API-v1](docs/契约-API-v1.md) · [评测体系契约与施工方案](docs/契约与施工方案-阶段二三-评测体系.md)
- 施工与验收记录：[SDK 实现](docs/施工记录-阶段一-sdk.md) · [服务端实现](docs/施工记录-阶段一-server.md) · [前端 v2 设计](docs/设计说明-界面v2.md) · [研枢真实接入](docs/施工记录-yanshu接入.md) · [评测体系验收](docs/施工记录-阶段二三-评测体系.md)
