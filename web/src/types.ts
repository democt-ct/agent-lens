/**
 * AgentLens 前端类型定义。
 * - 阶段一(追踪)字段与 docs/契约-API-v1.md §1.3 / §1.4 保持一致;
 * - 阶段二、三(数据集 / 评测 / A/B 对比)字段与施工方案 §2、§4 及契约 §7 保持一致。
 */

/** Span 类型:大模型调用 / 工具调用 / 检索 / 编排链 */
export type SpanType = "llm" | "tool" | "retrieval" | "chain";

/** 运行状态:成功 / 出错 / 超时 */
export type RunStatus = "SUCCESS" | "ERROR" | "TIMEOUT";

/** Trace 列表项(契约 §1.3) */
export interface TraceOut {
  id: string;
  project_id: string;
  session_id: string | null;
  user_query: string | null;
  output: string | null;
  status: string;
  latency_ms: number | null;
  total_tokens: number;
  cost_usd: number;
  created_at: string;
  /** 该 trace 下的 span 数量 */
  span_count: number;
}

/** Span 节点(契约 §1.4),children 为按 start_time 升序的嵌套子节点 */
export interface SpanOut {
  id: string;
  trace_id: string;
  parent_id: string | null;
  name: string;
  span_type: string;
  /** 服务端把存的 JSON 字符串解析后返回;解析失败时是原始字符串 */
  input: unknown;
  output: unknown;
  status: string;
  latency_ms: number | null;
  model: string | null;
  prompt_tokens: number;
  completion_tokens: number;
  cost_usd: number;
  start_time: string | null;
  end_time: string | null;
  children: SpanOut[];
}

/** GET /api/v1/traces 响应 */
export interface TraceListResponse {
  items: TraceOut[];
  total: number;
  limit: number;
  offset: number;
}

/** GET /api/v1/projects 返回的项目 */
export interface ProjectOut {
  id: string;
  name: string;
  trace_count: number;
}

/** GET /api/v1/traces/{trace_id} 响应,spans 只含根节点 */
export interface TraceDetailResponse {
  trace: TraceOut;
  spans: SpanOut[];
}

/** DELETE /api/v1/traces/{trace_id} 响应(施工方案 §0.1) */
export interface DeleteTraceResult {
  ok: boolean;
  deleted_spans: number;
}

/* ───────────────────────── 阶段二:数据集(施工方案 §2.1–2.3,契约 §7.1) ───────────────────────── */

/** 分桶:接口兼容任意字符串;默认三桶见 DEFAULT_BUCKETS */
export type BucketType = string;

/** POST /api/v1/datasets 请求 */
export interface DatasetCreate {
  project_id?: string;
  name: string;
  description?: string | null;
}

/** GET /api/v1/datasets 列表项 */
export interface DatasetOut {
  id: string;
  project_id: string;
  name: string;
  description: string | null;
  item_count: number;
  /** 如 {"A_single_tool": 30, "B_multi_step": 20, "C_trap_rejection": 20} */
  bucket_counts: Record<string, number>;
  created_at: string;
}

/** 单条用例的写入形态(新增 / 导入) */
export interface DatasetItemIn {
  bucket: BucketType;
  input: string;
  /** 如 ["search_knowledge"];C 桶陷阱题传 [] */
  expected_tools?: string[];
  /** "normal_answer" | "refusal" | 自定义描述 */
  expected_behavior?: string | null;
  /** 如 {"source": "yanshu-70", "min_citations": 1, "max_steps": 4} */
  metadata?: Record<string, unknown> | null;
}

/** 用例(契约 §7.1) */
export interface DatasetItemOut {
  id: string;
  dataset_id: string;
  bucket: string;
  input: string;
  expected_tools: string[];
  expected_behavior: string | null;
  metadata: Record<string, unknown> | null;
}

/** GET /api/v1/datasets/{id}/items 响应(与追踪列表同形:items + total) */
export interface DatasetItemListResponse {
  items: DatasetItemOut[];
  total: number;
}

