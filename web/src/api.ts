/**
 * 后端接口封装,路径与语义见 docs/契约-API-v1.md §1 / §7 与施工方案 §2、§4。
 * 所有错误都转成带中文说明的 ApiError。
 */

import type {
  DatasetCreate,
  DatasetItemIn,
  DatasetItemListResponse,
  DatasetItemOut,
  DatasetOut,
  DeleteTraceResult,
  ExperimentCompareOut,
  ExperimentCreate,
  ExperimentDetail,
  ExperimentOut,
  ImportResult,
  ProjectOut,
  TraceDetailResponse,
  TraceListResponse,
  TraceToItemRequest,
} from "./types";

/** 接口错误:status 是 HTTP 状态码(网络失败时为 0),message 已是可直接展示的中文 */
export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

interface RequestOptions {
  method?: "GET" | "POST" | "DELETE";
  /** 会被 JSON.stringify 后作为请求体 */
  body?: unknown;
  /** 404 时展示的中文说明;不传则按"追踪"文案 */
  notFound?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** 把 FastAPI 的 detail(字符串或 422 校验错误数组)压成一句话 */
function describeDetail(detail: unknown): string {
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    return detail
      .map((item) => (isRecord(item) && typeof item.msg === "string" ? item.msg : ""))
      .filter(Boolean)
      .join(";");
  }
  return "";
}

/** 统一请求:网络失败 / 非 2xx 一律抛中文 ApiError;204 或空响应体返回 undefined */
async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = "GET", body, notFound } = options;
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(
      "网络请求失败:连不上 AgentLens 服务端(默认 http://127.0.0.1:8000),请先启动服务端。",
      0,
    );
  }
  if (!res.ok) {
    let detail = "";
    try {
      const data = (await res.json()) as { detail?: unknown };
      detail = describeDetail(data?.detail);
    } catch {
      // 响应体不是 JSON,忽略,只用状态码提示
    }
    if (res.status === 404) {
      throw new ApiError(
        notFound ?? "没有找到这条追踪,它可能已被删除,或者链接里的 ID 不完整。",
        404,
      );
    }
    throw new ApiError(`接口请求失败(HTTP ${res.status})${detail ? `:${detail}` : ""}`, res.status);
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  if (!text) return undefined as T;
  return JSON.parse(text) as T;
}

/** 列表响应兼容两种形态:裸数组,或 {items, total, ...}(契约里的写法) */
function normalizeList<T>(data: unknown): { items: T[]; total: number } {
  if (Array.isArray(data)) return { items: data as T[], total: data.length };
  if (isRecord(data) && Array.isArray(data.items)) {
    return {
      items: data.items as T[],
      total: typeof data.total === "number" ? data.total : (data.items as unknown[]).length,
    };
  }
  return { items: [], total: 0 };
}

/* ───────────────────────── 追踪(契约 §1.3–1.5,施工方案 §0.1) ───────────────────────── */

/** Trace 分页列表(契约 §1.3),服务端按 created_at 倒序返回 */
export function listTraces(params: {
  projectId?: string;
  status?: string;
  q?: string;
  limit?: number;
  offset?: number;
}): Promise<TraceListResponse> {
  const sp = new URLSearchParams();
  if (params.projectId) sp.set("project_id", params.projectId);
  if (params.status) sp.set("status", params.status);
  if (params.q) sp.set("q", params.q);
  if (params.limit !== undefined) sp.set("limit", String(params.limit));
  if (params.offset !== undefined) sp.set("offset", String(params.offset));
  const qs = sp.toString();
  return request<TraceListResponse>(`/api/v1/traces${qs ? `?${qs}` : ""}`);
}

/** Trace 详情(嵌套 Span 树,契约 §1.4);404 会抛「没有找到这条追踪」的中文错误 */
export function getTrace(traceId: string): Promise<TraceDetailResponse> {
  return request<TraceDetailResponse>(`/api/v1/traces/${encodeURIComponent(traceId)}`);
}

/** 删除追踪及其全部 Span(施工方案 §0.1);不存在 404 */
export function deleteTrace(traceId: string): Promise<DeleteTraceResult> {
  return request<DeleteTraceResult>(`/api/v1/traces/${encodeURIComponent(traceId)}`, {
    method: "DELETE",
    notFound: "没有找到这条追踪,它可能已经被删除了。",
  });
}

/** 项目列表(契约 §1.5) */
export function getProjects(): Promise<ProjectOut[]> {
  return request<ProjectOut[]>("/api/v1/projects");
}

/* ───────────────────────── 数据集(施工方案 §2.1–2.3) ───────────────────────── */

export function listDatasets(projectId?: string): Promise<DatasetOut[]> {
  const qs = projectId ? `?project_id=${encodeURIComponent(projectId)}` : "";
  return request<unknown>(`/api/v1/datasets${qs}`, {
    notFound: "没有找到这个数据集,它可能已经被删除了。",
  }).then((data) => normalizeList<DatasetOut>(data).items);
}

export function createDataset(payload: DatasetCreate): Promise<DatasetOut> {
  return request<DatasetOut>("/api/v1/datasets", { method: "POST", body: payload });
}

