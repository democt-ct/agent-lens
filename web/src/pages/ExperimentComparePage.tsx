/**
 * A/B 对比页 /experiments/compare?a=&b=:
 * Delta 摘要条 → 分桶对比矩阵 → 用例 Diff 列表(退步置顶)→ 点一题展开双树并排面板。
 */

import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { compareExperiments, listDatasets } from "../api";
import type { ChangeType, ExperimentCompareOut, CompareItem, MetricsSummary } from "../types";
import { cn } from "../lib/cn";
import {
  formatCost,
  formatDuration,
  formatPercent,
  formatScore,
  formatSignedCost,
  formatSignedDuration,
  formatSignedNumber,
  formatSignedPercent,
  formatTime,
} from "../lib/format";
import { bucketLabel, deltaTone, EVAL_STATUS_LABEL, ratio, sortBuckets, sortCompareItems, TONE_CLASS } from "../lib/eval";
import { BucketBadge, ChangeBadge, EvalStatusBadge } from "../components/Badge";
import { IconArrowLeft, IconCircleCheck, IconColumns, IconRefresh, IconSwap, IconTriangleAlert, IconTrendDown, IconTrendUp } from "../components/icons";
import { withSearch } from "../components/Layout";
import PairDiffPanel from "../components/PairDiffPanel";
import { EmptyState, ErrorState, LoadingBar } from "../components/States";
import { Button, Panel, Segmented } from "../components/ui";

type Filter = ChangeType | "ALL";
const FILTERS: Array<{ value: Filter; label: string }> = [
  { value: "ALL", label: "全部" },
  { value: "REGRESSION", label: "退步" },
  { value: "IMPROVED", label: "改善" },
  { value: "BOTH_FAIL", label: "双败" },
  { value: "BOTH_PASS", label: "双过" },
];

const TH = "h-9 px-3 text-left text-2xs font-medium text-fg-3 whitespace-nowrap";
const TD = "px-3 py-2.5 align-middle";

