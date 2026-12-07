/**
 * 评测实验详情页:RUNNING 时每 2 秒轮询 + 进度条 + 取消;完成后 KPI 总览条 + 分桶通过率卡片(最差桶红色高亮);
 * 逐题结果表,行展开显示各评分器理由,带「查看执行轨迹」。
 */

import { Fragment, useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { cancelExperiment, deleteExperiment, getExperiment, listDatasets, listExperiments } from "../api";
import type { BucketMetrics, DatasetOut, EvalRunStatus, ExperimentDetail, ExperimentOut, ExperimentRunOut, MetricsSummary } from "../types";
import { cn } from "../lib/cn";
import { formatCost, formatDuration, formatPercent, formatScore, formatTokens, formatTime } from "../lib/format";
import { bucketLabel, num, ratio, sortBuckets, worstBucket } from "../lib/eval";
import { findComparePeer, getBaselineMap, setDatasetBaseline, type BaselineMap } from "../lib/baselines";
import { useInterval } from "../lib/hooks";
import { BucketBadge, EvalStatusBadge, ExperimentStatusBadge } from "../components/Badge";
import ExperimentCreateDialog from "../components/ExperimentCreateDialog";
import {
  IconArrowLeft,
  IconArrowUpRight,
  IconChevronRight,
  IconCircleAlert,
  IconClock,
  IconColumns,
  IconFlag,
  IconFlask,
  IconPlay,
  IconRefresh,
  IconStop,
  IconTrash,
  IconTriangleAlert,
} from "../components/icons";
import { withSearch } from "../components/Layout";
import { ConfirmDialog } from "../components/Modal";
import { EmptyState, ErrorState, LoadingBar, TableSkeleton } from "../components/States";
import { Button, Panel, Progress } from "../components/ui";
import JsonView from "../components/JsonView";
import { ExpandableText } from "../components/ChatMessages";
import { controlClass } from "../components/forms";

/** 列宽(px):# / 桶 / 题目(自适应)/ 状态 / 得分 / 步数 / 延迟 / 成本 / 轨迹 */
const COLS: Array<number | undefined> = [44, 64, undefined, 88, 64, 56, 88, 96, 88];
const TH = "h-9 px-3 text-left text-2xs font-medium text-fg-3 whitespace-nowrap";
const TD = "px-3 py-2 align-middle";
const NUM = "px-3 py-2 text-right font-mono text-xs text-fg-2 tabular-nums align-middle";

const STATUS_FILTERS: Array<{ value: "" | EvalRunStatus; label: string }> = [
  { value: "", label: "全部" },
  { value: "FAIL", label: "未通过" },
  { value: "PASS", label: "通过" },
  { value: "TIMEOUT", label: "超时" },
  { value: "ERROR", label: "异常" },
];

export default function ExperimentDetailPage() {
  const { id = "" } = useParams<{ id: string }>();
  const location = useLocation();
  const navigate = useNavigate();

  const [data, setData] = useState<ExperimentDetail | null>(null);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [tick, setTick] = useState(0);
  // 取消 / 删除
  const [canceling, setCanceling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // 结果筛选
  const [statusFilter, setStatusFilter] = useState<"" | EvalRunStatus>("");
  const [bucketFilter, setBucketFilter] = useState("");
  const [queryInput, setQueryInput] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // 同数据集实验(用于一键对比基线/上一轮)与复跑弹窗
  const [peerExperiments, setPeerExperiments] = useState<ExperimentOut[]>([]);
  const [datasets, setDatasets] = useState<DatasetOut[] | null>(null);
  const [baselines, setBaselines] = useState<BaselineMap>(() => getBaselineMap());
  const [rerunOpen, setRerunOpen] = useState(false);

  const reload = () => setTick((value) => value + 1);

  useEffect(() => {
    if (!id) return;
    let alive = true;
    setRefreshing(true);
    setRefreshError(null);
    getExperiment(id)
      .then((next) => {
        if (!alive) return;
        setData({ ...next, runs: Array.isArray(next.runs) ? next.runs : [] });
        setError(null);
        setPhase("ready");
      })
      .catch((e: unknown) => {
        if (!alive) return;
        const message = e instanceof Error ? e.message : String(e);
        if (data) setRefreshError(message);
        else {
          setError(message);
          setPhase("error");
        }
      })
      .finally(() => {
        if (alive) setRefreshing(false);
      });
    return () => {
      alive = false;
    };
    // data 只用来区分首次加载与刷新
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, tick]);

  // 运行中:每 2 秒轮询
  useInterval(reload, data?.status === "RUNNING" ? 2000 : null);

  useEffect(() => {
    document.title = data ? `${data.name} · AgentLens` : "评测实验 · AgentLens";
  }, [data]);

  // 拉取同数据集的其他实验,提供一键对比基线/上一轮
  useEffect(() => {
    if (!data?.dataset_id) return;
    let alive = true;
    listExperiments({ datasetId: data.dataset_id })
      .then((list) => {
        if (alive) setPeerExperiments(list);
      })
      .catch(() => {
        if (alive) setPeerExperiments([]);
      });
    return () => {
      alive = false;
    };
  }, [data?.dataset_id]);

  // 复跑弹窗打开时按需拉取数据集列表
  useEffect(() => {
    if (!rerunOpen || datasets !== null) return;
    let alive = true;
    listDatasets()
      .then((list) => {
        if (alive) setDatasets(list);
      })
      .catch(() => {
        if (alive) setDatasets([]);
      });
    return () => {
      alive = false;
    };
  }, [rerunOpen, datasets]);

  const comparePeer = useMemo(
    () => (data ? findComparePeer(peerExperiments, data, baselines) : null),
    [data, peerExperiments, baselines],
  );
  const isBaseline = Boolean(data && baselines[data.dataset_id] === data.id);

  const runs = data?.runs ?? [];
  const bucketOptions = useMemo(() => sortBuckets(runs.map((run) => run.bucket)), [runs]);
  const visibleRuns = useMemo(() => {
    const text = queryInput.trim();
    return runs.filter((run) => {
      if (statusFilter && run.status !== statusFilter) return false;
      if (bucketFilter && run.bucket !== bucketFilter) return false;
      if (text && !run.input.includes(text) && !run.bucket.includes(text)) return false;
      return true;
    });
  }, [runs, statusFilter, bucketFilter, queryInput]);

  const cancel = async () => {
    setCanceling(true);
    setCancelError(null);
    try {
      await cancelExperiment(id);
      reload();
    } catch (e) {
      setCancelError(e instanceof Error ? e.message : String(e));
    } finally {
      setCanceling(false);
    }
  };

  const confirmDelete = async () => {
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteExperiment(id);
      navigate(withSearch("/experiments", location.search), { replace: true });
    } catch (e) {
      setDeleteError(e instanceof Error ? e.message : String(e));
      setDeleting(false);
    }
  };

  if (phase === "loading") {
    return (
      <div>
        <div className="mb-4 h-7 w-72 animate-pulse rounded-md bg-surface-3 motion-reduce:animate-none" />
        <div className="mb-4 h-20 animate-pulse rounded-lg bg-surface-3 motion-reduce:animate-none" />
        <Panel className="overflow-hidden">
          <TableSkeleton cols={9} label="正在加载实验" />
        </Panel>
      </div>
    );
  }

  if (phase === "error" || !data) {
    const notFound = /没有找到/.test(error ?? "");
    return (
      <Panel>
        <ErrorState
          title={notFound ? "没有找到这个实验" : "实验加载失败"}
          message={error ?? "加载失败。"}
          hint={notFound ? "实验可能已被删除。回到列表看看。" : "评测接口属于阶段二;如果服务端还没更新到这一版,请先升级服务端。"}
          onRetry={reload}
          actions={
            <Link
              to={withSearch("/experiments", location.search)}
              className="inline-flex h-8 items-center rounded-md border border-line bg-surface px-3 text-sm font-medium text-fg transition-colors hover:border-line-strong hover:bg-surface-2 motion-reduce:transition-none"
            >
              返回实验列表
            </Link>
          }
        />
      </Panel>
    );
  }

  const { metrics_summary: metrics, config } = data;
  const running = data.status === "RUNNING";
  const progress = data.total_count > 0 ? Math.round(ratio(data.completed_count / data.total_count) * 100) : 0;
  const hasFilter = Boolean(statusFilter || bucketFilter || queryInput.trim());

  return (
    <div className="space-y-4">
      {/* 头部 */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <Link
            to={withSearch("/experiments", location.search)}
            className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
          >
            <IconArrowLeft size={13} />
            评测实验
          </Link>
          <h1 className="mt-1 flex flex-wrap items-center gap-2 text-xl font-semibold tracking-tight text-fg">
            <span className="min-w-0 break-words">{data.name}</span>
            {data.tag && (
              <span className="rounded-sm bg-surface-3 px-1.5 py-0.5 font-mono text-xs font-normal text-fg-2" title="版本标签">
                {data.tag}
              </span>
            )}
            <ExperimentStatusBadge status={data.status} />
          </h1>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-3">
            <span>数据集 <Link to={withSearch(`/datasets/${data.dataset_id}`, location.search)} className="font-mono text-fg-2 hover:text-accent hover:underline">{data.dataset_id.slice(0, 8)}</Link></span>
            <span>Target <span className="font-mono text-fg-2">{describeTarget(config?.target?.type, config?.target?.mock_profile, config?.target?.url, config?.target?.model)}</span></span>
            <span>并发 <span className="font-mono text-fg-2 tabular-nums">{num(config?.concurrency)}</span></span>
            <span>超时 <span className="font-mono text-fg-2 tabular-nums">{num(config?.timeout_sec)} s</span></span>
            <time dateTime={data.created_at} className="font-mono tabular-nums">{formatTime(data.created_at)}</time>
            {data.finished_at && (
              <span className="font-mono tabular-nums">结束于 {formatTime(data.finished_at)}</span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {comparePeer && (
            <Button
              variant="primary"
              onClick={() =>
                navigate(
                  withSearch(`/experiments/compare?a=${comparePeer.peer.id}&b=${data.id}`, location.search),
                )
              }
              title={`与「${comparePeer.peer.name}」做 A/B 对比`}
            >
              <IconColumns size={14} />
              {comparePeer.kind === "baseline" ? "对比基线" : "对比上一轮"}
            </Button>
          )}
          <Button
            onClick={() =>
              setBaselines(setDatasetBaseline(data.dataset_id, isBaseline ? null : data.id))
            }
            title={isBaseline ? "取消当前数据集基线标记" : "设为该数据集的对比基线"}
            className={isBaseline ? "border-warn/40 bg-warn-soft text-warn" : undefined}
          >
            <IconFlag size={13} />
            {isBaseline ? "当前基线" : "设为基线"}
          </Button>
          <Button onClick={() => setRerunOpen(true)} title="预填当前实验配置直接复跑">
            <IconPlay size={13} />
            复跑配置
          </Button>
          {running && (
            <Button onClick={cancel} disabled={canceling} title="中止还没开始的题;已完成的逐题结果保留">
              <IconStop size={13} className={canceling ? "animate-pulse motion-reduce:animate-none" : undefined} />
              {canceling ? "取消中…" : "取消"}
            </Button>
          )}
          <Button
            variant="ghost"
            onClick={() => {
              setDeleteError(null);
              setDeleteOpen(true);
            }}
            className="text-danger-fg hover:bg-danger-soft hover:text-danger-fg"
            title="删除实验(连同逐题结果)"
          >
            <IconTrash size={14} />
            删除
          </Button>
          <Button onClick={reload} disabled={refreshing} aria-label="刷新">
            <IconRefresh size={14} className={cn(refreshing && "animate-spin motion-reduce:animate-none")} />
          </Button>
        </div>
      </div>

      {refreshError && (
        <div role="alert" className="flex items-center gap-2 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger-fg">
          <span>刷新失败,下面显示的是上一次的数据:{refreshError}</span>
          <button type="button" onClick={reload} className="ml-auto shrink-0 font-medium text-fg-2 underline-offset-2 hover:underline">
            再试一次
          </button>
        </div>
      )}
      {cancelError && (
        <div role="alert" className="flex items-center gap-2 rounded-md border border-warn/30 bg-warn-soft px-3 py-2 text-xs text-warn">
          <IconTriangleAlert size={14} className="shrink-0" />
          <span>{cancelError}</span>
          <button type="button" onClick={() => setCancelError(null)} className="ml-auto shrink-0 font-medium text-fg-2 hover:underline">
            知道了
          </button>
        </div>
      )}

      {refreshing && <LoadingBar />}

      {/* 运行中:进度条;失败:原因 */}
      {running && (
        <Panel className="px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm text-fg">
              <IconRefresh size={14} className="animate-spin text-accent motion-reduce:animate-none" />
              正在跑批
              <span className="font-mono text-fg-2 tabular-nums">
                {data.completed_count} / {data.total_count}
              </span>
            </div>
            <span className="font-mono text-xs text-fg-3 tabular-nums">{progress}% · 每 2 秒自动刷新</span>
          </div>
          <div className="mt-2">
            <Progress value={data.completed_count} max={data.total_count} />
          </div>
          {data.total_count === 0 && (
            <p className="mt-2 text-2xs text-fg-3">还没拿到题目总数,稍等片刻;如果一直是 0,请检查数据集是否有用例。</p>
          )}
        </Panel>
      )}
      {data.status === "FAILED" && (
        <div role="alert" className="flex items-start gap-2 rounded-md border border-danger/30 bg-danger-soft px-3 py-2.5 text-xs text-danger-fg">
          <IconCircleAlert size={14} className="mt-0.5 shrink-0" />
          <div>
            <p className="font-semibold">实验失败了</p>
            <p className="mt-0.5 break-words text-fg-2">{data.error ?? "服务端没有给出原因;已完成的结果仍可在下方查看。"}</p>
          </div>
        </div>
      )}
      {data.status === "CANCELED" && (
        <div className="flex items-start gap-2 rounded-md border border-line bg-surface-2 px-3 py-2.5 text-xs text-fg-2">
          <IconStop size={14} className="mt-0.5 shrink-0 text-fg-3" />
          实验已取消;已完成 {data.completed_count} / {data.total_count} 题,下面的结果只包含已完成的题。
        </div>
      )}

      {/* KPI 总览条 */}
      {metrics && metrics.total > 0 ? (
        <>
          <Panel className="overflow-hidden">
            <div className="flex items-center justify-between border-b border-line px-4 py-2">
              <h2 className="text-sm font-semibold text-fg">KPI 总览</h2>
              <span className="text-2xs text-fg-3 tabular-nums">
                {metrics.passed} / {metrics.total} 题通过 · 失败 {metrics.failed}
              </span>
            </div>
            <dl className="grid grid-cols-2 gap-px border-t border-line bg-line sm:grid-cols-4 xl:grid-cols-8">
              <Kpi label="通过率" value={formatPercent(metrics.pass_rate)} sub={`${metrics.passed} / ${metrics.total} 题`} tone={metrics.pass_rate >= 0.8 ? "ok" : metrics.pass_rate < 0.5 ? "danger" : undefined} />
              <Kpi label="平均得分" value={formatScore(metrics.avg_score)} sub="各评分器均值" />
              <Kpi label="平均步数" value={metrics.avg_steps.toFixed(1)} sub="工具 + 检索调用" />
              <Kpi label="P95 延迟" value={formatDuration(metrics.p95_latency_ms)} sub="单题耗时 95 分位" />
              <Kpi label="工具准确率" value={formatPercent(metrics.tool_accuracy)} sub="tool_match 通过占比" />
              <Kpi label="幻觉率" value={formatPercent(metrics.hallucination_rate)} sub="反幻觉失败占比" tone={metrics.hallucination_rate > 0 ? "danger" : "ok"} />
              <Kpi label="总 Tokens" value={formatTokens(metrics.total_tokens)} sub="全部题合计" />
              <Kpi label="总成本" value={formatCost(metrics.total_cost_usd)} sub={metrics.total_cost_usd === 0 ? "mock / 未计价" : "按单价表估算"} />
            </dl>
          </Panel>

          {/* 分桶通过率卡片 */}
          <section aria-label="分桶通过率">
            <div className="mb-2 flex items-baseline justify-between gap-2">
              <h2 className="text-sm font-semibold text-fg">分桶通过率</h2>
              <span className="text-2xs text-fg-3">最差的桶标红;C 桶看陷阱题是否被过度检索拖垮</span>
            </div>
            <BucketCards metrics={metrics} />
          </section>
        </>
      ) : (
        !running && (
          <Panel>
            <EmptyState
              icon={<IconFlask size={24} />}
              title="没有可汇总的结果"
              description={
                data.status === "CANCELED"
                  ? "实验在跑出结果前就被取消了。"
                  : "服务端还没有给出 metrics_summary;可能所有题都没完成,或者服务端版本还没更新到阶段二。"
              }
              actions={
                <Button onClick={reload}>
                  <IconRefresh size={14} />
                  刷新看看
                </Button>
              }
            />
          </Panel>
        )
      )}

      {/* 评测发现的问题与异常日志 */}
      {(() => {
        const issueRuns = runs.filter((r) => r.status !== "PASS");
        if (issueRuns.length === 0) return null;
        const categoryCounts = new Map<string, number>();
        for (const r of issueRuns) {
          const reason = r.failure_reason || "";
          const cat =
            r.status === "TIMEOUT"
              ? "单题超时"
              : reason.includes("步数")
                ? "步数超限 / 过度检索"
                : reason.includes("过度检索") || reason.includes("多余工具")
                  ? "陷阱桶越界调工具"
                  : reason.includes("无证据引用") || reason.includes("幻觉")
                    ? "引用幻觉 / 证据未对齐"
                    : r.status === "ERROR"
                      ? "调用异常"
                      : "其他未通过";
          categoryCounts.set(cat, (categoryCounts.get(cat) ?? 0) + 1);
        }
        return (
          <Panel className="overflow-hidden border-danger/25">
            <div className="flex flex-wrap items-center gap-2 border-b border-line bg-danger-soft/40 px-4 py-2.5">
              <IconTriangleAlert size={15} className="shrink-0 text-danger-fg" />
              <h2 className="text-sm font-semibold text-fg">评测发现的问题日志</h2>
              <span className="rounded-sm bg-danger-soft px-1.5 py-0.5 font-mono text-2xs font-medium text-danger-fg tabular-nums">
                {issueRuns.length} 条异常
              </span>
              <div className="ml-auto flex flex-wrap items-center gap-1.5">
                {Array.from(categoryCounts.entries()).map(([cat, cnt]) => (
                  <span
                    key={cat}
                    className="rounded-sm border border-line bg-surface px-2 py-0.5 text-2xs text-fg-2 tabular-nums"
                  >
                    {cat} ×{cnt}
                  </span>
                ))}
              </div>
            </div>
            <div className="divide-y divide-line">
              {issueRuns.map((run, idx) => (
                <div key={run.id} className="flex flex-wrap items-start gap-3 px-4 py-2.5 text-xs">
                  <span className="mt-0.5 shrink-0 font-mono text-2xs text-fg-3 tabular-nums">
                    #{idx + 1}
                  </span>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <EvalStatusBadge status={run.status} />
                      <BucketBadge bucket={run.bucket} />
                      <span className="truncate font-medium text-fg" title={run.input}>
                        {run.input}
                      </span>
                    </div>
                    <p className="text-fg-2">
                      <span className="font-medium text-danger-fg">异常日志：</span>
                      {run.failure_reason || (run.status === "TIMEOUT" ? "单题执行超时" : "评测未通过")}
                    </p>
                    {run.actual_tools && run.actual_tools.length > 0 && (
                      <p className="font-mono text-2xs text-fg-3">
                        实际调用链 ({run.actual_tools.length} 步)：{run.actual_tools.join(" → ")}
                      </p>
                    )}
                  </div>
                  {run.trace_id && (
                    <Link
                      to={withSearch(`/traces/${run.trace_id}`, location.search)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-sm border border-line bg-surface px-2 py-1 text-2xs font-medium text-accent hover:border-accent"
                    >
                      查看轨迹
                      <IconArrowUpRight size={11} />
                    </Link>
                  )}
                </div>
              ))}
            </div>
          </Panel>
        );
      })()}

      {/* 逐题结果 */}
      <Panel className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2">
          <h2 className="text-sm font-semibold text-fg">逐题结果</h2>
          <span className="text-2xs text-fg-3 tabular-nums">
            {hasFilter ? `${visibleRuns.length} / ${runs.length} 条` : `${runs.length} 条`}
          </span>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap items-center gap-1 rounded-md border border-line bg-surface p-0.5">
              {STATUS_FILTERS.map((option) => {
                const active = statusFilter === option.value;
                const count = option.value ? runs.filter((run) => run.status === option.value).length : runs.length;
                return (
                  <button
                    key={option.value || "all"}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setStatusFilter(option.value)}
                    className={cn(
                      "h-6 rounded-sm px-2 text-xs font-medium whitespace-nowrap transition-colors duration-150 motion-reduce:transition-none",
                      active ? "bg-surface-3 text-fg" : "text-fg-2 hover:text-fg",
                    )}
                  >
                    {option.label}
                    <span className="ml-1 font-mono text-2xs text-fg-3 tabular-nums">{count}</span>
                  </button>
                );
              })}
            </div>
            {bucketOptions.length > 1 && (
              <select
                aria-label="按分桶筛选"
                value={bucketFilter}
                onChange={(event) => setBucketFilter(event.target.value)}
                className={cn(controlClass, "w-auto appearance-none pr-8")}
              >
                <option value="">全部分桶</option>
                {bucketOptions.map((bucket) => (
                  <option key={bucket} value={bucket}>
                    {bucketLabel(bucket)}
                  </option>
                ))}
              </select>
            )}
            <input
              type="text"
              aria-label="搜索题目"
              value={queryInput}
              onChange={(event) => setQueryInput(event.target.value)}
              placeholder="搜索题目"
              className={cn(controlClass, "w-44")}
            />
          </div>
        </div>

        {runs.length === 0 ? (
          <EmptyState
            icon={<IconFlask size={24} />}
            title={running ? "还没有题目跑完" : "没有逐题结果"}
            description={running ? "第一批结果出来后会自动出现,不用手动刷新。" : "这个实验没有留下任何逐题记录。"}
            actions={
              running ? undefined : (
                <Button onClick={reload}>
                  <IconRefresh size={14} />
                  刷新
                </Button>
              )
            }
          />
        ) : visibleRuns.length === 0 ? (
          <EmptyState
            icon={<IconFlask size={24} />}
            title="没有符合条件的结果"
            description="换个状态、分桶或关键词。"
            actions={
              <Button
                variant="primary"
                onClick={() => {
                  setStatusFilter("");
                  setBucketFilter("");
                  setQueryInput("");
                }}
              >
                清除筛选
              </Button>
            }
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[960px] table-fixed text-sm">
                <colgroup>
                  {COLS.map((width, index) =>
                    width ? <col key={index} style={{ width }} /> : <col key={index} />,
                  )}
                </colgroup>
                <thead>
                  <tr className="border-b border-line bg-surface-2/60">
                    <th scope="col" className={`${TH} text-center`}>#</th>
                    <th scope="col" className={TH}>桶</th>
                    <th scope="col" className={TH}>题目</th>
                    <th scope="col" className={TH}>状态</th>
                    <th scope="col" className={`${TH} text-right`}>得分</th>
                    <th scope="col" className={`${TH} text-right`}>步数</th>
                    <th scope="col" className={`${TH} text-right`}>延迟</th>
                    <th scope="col" className={`${TH} text-right`}>成本</th>
                    <th scope="col" className={`${TH} text-right`}>轨迹</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRuns.map((run, index) => {
                    const expanded = expandedId === run.id;
                    return (
                      <Fragment key={run.id}>
                        <tr
                          onClick={() => setExpandedId(expanded ? null : run.id)}
                          className={cn(
                            "cursor-pointer border-b border-line transition-colors duration-100 hover:bg-surface-2 focus-within:bg-accent-soft motion-reduce:transition-none",
                            expanded && "bg-surface-2",
                          )}
                        >
                          <td className={`${TD} text-center font-mono text-xs text-fg-3 tabular-nums`}>{index + 1}</td>
                          <td className={TD} title={bucketLabel(run.bucket)}>
                            <BucketBadge bucket={run.bucket} />
                          </td>
                          <td className={`${TD}`}>
                            <span className="flex items-start gap-2">
                              <IconChevronRight size={12} className={cn("mt-1 shrink-0 text-fg-3 transition-transform duration-150 motion-reduce:transition-none", expanded && "rotate-90")} />
                              <span className="min-w-0 truncate text-fg" title={run.input}>{run.input}</span>
                            </span>
                          </td>
                          <td className={TD}>
                            <EvalStatusBadge status={run.status} compact />
                          </td>
                          <td className={`${NUM} ${run.status === "PASS" ? "text-ok" : run.status === "FAIL" ? "text-danger-fg" : ""}`}>{formatScore(run.score)}</td>
                          <td className={`${NUM}`}>{run.actual_tools.length}</td>
                          <td className={NUM}>{formatDuration(run.latency_ms)}</td>
                          <td className={cn(NUM, run.cost_usd === 0 && "text-fg-3")}>{formatCost(run.cost_usd)}</td>
                          <td className={`${TD} text-right`}>
                            {run.trace_id ? (
                              <Link
                                to={withSearch(`/traces/${run.trace_id}`, location.search)}
                                onClick={(event) => event.stopPropagation()}
                                className="inline-flex items-center gap-0.5 text-xs text-accent hover:underline"
                                title="在新页面查看这条题的执行轨迹"
                              >
                                查看执行轨迹
                                <IconArrowUpRight size={12} />
                              </Link>
                            ) : (
                              <span className="text-xs text-fg-3" title="这题没有关联的追踪(可能是请求异常或超时前未建立)">-</span>
                            )}
                          </td>
                        </tr>
                        {expanded && (
                          <tr className="border-b border-line bg-surface-2/60">
                            <td colSpan={9} className="px-4 py-3">
                              <RunDetail run={run} />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Panel>

      <ExperimentCreateDialog
        open={rerunOpen}
        onClose={() => setRerunOpen(false)}
        datasets={datasets}
        defaultDatasetId={data.dataset_id}
        cloneFrom={data}
        onCreated={(experiment) => {
          setRerunOpen(false);
          navigate(withSearch(`/experiments/${experiment.id}`, location.search));
        }}
      />

      <ConfirmDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={confirmDelete}
        busy={deleting}
        error={deleteError}
        title="删除这个实验?"
        confirmLabel="确认删除"
        message={
          <>
            「{data.name}」和它的 {runs.length} 条逐题结果会被删除,无法恢复;实验产生的追踪会保留。
          </>
        }
      />
    </div>
  );
}

/* ───────────────────────── 子组件 ───────────────────────── */

function Kpi({ label, value, sub, tone }: { label: string; value: string; sub: string; tone?: "ok" | "danger" }) {
  return (
    <div className="min-w-0 bg-surface px-3 py-3">
      <dt className="text-2xs font-medium text-fg-3">{label}</dt>
      <dd className={cn("mt-1 truncate font-mono text-kpi font-semibold tabular-nums", tone === "ok" ? "text-ok" : tone === "danger" ? "text-danger-fg" : "text-fg")} title={value}>
        {value}
      </dd>
      <dd className="mt-0.5 truncate text-2xs text-fg-3">{sub}</dd>
    </div>
  );
}

/** 分桶通过率卡片:最差桶红色高亮 */
function BucketCards({ metrics }: { metrics: MetricsSummary }) {
  const worst = worstBucket(metrics);
  const buckets = sortBuckets(Object.keys(metrics.by_bucket ?? {}));
  if (buckets.length === 0) return null;
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {buckets.map((bucket) => {
        const row: BucketMetrics = metrics.by_bucket[bucket] ?? {
          total: 0,
          passed: 0,
          pass_rate: 0,
          avg_steps: 0,
          tool_accuracy: 0,
          hallucination_rate: 0,
          avg_latency_ms: 0,
        };
        const isWorst = bucket === worst && buckets.length > 1;
        return (
          <div
            key={bucket}
            data-worst={isWorst ? "true" : undefined}
            className={cn(
              "rounded-lg border bg-surface px-4 py-3 shadow-panel",
              isWorst ? "border-danger/60 bg-danger-soft/40" : "border-line",
            )}
          >
            <div className="flex items-center gap-2">
              <BucketBadge bucket={bucket} />
              <span className="truncate text-xs font-medium text-fg" title={bucketLabel(bucket)}>{bucketLabel(bucket)}</span>
              {isWorst && (
                <span className="ml-auto inline-flex items-center gap-1 text-2xs font-medium text-danger-fg">
                  <IconTriangleAlert size={12} />
                  最差桶
                </span>
              )}
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className={cn("font-mono text-kpi font-semibold tabular-nums", isWorst ? "text-danger-fg" : "text-fg")}>
                {formatPercent(row.pass_rate)}
              </span>
              <span className="text-xs text-fg-3 tabular-nums">
                {row.passed} / {row.total} 题
              </span>
            </div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-3">
              <div
                className={cn("h-full rounded-full", isWorst ? "bg-danger" : "bg-accent")}
                style={{ width: `${Math.max(ratio(row.pass_rate) * 100, row.total > 0 ? 2 : 0)}%` }}
              />
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 text-2xs">
              <Stat label="平均步数" value={row.avg_steps.toFixed(1)} />
              <Stat label="平均延迟" value={formatDuration(row.avg_latency_ms)} />
              <Stat label="工具准确率" value={formatPercent(row.tool_accuracy)} />
              <Stat label="幻觉率" value={formatPercent(row.hallucination_rate)} tone={row.hallucination_rate > 0 ? "danger" : undefined} />
            </dl>
          </div>
        );
      })}
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: "danger" }) {
  return (
    <div className="flex items-baseline justify-between gap-2 border-b border-line/70 py-0.5 last:border-b-0">
      <dt className="text-fg-3">{label}</dt>
      <dd className={cn("font-mono text-fg-2 tabular-nums", tone === "danger" && "text-danger-fg")}>{value}</dd>
    </div>
  );
}

/** 展开行:题目全文、实际工具、失败原因、各评分器理由与明细、最终输出 */
function RunDetail({ run }: { run: ExperimentRunOut }) {
  const evaluators = Object.entries(run.eval_details ?? {});
  return (
    <div className="grid gap-4 text-sm lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
      <div className="space-y-3">
        <div>
          <h3 className="text-2xs font-medium text-fg-3">题目</h3>
          <p className="mt-1 max-h-40 overflow-auto text-sm leading-6 break-words whitespace-pre-wrap text-fg">{run.input}</p>
        </div>
        <div>
          <h3 className="text-2xs font-medium text-fg-3">实际调用的工具(按时间)</h3>
          {run.actual_tools.length === 0 ? (
            <p className="mt-1 text-xs text-fg-3">没有调用任何工具</p>
          ) : (
            <span className="mt-1 flex flex-wrap gap-1">
              {run.actual_tools.map((tool, index) => (
                <span key={`${tool}-${index}`} className="rounded-sm bg-type-tool-soft px-1.5 py-0.5 font-mono text-2xs text-type-tool-fg">
                  {tool}
                </span>
              ))}
            </span>
          )}
        </div>
        {run.failure_reason && (
          <div className="rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger-fg">
            <span className="font-semibold">失败原因:</span>
            <span className="text-fg-2">{run.failure_reason}</span>
          </div>
        )}
        {run.status === "TIMEOUT" && !run.failure_reason && (
          <div className="flex items-center gap-1.5 rounded-md border border-warn/30 bg-warn-soft px-3 py-2 text-xs text-warn">
            <IconClock size={13} />
            这题超时了,评分器可能没来得及运行。
          </div>
        )}
        {run.status === "ERROR" && !run.failure_reason && (
          <div className="flex items-center gap-1.5 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger-fg">
            <IconCircleAlert size={13} />
            请求被测目标时出错,这题没有拿到结果。
          </div>
        )}
        <div>
          <h3 className="text-2xs font-medium text-fg-3">最终输出</h3>
          <div className="mt-1 rounded-md border border-line bg-surface-2 px-3 py-2 text-fg-2">
            {run.actual_output ? <ExpandableText text={run.actual_output} className="text-xs leading-5" /> : <p className="text-xs text-fg-3">没有记录最终输出</p>}
          </div>
        </div>
      </div>

      <div>
        <h3 className="text-2xs font-medium text-fg-3">评分器判分</h3>
        {evaluators.length === 0 ? (
          <p className="mt-1 text-xs text-fg-3">没有评分器结果。</p>
        ) : (
          <ul className="mt-1.5 space-y-2">
            {evaluators.map(([name, detail]) => (
              <li key={name} className="rounded-md border border-line bg-surface">
                <div className="flex flex-wrap items-center gap-2 px-3 py-2">
                  <span className="rounded-sm bg-surface-3 px-1.5 py-0.5 font-mono text-2xs text-fg-2">{name}</span>
                  <span className="font-mono text-xs font-semibold text-fg">{name}</span>
                  <EvalStatusBadge status={detail.passed ? "PASS" : "FAIL"} compact />
                  <span className="ml-auto font-mono text-xs text-fg-3 tabular-nums">得分 {formatScore(detail.score)}</span>
                </div>
                <p className="border-t border-line px-3 py-2 text-xs leading-5 break-words text-fg-2">{detail.reason}</p>
                {detail.details && Object.keys(detail.details).length > 0 && (
                  <div className="border-t border-line p-2">
                    <JsonView value={detail.details} maxHeight={160} className="bg-surface-2" />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-2xs text-fg-3">
          总分 {formatScore(run.score)} = 各评分器得分的均值;{run.latency_ms !== null ? <>耗时 {formatDuration(run.latency_ms)}</> : null}
          {run.total_tokens > 0 && <> · {formatTokens(run.total_tokens)} tokens</>}
          {run.cost_usd > 0 && <> · {formatCost(run.cost_usd)}</>}
        </p>
      </div>
    </div>
  );
}

/** Target 一行摘要:不展示 Cookie / api_key */
function describeTarget(type: string | undefined, profile: string | undefined, url: string | undefined, model: string | undefined): string {
  if (type === "mock") return `mock · ${profile ?? "good"}`;
  if (type === "http") return `http · ${url ?? "-"}`;
  if (type === "openai") return `openai · ${model ?? "-"}`;
  return type ?? "-";
}
