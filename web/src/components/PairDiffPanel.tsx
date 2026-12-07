/**
 * 双树并排 Diff 面板:并发请求 A / B 两条 trace,左右复用 Waterfall 并排渲染两棵调用树,
 * 上方并排展示工具序列差异(仅 A 调用 / 仅 B 调用高亮)与最终输出。
 */

import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { getTrace } from "../api";
import type { CompareItem, ExperimentRunOut, TraceDetailResponse } from "../types";
import { cn } from "../lib/cn";
import { formatDuration, formatScore } from "../lib/format";
import { EvalStatusBadge } from "./Badge";
import { ExpandableText } from "./ChatMessages";
import { IconArrowUpRight, IconInbox, IconTriangleAlert } from "./icons";
import { Skeleton } from "./ui";
import Waterfall from "./Waterfall";
import { withSearch } from "./Layout";

interface SideProps {
  side: "A" | "B";
  title: string;
  run: ExperimentRunOut | null;
  trace: TraceDetailResponse | null;
  loading: boolean;
  error: string | null;
  /** 只在这一侧出现的工具(高亮标签) */
  onlyTools: string[];
  onlyLabel: string;
  /** 当前查询串(保留 ?embed=1) */
  search: string;
}

function Side({ side, title, run, trace, loading, error, onlyTools, onlyLabel, search }: SideProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const only = new Set(onlyTools);

  return (
    <div className="min-w-0 space-y-3">
      {/* 头部:哪一侧、状态、得分 */}
      <div className="flex flex-wrap items-center gap-2">
        <span className={cn("flex size-5 items-center justify-center rounded-sm font-mono text-2xs font-semibold", side === "A" ? "bg-surface-3 text-fg" : "bg-accent text-accent-fg")}>
          {side}
        </span>
        <span className="min-w-0 truncate text-xs font-medium text-fg" title={title}>
          {title}
        </span>
        {run && (
          <>
            <EvalStatusBadge status={run.status} />
            <span className="font-mono text-xs text-fg-3 tabular-nums">得分 {formatScore(run.score)}</span>
            {run.latency_ms !== null && <span className="font-mono text-xs text-fg-3 tabular-nums">{formatDuration(run.latency_ms)}</span>}
          </>
        )}
        {run?.trace_id && (
          <Link
            to={withSearch(`/traces/${run.trace_id}`, search)}
            className="ml-auto inline-flex items-center gap-0.5 text-xs text-accent hover:underline"
          >
            打开完整轨迹
            <IconArrowUpRight size={12} />
          </Link>
        )}
      </div>

      {/* 工具序列差异标签 */}
      {run && (
        <div className="flex flex-wrap items-center gap-1">
          <span className="mr-1 text-2xs text-fg-3">工具序列</span>
          {run.actual_tools.length === 0 ? (
            <span className="text-xs text-fg-3">未调用工具</span>
          ) : (
            run.actual_tools.map((tool, index) => {
              const diff = only.has(tool);
              return (
                <span
                  key={`${tool}-${index}`}
                  title={diff ? onlyLabel : undefined}
                  className={cn(
                    "rounded-sm border px-1.5 py-0.5 font-mono text-2xs",
                    diff
                      ? side === "A"
                        ? "border-danger/50 bg-danger-soft text-danger-fg"
                        : "border-warn/50 bg-warn-soft text-warn"
                      : "border-transparent bg-type-tool-soft text-type-tool-fg",
                  )}
                >
                  {tool}
                </span>
              );
            })
          )}
          {onlyTools.length > 0 && (
            <span className={cn("ml-1 inline-flex items-center gap-1 text-2xs", side === "A" ? "text-danger-fg" : "text-warn")}>
              <IconTriangleAlert size={11} />
              {onlyLabel}
            </span>
          )}
        </div>
      )}

      {/* 调用树 */}
      {!run?.trace_id ? (
        <div className="flex items-center gap-2 rounded-md border border-dashed border-line px-3 py-4 text-xs text-fg-3">
          <IconInbox size={14} />
          这题没有执行轨迹(可能请求异常或超时前未建立),只能看最终输出。
        </div>
      ) : loading ? (
        <div className="space-y-1.5 rounded-lg border border-line bg-surface p-3" aria-busy="true" aria-label={`正在加载 ${side} 侧执行轨迹`}>
          <Skeleton className="h-3 w-24" />
          {[0, 1, 2, 3].map((row) => (
            <div key={row} className="grid h-8 grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] items-center gap-3">
              <Skeleton className="h-3" style={{ width: `${40 + row * 12}%`, animationDelay: `${row * 80}ms` }} />
              <Skeleton className="h-[18px] rounded-xs" style={{ width: `${30 + row * 15}%`, animationDelay: `${row * 80 + 40}ms` }} />
            </div>
          ))}
        </div>
      ) : error ? (
        <div role="alert" className="rounded-md border border-danger/30 bg-danger-soft px-3 py-3 text-xs text-danger-fg">
          轨迹加载失败:{error}
        </div>
      ) : trace ? (
        trace.spans.length > 0 ? (
          <Waterfall spans={trace.spans} selectedId={selectedId} onSelect={setSelectedId} />
        ) : (
          <div className="rounded-md border border-dashed border-line px-3 py-4 text-xs text-fg-3">这条轨迹没有 Span(纯黑盒接口只建了最小 Trace)。</div>
        )
      ) : null}

      {/* 最终输出 */}
      {run && (
        <div>
          <h4 className="text-2xs font-medium text-fg-3">最终输出</h4>
          <div className="mt-1 max-h-56 overflow-auto rounded-md border border-line bg-surface-2 px-3 py-2 text-fg-2">
            {run.actual_output ? (
              <ExpandableText text={run.actual_output} className="text-xs leading-5" />
            ) : (
              <p className="text-xs text-fg-3">没有记录最终输出</p>
            )}
          </div>
          {run.failure_reason && (
            <p className="mt-1.5 text-xs text-danger-fg">
              <span className="font-semibold">失败原因:</span>
              <span className="text-fg-2">{run.failure_reason}</span>
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** 一行 Diff 展开后的双树面板 */
export default function PairDiffPanel({
  item,
  nameA,
  nameB,
}: {
  item: CompareItem;
  nameA: string;
  nameB: string;
}) {
  const idA = item.run_a?.trace_id ?? null;
  const idB = item.run_b?.trace_id ?? null;
  const search = useLocation().search;
  const [traceA, setTraceA] = useState<TraceDetailResponse | null>(null);
  const [traceB, setTraceB] = useState<TraceDetailResponse | null>(null);
  const [errorA, setErrorA] = useState<string | null>(null);
  const [errorB, setErrorB] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // 并发请求两条 trace;换题或 trace_id 变化时重新拉
  useEffect(() => {
    let alive = true;
    setTraceA(null);
    setTraceB(null);
    setErrorA(null);
    setErrorB(null);
    if (!idA && !idB) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const fetchSide = (traceId: string | null): Promise<TraceDetailResponse | null> =>
      traceId ? getTrace(traceId) : Promise.resolve(null);
    Promise.allSettled([fetchSide(idA), fetchSide(idB)]).then(([resultA, resultB]) => {
      if (!alive) return;
      if (resultA.status === "fulfilled") setTraceA(resultA.value);
      else setErrorA(resultA.reason instanceof Error ? resultA.reason.message : String(resultA.reason));
      if (resultB.status === "fulfilled") setTraceB(resultB.value);
      else setErrorB(resultB.reason instanceof Error ? resultB.reason.message : String(resultB.reason));
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [idA, idB]);

  return (
    <div className="rounded-lg border border-line bg-surface-2/50 p-4">
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-2xs text-fg-3">
        <span>两棵调用树按真实时间并排;红框 = 只有 A 调用的工具,橙框 = B 多调用的工具。</span>
      </div>
      <div className="grid gap-5 xl:grid-cols-2">
        <Side side="A" title={nameA} run={item.run_a} trace={traceA} loading={loading} error={errorA} onlyTools={item.tool_diff?.only_in_a ?? []} onlyLabel="仅 A 调用" search={search} />
        <Side side="B" title={nameB} run={item.run_b} trace={traceB} loading={loading} error={errorB} onlyTools={item.tool_diff?.only_in_b ?? []} onlyLabel="仅 B 调用" search={search} />
      </div>
    </div>
  );
}