/** 级联删除用例(不删历史 traces)→ {ok, deleted_items} */
export function deleteDataset(datasetId: string): Promise<{ ok: boolean; deleted_items: number }> {
  return request(`/api/v1/datasets/${encodeURIComponent(datasetId)}`, {
    method: "DELETE",
    notFound: "没有找到这个数据集,它可能已经被删除了。",
  });
}

export function listDatasetItems(
  datasetId: string,
  params: { bucket?: string; limit?: number; offset?: number } = {},
): Promise<DatasetItemListResponse> {
  const sp = new URLSearchParams();
  if (params.bucket) sp.set("bucket", params.bucket);
  sp.set("limit", String(params.limit ?? 100));
  sp.set("offset", String(params.offset ?? 0));
  return request<unknown>(
    `/api/v1/datasets/${encodeURIComponent(datasetId)}/items?${sp.toString()}`,
    { notFound: "没有找到这个数据集,它可能已经被删除了。" },
  ).then((data) => normalizeList<DatasetItemOut>(data));
}

export function createDatasetItem(datasetId: string, item: DatasetItemIn): Promise<DatasetItemOut> {
  return request<DatasetItemOut>(`/api/v1/datasets/${encodeURIComponent(datasetId)}/items`, {
    method: "POST",
    body: item,
  });
}

export function deleteDatasetItem(datasetId: string, itemId: string): Promise<{ ok: boolean }> {
  return request(`/api/v1/datasets/${encodeURIComponent(datasetId)}/items/${encodeURIComponent(itemId)}`, {
    method: "DELETE",
    notFound: "没有找到这条用例,它可能已经被删除了。",
  });
}

/** 批量导入:已解析好的数组走 items,原始文本走 jsonl(# 开头为注释行) */
export function importDatasetItems(
  datasetId: string,
  payload: { items: DatasetItemIn[] } | { jsonl: string },
): Promise<ImportResult> {
  return request<ImportResult>(`/api/v1/datasets/${encodeURIComponent(datasetId)}/items/import`, {
    method: "POST",
    body: payload,
    notFound: "没有找到这个数据集,它可能已经被删除了。",
  });
}

/** Trace 一键转用例(施工方案 §2.3):返回新建的 DatasetItemOut,metadata 自动带 source_trace_id */
export function traceToDatasetItem(traceId: string, payload: TraceToItemRequest): Promise<DatasetItemOut> {
  return request<DatasetItemOut>(
    `/api/v1/traces/${encodeURIComponent(traceId)}/to-dataset-item`,
    {
      method: "POST",
      body: payload,
      notFound: "没有找到这条追踪,它可能已经被删除了。",
    },
  );
}

/* ───────────────────────── 评测实验(施工方案 §2.4) ───────────────────────── */

const EXPERIMENT_NOT_FOUND = "没有找到这个实验,它可能已经被删除了。";

export function listExperiments(params: {
  datasetId?: string;
  projectId?: string;
} = {}): Promise<ExperimentOut[]> {
  const sp = new URLSearchParams();
  if (params.datasetId) sp.set("dataset_id", params.datasetId);
  if (params.projectId) sp.set("project_id", params.projectId);
  const qs = sp.toString();
  return request<unknown>(`/api/v1/experiments${qs ? `?${qs}` : ""}`, {
    notFound: EXPERIMENT_NOT_FOUND,
  }).then((data) => normalizeList<ExperimentOut>(data).items);
}

/** 实验详情:元信息 + metrics_summary + runs[] */
export function getExperiment(experimentId: string): Promise<ExperimentDetail> {
  return request<ExperimentDetail>(`/api/v1/experiments/${encodeURIComponent(experimentId)}`, {
    notFound: EXPERIMENT_NOT_FOUND,
  });
}

/** 创建并后台启动跑批 → ExperimentOut */
export function createExperiment(payload: ExperimentCreate): Promise<ExperimentOut> {
  return request<ExperimentOut>("/api/v1/experiments", { method: "POST", body: payload });
}

/** 取消:实验已结束返回 409 */
export function cancelExperiment(
  experimentId: string,
): Promise<{ ok: boolean; status: string }> {
  return request(`/api/v1/experiments/${encodeURIComponent(experimentId)}/cancel`, {
    method: "POST",
    notFound: EXPERIMENT_NOT_FOUND,
  });
}

export function deleteExperiment(
  experimentId: string,
): Promise<{ ok: boolean; deleted_runs: number }> {
  return request(`/api/v1/experiments/${encodeURIComponent(experimentId)}`, {
    method: "DELETE",
    notFound: EXPERIMENT_NOT_FOUND,
  });
}

/* ───────────────────────── A/B 对比(施工方案 §4.1) ───────────────────────── */

/** 两个实验必须同数据集,否则服务端返回 400 */
export function compareExperiments(expA: string, expB: string): Promise<ExperimentCompareOut> {
  const qs = new URLSearchParams({ exp_a: expA, exp_b: expB });
  return request<ExperimentCompareOut>(`/api/v1/experiments/compare?${qs.toString()}`, {
    notFound: EXPERIMENT_NOT_FOUND,
  });
}