/** 导入接口的单条错误:契约只说"写进 errors",这里兼容字符串与 {line, error} 两种 */
export type ImportError = string | { line?: number; error?: string; message?: string; detail?: string };

/** POST /api/v1/datasets/{id}/items/import 响应 */
export interface ImportResult {
  ok: boolean;
  imported: number;
  skipped: number;
  errors: ImportError[];
}

/** POST /api/v1/traces/{trace_id}/to-dataset-item 请求(施工方案 §2.3) */
export interface TraceToItemRequest {
  dataset_id: string;
  bucket: BucketType;
  /** 传数组则原样使用;null 时由服务端从该 trace 的 tool/retrieval span 提取 */
  expected_tools: string[] | null;
  expected_behavior?: string | null;
  /** 写入 metadata.note */
  note?: string | null;
}

/* ───────────────────────── 阶段二:评测实验(施工方案 §2.4,契约 §7.2) ───────────────────────── */

export type ExperimentStatus = "RUNNING" | "COMPLETED" | "FAILED" | "CANCELED";

/** 单题结果状态:全部启用评分器 pass → PASS;任一 fail → FAIL;超时 → TIMEOUT;请求异常 → ERROR */
export type EvalRunStatus = "PASS" | "FAIL" | "TIMEOUT" | "ERROR";

export type TargetType = "mock" | "http" | "openai";
export type MockProfile = "good" | "over_retrieve" | "hallucinate";

/** 被测目标配置 */
export interface TargetConfig {
  type: TargetType;
  // type = "http"(通用 Agent 适配器,含 yanshu 预设)
  url?: string;
  method?: "POST" | "GET";
  /** 如 Authorization / Cookie */
  headers?: Record<string, string>;
  /** 支持 "{{input}}" 占位符,如 {"message": "{{input}}"} */
  body_template?: Record<string, unknown>;
  /** 从响应 JSON 提取最终回答的 dot-path,如 "answer" */
  output_path?: string;
  // type = "openai"
  base_url?: string;
  api_key?: string;
  model?: string;
  system_prompt?: string;
  // type = "mock"
  mock_profile?: MockProfile;
}

export interface ToolMatchConfig {
  enabled: boolean;
  /** auto_by_bucket:C 桶强制 zero_tool;A/B 桶按 subset */
  mode: "strict" | "subset" | "auto_by_bucket";
}

export interface StepBudgetConfig {
  enabled: boolean;
  /** 默认 6;C 桶默认 1 */
  default_max_steps?: number;
  /** 连续 >= 3 次相同 (name, input) 判死循环 */
  detect_loop?: boolean;
}

export interface HallucinationConfig {
  enabled: boolean;
}

export interface LlmJudgeConfig {
  enabled: boolean;
  base_url?: string;
  api_key?: string;
  model?: string;
  /** 1-5 分,默认 >= 4 为通过 */
  pass_threshold?: number;
}

export interface EvaluatorConfig {
  tool_match?: ToolMatchConfig;
  step_budget?: StepBudgetConfig;
  hallucination?: HallucinationConfig;
  llm_judge?: LlmJudgeConfig;
}

/** POST /api/v1/experiments 请求 */
export interface ExperimentCreate {
  dataset_id: string;
  name: string;
  tag?: string;
  /** 1..10,默认 3 */
  concurrency?: number;
  /** 单题超时,默认 120 */
  timeout_sec?: number;
  target: TargetConfig;
  evaluators?: EvaluatorConfig;
}

/** 实验的完整配置(服务端回显) */
export interface ExperimentConfig {
  target: TargetConfig;
  evaluators: EvaluatorConfig;
  concurrency: number;
  timeout_sec: number;
}

export interface ExperimentOut {
  id: string;
  dataset_id: string;
  project_id: string;
  name: string;
  tag: string | null;
  status: ExperimentStatus;
  total_count: number;
  completed_count: number;
  passed_count: number;
  metrics_summary: MetricsSummary | null;
  config: ExperimentConfig;
  created_at: string;
  finished_at: string | null;
  error: string | null;
}