export default function ExperimentComparePage() {
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const a = searchParams.get("a") ?? "";
  const b = searchParams.get("b") ?? "";

  const [data, setData] = useState<ExperimentCompareOut | null>(null);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [datasetName, setDatasetName] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("ALL");
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const missing = !a || !b;

  useEffect(() => {
    document.title = "A/B 对比 · AgentLens";
  }, []);

  useEffect(() => {
    if (missing) {
      setPhase("error");
      setError("链接里缺少要对比的两个实验(需要 ?a=实验A的ID&b=实验B的ID)。");
      return;
    }
    let alive = true;
    setRefreshing(true);
    compareExperiments(a, b)
      .then((result) => {
        if (!alive) return;
        setData(result);
        setPhase("ready");
        setError(null);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setError(e instanceof Error ? e.message : String(e));
        setPhase("error");
      })
      .finally(() => {
        if (alive) setRefreshing(false);
      });
    return () => {
      alive = false;
    };
  }, [a, b, missing, tick]);

  // 数据集名称(只为显示;失败不影响对比)
  useEffect(() => {
    if (!data) return;
    let alive = true;
    listDatasets()
      .then((list) => {
        if (alive) setDatasetName(list.find((row) => row.id === data.dataset_id)?.name ?? null);
      })
      .catch(() => {
        if (alive) setDatasetName(null);
      });
    return () => {
      alive = false;
    };
  }, [data]);

  const reload = () => setTick((value) => value + 1);

  const swapSides = () => {
    const next = new URLSearchParams(searchParams);
    next.set("a", b);
    next.set("b", a);
    navigate(`/experiments/compare?${next.toString()}`, { replace: true });
  };

  const items = useMemo(() => sortCompareItems(data?.items ?? []), [data]);
  const counts = useMemo(() => {
    const map: Record<Filter, number> = { ALL: items.length, REGRESSION: 0, IMPROVED: 0, BOTH_FAIL: 0, BOTH_PASS: 0 };
    for (const item of items) map[item.change_type] += 1;
    return map;
  }, [items]);
  const visibleItems = filter === "ALL" ? items : items.filter((item) => item.change_type === filter);

  // 退步题自动展开第一题,让用户一眼看到问题
  useEffect(() => {
    if (expandedId) return;
    const first = items.find((item) => item.change_type === "REGRESSION") ?? items[0];
    if (first) setExpandedId(first.item_id);
  }, [items, expandedId]);

  if (phase === "loading") {
    return (
      <div>
        <div className="mb-4 h-7 w-56 animate-pulse rounded-md bg-surface-3 motion-reduce:animate-none" />
        <div className="mb-4 h-24 animate-pulse rounded-lg bg-surface-3 motion-reduce:animate-none" />
        <Panel className="overflow-hidden">
          <div className="space-y-3 p-4" aria-busy="true" aria-label="正在加载对比结果">
            {[0, 1, 2, 3].map((row) => (
              <div key={row} className="h-9 animate-pulse rounded-md bg-surface-3 motion-reduce:animate-none" style={{ animationDelay: `${row * 70}ms` }} />
            ))}
          </div>
        </Panel>
      </div>
    );
  }

  if (phase === "error" || !data) {
    return (
      <Panel>
        <ErrorState
          title="A/B 对比加载失败"
          message={error ?? "加载失败。"}
          hint="两个实验必须属于同一个数据集;实验被删除后也无法对比。"
          onRetry={missing ? undefined : reload}
          actions={
            <Link
              to={withSearch("/experiments", location.search)}
              className="inline-flex h-8 items-center rounded-md border border-line bg-surface px-3 text-sm font-medium text-fg transition-colors hover:border-line-strong hover:bg-surface-2 motion-reduce:transition-none"
            >
              回实验列表重新选择
            </Link>
          }
        />
      </Panel>
    );
  }

  const { exp_a: sideA, exp_b: sideB, delta, bucket_compare: bucketCompare, summary_counts: counts4 } = data;
  const bucketOrder = sortBuckets(bucketCompare.map((row) => row.bucket));
  const byBucket = new Map(bucketCompare.map((row) => [row.bucket, row]));

  return (
    <div className="space-y-4">
      {/* 头部 */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <Link to={withSearch("/experiments", location.search)} className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">
            <IconArrowLeft size={13} />
            评测实验
          </Link>
          <h1 className="mt-1 flex flex-wrap items-center gap-2 text-xl font-semibold tracking-tight text-fg">
            <IconColumns size={20} className="text-accent" />
            A/B 对比
            <span className="text-xs font-normal text-fg-3">
              数据集 <Link to={withSearch(`/datasets/${data.dataset_id}`, location.search)} className="font-mono text-fg-2 hover:text-accent hover:underline">{datasetName ?? data.dataset_id.slice(0, 8)}</Link>
            </span>
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
            <SideChip side="A" name={sideA.name} createdAt={sideA.created_at} metrics={sideA.metrics} />
            <Button size="sm" variant="ghost" onClick={swapSides} title="互换 A 与 B 的基准方向">
              <IconSwap size={13} />
              互换
            </Button>
            <SideChip side="B" name={sideB.name} createdAt={sideB.created_at} metrics={sideB.metrics} />
            <Button size="sm" variant="ghost" onClick={reload} disabled={refreshing} className="ml-auto">
              <IconRefresh size={13} className={cn(refreshing && "animate-spin motion-reduce:animate-none")} />
              刷新
            </Button>
          </div>
        </div>
      </div>

      {refreshing && <LoadingBar />}

      {/* 回归门禁结论横幅 */}
      <div
        role="status"
        className={cn(
          "flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3 text-xs",
          counts4.regression > 0
            ? "border-danger/35 bg-danger-soft text-danger-fg"
            : counts4.improved > 0
              ? "border-ok/35 bg-ok-soft text-ok"
              : "border-line bg-surface text-fg-2",
        )}
      >
        <div className="flex items-start gap-2.5">
          {counts4.regression > 0 ? (
            <IconTriangleAlert size={16} className="mt-0.5 shrink-0" />
          ) : (
            <IconCircleCheck size={16} className="mt-0.5 shrink-0" />
          )}
          <div>
            <p className="text-sm font-semibold">
              {counts4.regression > 0
                ? `门禁建议:拦截发布 · 检测到 ${counts4.regression} 道退步题`
                : counts4.improved > 0
                  ? `门禁建议:可放行 · 零退步,净改善 +${counts4.improved} 题`
                  : "门禁结论:结果持平 · 零退步"}
            </p>
            <p className="mt-0.5 text-fg-2">
              通过率 {formatSignedPercent(delta.pass_rate)} · P95 延迟 {formatSignedDuration(delta.p95_latency_ms)} · 平均步数{" "}
              {formatSignedNumber(delta.avg_steps, 1)} · 幻觉率 {formatSignedPercent(delta.hallucination_rate)}
            </p>
          </div>
        </div>
        {counts4.regression > 0 && filter !== "REGRESSION" && (
          <Button size="sm" onClick={() => setFilter("REGRESSION")}>
            只看退步题 ({counts4.regression})
          </Button>
        )}
      </div>

      {/* Delta 摘要条 */}
      <Panel className="overflow-hidden">
        <div className="flex items-center justify-between border-b border-line px-4 py-2">
          <h2 className="text-sm font-semibold text-fg">Delta 摘要(B 相对 A)</h2>
          <span className="text-2xs text-fg-3">绿 = 变好,红 = 变坏;延迟 / 成本 / 步数 / 幻觉率越低越好</span>
        </div>
        <dl className="grid grid-cols-2 gap-px bg-line sm:grid-cols-3 xl:grid-cols-6">
          <DeltaCell label="通过率" a={formatPercent(sideA.metrics.pass_rate)} b={formatPercent(sideB.metrics.pass_rate)} delta={formatSignedPercent(delta.pass_rate)} tone={deltaTone(delta.pass_rate, "higher")} big />
          <DeltaCell label="平均得分" a={formatScore(sideA.metrics.avg_score)} b={formatScore(sideB.metrics.avg_score)} delta={formatSignedPercent(delta.avg_score)} tone={deltaTone(delta.avg_score, "higher")} />
          <DeltaCell label="P95 延迟" a={formatDuration(sideA.metrics.p95_latency_ms)} b={formatDuration(sideB.metrics.p95_latency_ms)} delta={formatSignedDuration(delta.p95_latency_ms)} tone={deltaTone(delta.p95_latency_ms, "lower")} />
          <DeltaCell label="幻觉率" a={formatPercent(sideA.metrics.hallucination_rate)} b={formatPercent(sideB.metrics.hallucination_rate)} delta={formatSignedPercent(delta.hallucination_rate)} tone={deltaTone(delta.hallucination_rate, "lower")} />
          <DeltaCell label="平均步数" a={sideA.metrics.avg_steps.toFixed(1)} b={sideB.metrics.avg_steps.toFixed(1)} delta={formatSignedNumber(delta.avg_steps, 1)} tone={deltaTone(delta.avg_steps, "lower")} />
          <DeltaCell label="总成本" a={formatCost(sideA.metrics.total_cost_usd)} b={formatCost(sideB.metrics.total_cost_usd)} delta={formatSignedCost(delta.total_cost_usd)} tone={deltaTone(delta.total_cost_usd, "lower")} />
        </dl>
        {/* 题目变化计数:退步警报 */}
        <div className="grid grid-cols-2 gap-px border-t border-line bg-line sm:grid-cols-4">
          <CountCell label="退步(A 过 → B 挂)" value={counts4.regression} tone={counts4.regression > 0 ? "danger" : "ok"} alert={counts4.regression > 0} />
          <CountCell label="改善(A 挂 → B 过)" value={counts4.improved} tone={counts4.improved > 0 ? "ok" : undefined} />
          <CountCell label="双败" value={counts4.both_fail} tone={counts4.both_fail > 0 ? "warn" : undefined} />
          <CountCell label="双过" value={counts4.both_pass} />
        </div>
      </Panel>

      {/* 分桶对比矩阵 */}
      <Panel className="overflow-hidden">
        <div className="flex items-center justify-between border-b border-line px-4 py-2">
          <h2 className="text-sm font-semibold text-fg">分桶对比</h2>
          <span className="text-2xs text-fg-3">通过率双列对比条 + 差值</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-b border-line bg-surface-2/60">
                <th scope="col" className={`${TH} w-48`}>桶</th>
                <th scope="col" className={`${TH} text-right`}>题数</th>
                <th scope="col" className={TH}>A 通过率</th>
                <th scope="col" className={TH}>B 通过率</th>
                <th scope="col" className={`${TH} text-right`}>Δ 通过率</th>
                <th scope="col" className={`${TH} text-right`}>平均步数 A → B</th>
              </tr>
            </thead>
            <tbody>
              {bucketOrder.map((bucket) => {
                const row = byBucket.get(bucket);
                if (!row) return null;
                const tone = deltaTone(row.delta_pass_rate, "higher");
                return (
                  <tr key={bucket} className="border-b border-line last:border-b-0 hover:bg-surface-2">
                    <td className={TD}>
                      <span className="flex items-center gap-2">
                        <BucketBadge bucket={bucket} />
                        <span className="truncate text-xs text-fg-2" title={bucketLabel(bucket)}>{bucketLabel(bucket)}</span>
                      </span>
                    </td>
                    <td className={`${TD} text-right font-mono text-xs text-fg-2 tabular-nums`}>{row.total}</td>
                    <td className={TD}><RateBar rate={row.pass_rate_a} /></td>
                    <td className={TD}><RateBar rate={row.pass_rate_b} accent /></td>
                    <td className={`${TD} text-right font-mono text-xs font-medium tabular-nums ${TONE_CLASS[tone]}`}>{formatSignedPercent(row.delta_pass_rate)}</td>
                    <td className={`${TD} text-right font-mono text-xs tabular-nums ${TONE_CLASS[deltaTone(row.avg_steps_b - row.avg_steps_a, "lower")]}`}>
                      {row.avg_steps_a.toFixed(1)} → {row.avg_steps_b.toFixed(1)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>

      {/* 用例 Diff 列表 */}
      <Panel className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2">
          <h2 className="text-sm font-semibold text-fg">用例 Diff</h2>
          <span className="text-2xs text-fg-3">退步置顶;点一题看双树并排</span>
          <div className="ml-auto">
            <Segmented
              label="变化类型筛选"
              value={filter}
              onChange={setFilter}
              options={FILTERS.map((option) => ({
                value: option.value,
                label: `${option.label} ${counts[option.value]}`,
              }))}
            />
          </div>
        </div>

        {items.length === 0 ? (
          <EmptyState
            icon={<IconColumns size={24} />}
            title="没有可比的用例"
            description="两个实验没有共同的题目结果;可能其中一个还没跑完,或者数据集被改过。"
          />
        ) : visibleItems.length === 0 ? (
          <EmptyState
            icon={<IconColumns size={24} />}
            title={`没有「${FILTERS.find((row) => row.value === filter)?.label}」的题`}
            description="换个筛选看看。"
            actions={
              <Button variant="primary" onClick={() => setFilter("ALL")}>
                查看全部
              </Button>
            }
          />
        ) : (
          <div className="divide-y divide-line">
            {visibleItems.map((item) => {
              const expanded = expandedId === item.item_id;
              const onlyA = item.tool_diff?.only_in_a ?? [];
              const onlyB = item.tool_diff?.only_in_b ?? [];
              return (
                <div key={item.item_id} className={cn("transition-colors duration-100 motion-reduce:transition-none", expanded && "bg-surface-2/70")}>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setExpandedId(expanded ? null : item.item_id)}
                    className="grid w-full grid-cols-[88px_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-2.5 text-left outline-none transition-colors hover:bg-surface-2 focus-visible:bg-accent-soft sm:grid-cols-[88px_minmax(0,1fr)_150px_110px_minmax(0,1.2fr)]"
                  >
                    <span className="flex items-center gap-1.5">
                      <ChangeBadge change={item.change_type} />
                      <BucketBadge bucket={item.bucket} />
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-sm text-fg" title={item.input}>{item.input}</span>
                      <span className="mt-0.5 block truncate text-2xs text-fg-3">
                        预期工具:{item.expected_tools.length > 0 ? item.expected_tools.join(", ") : "不调工具"}
                      </span>
                    </span>
                    <span className="col-span-2 flex items-center gap-1 sm:col-span-1">
                      <RunMark run={item.run_a} />
                      <span className="text-fg-3">→</span>
                      <RunMark run={item.run_b} />
                    </span>
                    <span className="hidden items-center gap-1 font-mono text-xs text-fg-2 tabular-nums sm:flex">
                      {formatScore(item.run_a?.score ?? null)} → {formatScore(item.run_b?.score ?? null)}
                    </span>
                    <span className="hidden min-w-0 flex-wrap items-center gap-1 sm:flex">
                      {onlyA.length === 0 && onlyB.length === 0 ? (
                        <span className="text-xs text-fg-3">工具序列一致</span>
                      ) : (
                        <>
                          {onlyA.slice(0, 3).map((tool, index) => (
                            <span key={`${tool}-${index}`} className="rounded-sm border border-danger/40 bg-danger-soft px-1.5 py-0.5 font-mono text-2xs text-danger-fg" title="仅 A 调用">
                              − {tool}
                            </span>
                          ))}
                          {onlyB.slice(0, 3).map((tool, index) => (
                            <span key={`${tool}-${index}`} className="rounded-sm border border-warn/40 bg-warn-soft px-1.5 py-0.5 font-mono text-2xs text-warn" title="仅 B 调用">
                              + {tool}
                            </span>
                          ))}
                          {onlyA.length + onlyB.length > 6 && <span className="text-2xs text-fg-3">+{onlyA.length + onlyB.length - 6}</span>}
                        </>
                      )}
                    </span>
                  </button>
                  {expanded && (
                    <div className="px-4 pb-4">
                      <PairDiffPanel item={item} nameA={sideA.name} nameB={sideB.name} />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Panel>
    </div>
  );
}

/* ───────────────────────── 子组件 ───────────────────────── */

/** A / B 两侧的名称、创建时间、通过率 */
function SideChip({ side, name, createdAt, metrics }: { side: "A" | "B"; name: string; createdAt: string; metrics: MetricsSummary }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-line bg-surface px-2 py-1">
      <span className={cn("flex size-4.5 items-center justify-center rounded-sm font-mono text-2xs font-semibold", side === "A" ? "bg-surface-3 text-fg" : "bg-accent text-accent-fg")}>
        {side}
      </span>
      <span className="truncate text-xs font-medium text-fg" title={name}>{name}</span>
      <span className="font-mono text-xs text-fg-2 tabular-nums">{formatPercent(metrics.pass_rate)}</span>
      <time dateTime={createdAt} className="hidden font-mono text-2xs text-fg-3 tabular-nums sm:inline">{formatTime(createdAt)}</time>
    </span>
  );
}

/** 一个指标的 A → B 与差值 */
function DeltaCell({
  label,
  a,
  b,
  delta,
  tone,
  big,
}: {
  label: string;
  a: string;
  b: string;
  delta: string;
  tone: keyof typeof TONE_CLASS;
  big?: boolean;
}) {
  const Icon = tone === "good" ? IconTrendUp : tone === "bad" ? IconTrendDown : null;
  return (
    <div className="bg-surface px-3 py-3">
      <dt className="text-2xs font-medium text-fg-3">{label}</dt>
      <dd className="mt-1 flex items-baseline gap-1.5">
        <span className={cn("font-mono font-semibold tabular-nums", big ? "text-kpi text-fg" : "text-sm text-fg")} title={`${a} → ${b}`}>
          {a}
          <span className="mx-0.5 text-fg-3">→</span>
          {b}
        </span>
      </dd>
      <dd className={cn("mt-0.5 inline-flex items-center gap-1 font-mono text-xs font-medium tabular-nums", TONE_CLASS[tone])}>
        {Icon && <Icon size={13} />}
        {delta}
      </dd>
    </div>
  );
}

/** 题数计数格:退步 > 0 时是警报 */
function CountCell({ label, value, tone, alert }: { label: string; value: number; tone?: "danger" | "ok" | "warn"; alert?: boolean }) {
  const toneClass = tone === "danger" ? "text-danger-fg" : tone === "ok" ? "text-ok" : tone === "warn" ? "text-warn" : "text-fg";
  return (
    <div className={cn("flex items-center justify-between gap-2 bg-surface px-3 py-2.5", alert && "bg-danger-soft/50")}>
      <dt className="text-2xs text-fg-3">{label}</dt>
      <dd className={cn("inline-flex items-center gap-1 font-mono text-base font-semibold tabular-nums", toneClass)}>
        {alert && <IconTriangleAlert size={14} className="animate-pulse motion-reduce:animate-none" />}
        {value} 题
      </dd>
    </div>
  );
}

/** 通过率对比条:底槽 + 填充 + 数字 */
function RateBar({ rate, accent }: { rate: number; accent?: boolean }) {
  const r = ratio(rate);
  return (
    <span className="flex items-center gap-2">
      <span className="h-1.5 w-full min-w-[80px] overflow-hidden rounded-full bg-surface-3">
        <span className={cn("block h-full rounded-full", accent ? "bg-accent" : "bg-type-chain")} style={{ width: `${Math.max(r * 100, 1)}%` }} />
      </span>
      <span className="w-12 shrink-0 text-right font-mono text-xs text-fg tabular-nums">{formatPercent(rate)}</span>
    </span>
  );
}

/** 一侧的运行状态 + 得分 */
function RunMark({ run }: { run: CompareItem["run_a"] }) {
  if (!run) {
    return <span className="text-xs text-fg-3">无结果</span>;
  }
  return (
    <span className="inline-flex items-center gap-1" title={`${EVAL_STATUS_LABEL[run.status] ?? run.status} · ${run.failure_reason ?? ""}`}>
      <EvalStatusBadge status={run.status} compact />
    </span>
  );
}
