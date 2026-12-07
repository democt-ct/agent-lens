/** 四个 KPI(总耗时 / 总 tokens / 总成本 / span 数)+ 按模型拆分成本(客户端从 spans 汇总)。 */

import { useMemo } from "react";
import type { SpanOut, TraceOut } from "../types";
import { cn } from "../lib/cn";
import { formatClock, formatCost, formatPercent, splitDuration, formatTokens } from "../lib/format";
import { categoryFill } from "../lib/spanMeta";
import { costByModel, earliestStart, tokenTotals, treeStats } from "../lib/spanSummary";

/** 模型列表最多展示几个,其余合并成"其他" */
const MAX_MODELS = 4;

function Kpi({
  label,
  value,
  unit,
  sub,
}: {
  label: string;
  value: string;
  unit?: string;
  sub: string;
}) {
  return (
    <div className="min-w-0 border-line px-3 py-3 [&:nth-child(-n+2)]:border-b sm:border-b-0 sm:border-l sm:first:border-l-0">
      <dt className="text-2xs font-medium text-fg-3">{label}</dt>
      <dd
        className="mt-1 truncate font-mono text-kpi font-semibold text-fg tabular-nums"
        title={value}
      >
        {value}
        {unit && <span className="ml-1 font-sans text-xs font-normal text-fg-3">{unit}</span>}
      </dd>
      <dd className="mt-0.5 truncate text-2xs text-fg-3 tabular-nums">{sub}</dd>
    </div>
  );
}

export default function KpiBar({ trace, spans }: { trace: TraceOut; spans: SpanOut[] }) {
  const models = useMemo(() => costByModel(spans), [spans]);
  const tokens = useMemo(() => tokenTotals(spans), [spans]);
  const stats = useMemo(() => treeStats(spans), [spans]);
  const firstStart = useMemo(() => earliestStart(spans), [spans]);
  const latency = splitDuration(trace.latency_ms);

  const shown = models.slice(0, MAX_MODELS);
  const rest = models.slice(MAX_MODELS);
  const restCost = rest.reduce((sum, row) => sum + row.cost, 0);

  return (
    <div className="border-t border-line lg:border-l lg:border-t-0">
      <dl className="grid grid-cols-2 sm:grid-cols-4">
        <Kpi
          label="总耗时"
          value={latency?.value ?? "-"}
          unit={latency?.unit}
          sub={firstStart ? `首个 Span ${formatClock(firstStart)}` : "没有时间信息"}
        />
        <Kpi
          label="总 Tokens"
          value={formatTokens(trace.total_tokens)}
          sub={`输入 ${formatTokens(tokens.prompt)} / 输出 ${formatTokens(tokens.completion)}`}
        />
        <Kpi
          label="总成本"
          value={formatCost(trace.cost_usd)}
          sub={models.length > 0 ? `${models.length} 个模型` : "没有模型调用"}
        />
        <Kpi
          label="Span 数"
          value={String(trace.span_count)}
          sub={`根节点 ${stats.roots} · 最深 ${stats.maxDepth} 层`}
        />
      </dl>

      <div className="border-t border-line px-5 py-3">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-2xs font-medium text-fg-3">按模型拆分成本</h3>
          <span className="text-2xs text-fg-3 tabular-nums">
            {models.length > 0 ? `${models.reduce((sum, row) => sum + row.calls, 0)} 次调用` : ""}
          </span>
        </div>
        {models.length === 0 ? (
          <p className="mt-1.5 text-xs text-fg-3">这条追踪里没有带模型名的 Span,成本无法拆分。</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {shown.map((row, index) => (
              <li
                key={row.model}
                className="grid grid-cols-[minmax(0,1fr)_auto_2.75rem] items-center gap-x-3 gap-y-1 text-xs"
                title={`${row.model}:输入 ${row.promptTokens} / 输出 ${row.completionTokens} tokens`}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <i className={cn("size-1.5 shrink-0 rounded-full", categoryFill(index))} />
                  <span className="truncate font-mono text-fg">{row.model}</span>
                  <span className="shrink-0 text-fg-3 tabular-nums">{row.calls} 次</span>
                </span>
                <span className="font-mono text-fg tabular-nums">{formatCost(row.cost)}</span>
                <span className="text-right font-mono text-fg-3 tabular-nums">
                  {formatPercent(row.share)}
                </span>
                <span className="col-span-3 h-1 overflow-hidden rounded-full bg-surface-3">
                  <span
                    className={cn("block h-full rounded-full", categoryFill(index))}
                    style={{ width: `${Math.max(row.share * 100, 2)}%` }}
                  />
                </span>
              </li>
            ))}
            {rest.length > 0 && (
              <li className="flex items-center gap-1.5 text-xs text-fg-3">
                <i className="size-1.5 shrink-0 rounded-full bg-line-strong" />
                <span>
                  其他 {rest.length} 个模型,合计 {formatCost(restCost)}
                </span>
              </li>
            )}
          </ul>
        )}
      </div>
    </div>
  );
}
