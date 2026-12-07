/** 从 Span 树做客户端汇总:按模型拆成本、按类型拆耗时、tokens 合计、树规模。 */

import type { SpanOut } from "../types";

export interface ModelCost {
  model: string;
  calls: number;
  promptTokens: number;
  completionTokens: number;
  cost: number;
  /** 占总成本的比例 0~1 */
  share: number;
}

export interface TypeShare {
  type: string;
  /** 自身耗时(毫秒):减掉直接子节点后剩下的时间,嵌套时不会重复计算 */
  selfMs: number;
  share: number;
}

export interface TreeStats {
  count: number;
  roots: number;
  maxDepth: number;
}

function walk(spans: SpanOut[], visit: (span: SpanOut, depth: number) => void, depth = 0): void {
  for (const span of spans) {
    visit(span, depth);
    if (span.children.length) walk(span.children, visit, depth + 1);
  }
}

const num = (value: number | null | undefined): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

/** 按模型汇总成本(只统计带 model 的 Span,按成本降序) */
export function costByModel(spans: SpanOut[]): ModelCost[] {
  const map = new Map<string, ModelCost>();
  walk(spans, (span) => {
    if (!span.model) return;
    const row = map.get(span.model) ?? {
      model: span.model,
      calls: 0,
      promptTokens: 0,
      completionTokens: 0,
      cost: 0,
      share: 0,
    };
    row.calls += 1;
    row.promptTokens += num(span.prompt_tokens);
    row.completionTokens += num(span.completion_tokens);
    row.cost += num(span.cost_usd);
    map.set(span.model, row);
  });
  const rows = [...map.values()];
  const total = rows.reduce((sum, row) => sum + row.cost, 0);
  for (const row of rows) row.share = total > 0 ? row.cost / total : 1 / rows.length;
  return rows.sort((a, b) => b.cost - a.cost || a.model.localeCompare(b.model));
}

/** 按类型汇总"自身耗时"占比:父节点只算扣掉子节点后的时间 */
export function timeShareByType(spans: SpanOut[]): TypeShare[] {
  const self = new Map<string, number>();
  walk(spans, (span) => {
    const childMs = span.children.reduce((sum, child) => sum + num(child.latency_ms), 0);
    const own = Math.max(0, num(span.latency_ms) - childMs);
    self.set(span.span_type, (self.get(span.span_type) ?? 0) + own);
  });
  const total = [...self.values()].reduce((sum, value) => sum + value, 0);
  return [...self.entries()]
    .map(([type, selfMs]) => ({ type, selfMs, share: total > 0 ? selfMs / total : 0 }))
    .sort((a, b) => b.selfMs - a.selfMs);
}

/** 输入 / 输出 tokens 合计 */
export function tokenTotals(spans: SpanOut[]): { prompt: number; completion: number } {
  let prompt = 0;
  let completion = 0;
  walk(spans, (span) => {
    prompt += num(span.prompt_tokens);
    completion += num(span.completion_tokens);
  });
  return { prompt, completion };
}

/** 树规模:总节点数 / 根节点数 / 最大深度(根节点为第 1 层) */
export function treeStats(spans: SpanOut[]): TreeStats {
  let count = 0;
  let maxDepth = 0;
  walk(spans, (_span, depth) => {
    count += 1;
    maxDepth = Math.max(maxDepth, depth + 1);
  });
  return { count, roots: spans.length, maxDepth };
}

/** 某个节点下所有后代的数量(折叠时显示 "+N") */
export function countDescendants(span: SpanOut): number {
  return span.children.reduce((sum, child) => sum + 1 + countDescendants(child), 0);
}

/** 最早的 Span 开始时间(ISO 字符串),没有可用时间时为 null */
export function earliestStart(spans: SpanOut[]): string | null {
  let best: string | null = null;
  let bestMs = Infinity;
  walk(spans, (span) => {
    if (!span.start_time) return;
    const t = Date.parse(span.start_time);
    if (!Number.isNaN(t) && t < bestMs) {
      bestMs = t;
      best = span.start_time;
    }
  });
  return best;
}

/** 递归判断是否存在某种状态的 Span */
export function hasStatus(spans: SpanOut[], status: string): boolean {
  return spans.some((span) => span.status === status || hasStatus(span.children, status));
}