/** 单个评分器的判分结果(契约 §7.3) */
export interface EvalResult {
  passed: boolean;
  score: number;
  reason: string;
  details: Record<string, unknown>;
}

/** 单题结果(契约 §7.2) */
export interface ExperimentRunOut {
  id: string;
  experiment_id: string;
  item_id: string;
  bucket: string;
  input: string;
  trace_id: string | null;
  status: EvalRunStatus;
  /** 启用评分器得分的均值;pass/fail 型 1.0/0.0,llm_judge 为 score/5 */
  score: number;
  /** 按 start_time 升序的 tool/retrieval span 名 */
  actual_tools: string[];
  actual_output: string | null;
  /** 首个失败评分器的简明原因 */
  failure_reason: string | null;
  eval_details: Record<string, EvalResult>;
  latency_ms: number | null;
  total_tokens: number;
  cost_usd: number;
}

/** GET /api/v1/experiments/{id} 响应:实验元信息 + runs */
export interface ExperimentDetail extends ExperimentOut {
  runs: ExperimentRunOut[];
}

/** 某个分桶的指标 */
export interface BucketMetrics {
  total: number;
  passed: number;
  pass_rate: number;
  avg_steps: number;
  tool_accuracy: number;
  hallucination_rate: number;
  avg_latency_ms: number;
}

/** metrics_summary(施工方案 §2.4),同时服务详情页与 A/B 对比页 */
export interface MetricsSummary {
  total: number;
  passed: number;
  failed: number;
  /** 0.0 ~ 1.0 */
  pass_rate: number;
  /** 0.0 ~ 1.0 */
  avg_score: number;
  avg_steps: number;
  p95_latency_ms: number;
  total_tokens: number;
  total_cost_usd: number;
  tool_accuracy: number;
  hallucination_rate: number;
  /** 通过率最低的桶名 */
  worst_bucket: string | null;
  by_bucket: Record<string, BucketMetrics>;
}

/* ───────────────────────── 阶段三:A/B 对比(施工方案 §4.1) ───────────────────────── */

export interface CompareDelta {
  /** exp_b - exp_a */
  pass_rate: number;
  avg_score: number;
  avg_steps: number;
  p95_latency_ms: number;
  total_cost_usd: number;
  hallucination_rate: number;
}

export interface BucketCompare {
  bucket: string;
  total: number;
  pass_rate_a: number;
  pass_rate_b: number;
  delta_pass_rate: number;
  avg_steps_a: number;
  avg_steps_b: number;
}

export interface SummaryCounts {
  /** A PASS -> B FAIL(最高警报) */
  regression: number;
  /** A FAIL -> B PASS */
  improved: number;
  both_fail: number;
  both_pass: number;
}

export type ChangeType = "REGRESSION" | "IMPROVED" | "BOTH_FAIL" | "BOTH_PASS";

export interface CompareItem {
  item_id: string;
  bucket: string;
  input: string;
  expected_tools: string[];
  change_type: ChangeType;
  run_a: ExperimentRunOut | null;
  run_b: ExperimentRunOut | null;
  tool_diff: {
    only_in_a: string[];
    only_in_b: string[];
  };
}

export interface CompareSide {
  id: string;
  name: string;
  metrics: MetricsSummary;
  created_at: string;
}

/** GET /api/v1/experiments/compare?exp_a=&exp_b= 响应 */
export interface ExperimentCompareOut {
  dataset_id: string;
  exp_a: CompareSide;
  exp_b: CompareSide;
  delta: CompareDelta;
  bucket_compare: BucketCompare[];
  summary_counts: SummaryCounts;
  /** 服务端默认排序:REGRESSION -> BOTH_FAIL -> IMPROVED -> BOTH_PASS */
  items: CompareItem[];
}
