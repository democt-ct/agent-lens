/** 评测实验列表页:勾选两个同数据集实验做 A/B 对比;新建实验;有实验在跑时每 2 秒刷新。 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { deleteExperiment, listDatasets, listExperiments } from "../api";
import type { DatasetOut, ExperimentOut, ExperimentStatus } from "../types";
import { cn } from "../lib/cn";
import { formatPercent, formatSignedPercent, formatTime } from "../lib/format";
import { EXPERIMENT_STATUS_LABEL } from "../lib/eval";
import { findComparePeer, getBaselineMap, setDatasetBaseline, type BaselineMap } from "../lib/baselines";
import { useInterval } from "../lib/hooks";
import { ExperimentStatusBadge } from "../components/Badge";
import ExperimentCreateDialog from "../components/ExperimentCreateDialog";
import { IconColumns, IconFlag, IconFlask, IconPlay, IconPlus, IconRefresh, IconTrash } from "../components/icons";
import { withSearch } from "../components/Layout";
import { ConfirmDialog } from "../components/Modal";
import { EmptyState, ErrorState, LoadingBar, TableSkeleton } from "../components/States";
import { Button, Panel, Progress } from "../components/ui";

/** 列宽(px):勾选 / 实验(自适应)/ 数据集 / 状态 / 进度 / 通过率 / 创建时间 / 操作 */
const COLS: Array<number | undefined> = [40, undefined, 144, 88, 128, 136, 152, 144];
const TH = "h-9 px-3 text-left text-2xs font-medium text-fg-3 whitespace-nowrap";
const TD = "px-3 py-2.5 align-middle";

const STATUS_FILTERS: Array<{ value: "" | ExperimentStatus; label: string }> = [
  { value: "", label: "全部" },
  { value: "RUNNING", label: "运行中" },
  { value: "COMPLETED", label: "已完成" },
  { value: "FAILED", label: "失败" },
  { value: "CANCELED", label: "已取消" },
];

export default function ExperimentsPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const paramDataset = searchParams.get("dataset_id") ?? "";

  const [experiments, setExperiments] = useState<ExperimentOut[]>([]);
  const [datasets, setDatasets] = useState<DatasetOut[] | null>(null);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [reloading, setReloading] = useState(false);
  const [datasetFilter, setDatasetFilter] = useState(paramDataset);
  const [statusFilter, setStatusFilter] = useState<"" | ExperimentStatus>("");
  /** 按勾选顺序保存,前两个就是 A / B */
  const [selected, setSelected] = useState<string[]>([]);
  const [createOpen, setCreateOpen] = useState(searchParams.get("new") === "1");
  const [cloneFrom, setCloneFrom] = useState<ExperimentOut | null>(null);
  const [baselines, setBaselines] = useState<BaselineMap>(() => getBaselineMap());
  const [pendingDelete, setPendingDelete] = useState<ExperimentOut | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    document.title = "评测实验 · AgentLens";
  }, []);

  // 数据集下拉只拉一次
  useEffect(() => {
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
  }, []);

  const reload = useCallback(() => setTick((value) => value + 1), []);

  useEffect(() => {
    let alive = true;
    setReloading(tick > 0);
    listExperiments({ datasetId: datasetFilter || undefined })
      .then((list) => {
        if (!alive) return;
        setExperiments(list);
        setPhase("ready");
        setError(null);
        // 列表刷新后,被删掉的实验从勾选里移除
        setSelected((current) => current.filter((id) => list.some((row) => row.id === id)));
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setError(e instanceof Error ? e.message : String(e));
        setPhase("error");
      })
      .finally(() => {
        if (alive) setReloading(false);
      });
    return () => {
      alive = false;
    };
  }, [tick, datasetFilter]);

  // 有实验在跑:每 2 秒刷一次列表(进度条会动)
  const anyRunning = experiments.some((row) => row.status === "RUNNING");
  useInterval(reload, anyRunning ? 2000 : null);

  const datasetName = useMemo(() => {
    const map = new Map((datasets ?? []).map((row) => [row.id, row.name]));
    return (id: string) => map.get(id) ?? id;
  }, [datasets]);

  const visible = statusFilter ? experiments.filter((row) => row.status === statusFilter) : experiments;
  const firstSelected = experiments.find((row) => row.id === selected[0]) ?? null;
  const compareReady = selected.length >= 2 && selected[0] !== selected[1];

  const toggleSelected = (row: ExperimentOut) => {
    setSelected((current) => {
      if (current.includes(row.id)) return current.filter((id) => id !== row.id);
      if (current.length >= 2) return current;
      return [...current, row.id];
    });
  };

  /** 只能勾同数据集的实验;已选两个后其余都不可勾 */
  const selectable = (row: ExperimentOut): { ok: boolean; reason?: string } => {
    if (selected.includes(row.id)) return { ok: true };
    if (selected.length >= 2) return { ok: false, reason: "最多选两个;先取消一个再选" };
    if (firstSelected && firstSelected.dataset_id !== row.dataset_id) {
      return { ok: false, reason: "只能对比同一个数据集下的两个实验" };
    }
    return { ok: true };
  };

  const goCompare = () => {
    if (!compareReady) return;
    navigate(withSearch(`/experiments/compare?a=${selected[0]}&b=${selected[1]}`, location.search));
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteExperiment(pendingDelete.id);
      setPendingDelete(null);
      reload();
    } catch (e) {
      setDeleteError(e instanceof Error ? e.message : String(e));
    } finally {
      setDeleting(false);
    }
  };

  const onFilterDataset = (value: string) => {
    setDatasetFilter(value);
    setSelected([]);
    const next = new URLSearchParams(searchParams);
    if (value) next.set("dataset_id", value);
    else next.delete("dataset_id");
    next.delete("new");
    setSearchParams(next, { replace: true });
  };

  const closeCreate = () => {
    setCreateOpen(false);
    setCloneFrom(null);
    if (searchParams.get("new") === "1") {
      const next = new URLSearchParams(searchParams);
      next.delete("new");
      setSearchParams(next, { replace: true });
    }
  };

  const toggleBaseline = (row: ExperimentOut) => {
    const isBase = baselines[row.dataset_id] === row.id;
    setBaselines(setDatasetBaseline(row.dataset_id, isBase ? null : row.id));
  };

  /** 数据集演进趋势:当前筛选的数据集(或未筛选时实验最多的数据集),至少 2 轮有结果时展示 */
  const trendInfo = useMemo(() => {
    const withMetrics = experiments.filter((row) => row.metrics_summary && row.metrics_summary.total > 0);
    if (withMetrics.length < 2) return null;
    let targetDatasetId = datasetFilter;
    if (!targetDatasetId) {
      const counts = new Map<string, number>();
      for (const row of withMetrics) counts.set(row.dataset_id, (counts.get(row.dataset_id) ?? 0) + 1);
      let bestId = "";
      let bestCount = 0;
      for (const [id, count] of counts) {
        if (count > bestCount) {
          bestId = id;
          bestCount = count;
        }
      }
      targetDatasetId = bestId;
    }
    const series = withMetrics
      .filter((row) => row.dataset_id === targetDatasetId)
      .sort((a, b) => (Date.parse(a.created_at) || 0) - (Date.parse(b.created_at) || 0))
      .slice(-10);
    if (series.length < 2) return null;
    const baseId = baselines[targetDatasetId];
    const baseExp = series.find((row) => row.id === baseId) ?? series[0];
    const latestExp = series[series.length - 1];
    const deltaPass =
      (latestExp.metrics_summary?.pass_rate ?? 0) - (baseExp.metrics_summary?.pass_rate ?? 0);
    return { datasetId: targetDatasetId, series, baseExp, latestExp, deltaPass, hasExplicitBase: Boolean(baseId && baseExp.id === baseId) };
  }, [experiments, datasetFilter, baselines]);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-fg">评测实验</h1>
          <p className="mt-0.5 text-xs text-fg-3 tabular-nums">
            {phase === "ready" ? `共 ${experiments.length} 个实验${anyRunning ? " · 有实验在跑,每 2 秒自动刷新" : ""}` : "用数据集跑被测 Agent,按评分器打分"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button onClick={reload} disabled={reloading}>
            <IconRefresh size={14} className={reloading ? "animate-spin motion-reduce:animate-none" : undefined} />
            刷新
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              setCloneFrom(null);
              setCreateOpen(true);
            }}
            disabled={datasets !== null && datasets.length === 0}
          >
            <IconPlus size={14} />
            新建实验
          </Button>
        </div>
      </div>

      {/* 演进趋势带:直观展示同一数据集历次迭代通过率变化与基线对比 */}
      {trendInfo && (
        <Panel className="mb-3 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-semibold text-fg">迭代趋势</span>
                <span className="rounded-sm bg-surface-3 px-1.5 py-0.5 font-mono text-2xs text-fg-2">
                  {datasetName(trendInfo.datasetId)}
                </span>
                <span className="text-fg-3">
                  最近 {trendInfo.series.length} 轮 · 最新
                  <span className="mx-1 font-mono font-semibold text-fg tabular-nums">
                    {formatPercent(trendInfo.latestExp.metrics_summary?.pass_rate ?? 0)}
                  </span>
                  {trendInfo.latestExp.id !== trendInfo.baseExp.id && (
                    <span
                      className={cn(
                        "font-mono font-medium tabular-nums",
                        trendInfo.deltaPass > 0.0005 ? "text-ok" : trendInfo.deltaPass < -0.0005 ? "text-danger-fg" : "text-fg-3",
                      )}
                    >
                      ({formatSignedPercent(trendInfo.deltaPass)} vs {trendInfo.hasExplicitBase ? "基线" : "首轮"})
                    </span>
                  )}
                </span>
              </div>
              <p className="mt-0.5 text-2xs text-fg-3">
                点击柱条直达对应实验;点右侧旗标可将任意实验固定为该数据集基线。
              </p>
            </div>
            <div className="flex items-end gap-1.5" aria-label="历次通过率柱状趋势">
              {trendInfo.series.map((item) => {
                const rate = item.metrics_summary?.pass_rate ?? 0;
                const pct = Math.max(8, Math.round(rate * 100));
                const isBase = baselines[item.dataset_id] === item.id;
                const isLatest = item.id === trendInfo.latestExp.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => navigate(withSearch(`/experiments/${item.id}`, location.search))}
                    title={`${item.name} · 通过率 ${formatPercent(rate)}${isBase ? " (当前基线)" : ""}`}
                    className="group flex flex-col items-center gap-1 focus:outline-none"
                  >
                    <span className="flex h-10 w-5 items-end rounded-xs bg-surface-2 p-0.5 ring-1 ring-line transition-colors group-hover:ring-accent">
                      <span
                        className={cn(
                          "w-full rounded-[2px] transition-all",
                          isBase
                            ? "bg-warn"
                            : isLatest
                              ? "bg-accent"
                              : rate >= 0.8
                                ? "bg-ok/75"
                                : rate < 0.5
                                  ? "bg-danger/75"
                                  : "bg-fg-3/50",
                        )}
                        style={{ height: `${pct}%` }}
                      />
                    </span>
                    <span className="font-mono text-[10px] leading-none text-fg-3 tabular-nums">
                      {Math.round(rate * 100)}
                    </span>
                  </button>
                );
              })}
              {trendInfo.latestExp.id !== trendInfo.baseExp.id && (
                <Button
                  size="sm"
                  className="ml-2"
                  onClick={() =>
                    navigate(
                      withSearch(
                        `/experiments/compare?a=${trendInfo.baseExp.id}&b=${trendInfo.latestExp.id}`,
                        location.search,
                      ),
                    )
                  }
                >
                  <IconColumns size={13} />
                  对比最新
                </Button>
              )}
            </div>
          </div>
        </Panel>
      )}

      {/* 筛选 + A/B 对比条 */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative">
          <select
            aria-label="按数据集筛选"
            value={datasetFilter}
            onChange={(event) => onFilterDataset(event.target.value)}
            className="h-8 max-w-64 appearance-none rounded-md border border-line bg-surface pr-8 pl-2.5 text-sm text-fg transition-colors hover:border-line-strong focus:border-accent focus:ring-2 focus:ring-accent/25 focus:outline-none motion-reduce:transition-none"
          >
            <option value="">全部数据集</option>
            {(datasets ?? []).map((dataset) => (
              <option key={dataset.id} value={dataset.id}>
                {dataset.name}({dataset.item_count})
              </option>
            ))}
          </select>
          <span aria-hidden="true" className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-fg-3">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1 rounded-md border border-line bg-surface p-0.5">
          {STATUS_FILTERS.map((option) => {
            const active = statusFilter === option.value;
            return (
              <button
                key={option.value || "all"}
                type="button"
                aria-pressed={active}
                onClick={() => setStatusFilter(option.value)}
                className={cn(
                  "h-7 rounded-sm px-2.5 text-xs font-medium whitespace-nowrap transition-colors duration-150 motion-reduce:transition-none",
                  active ? "bg-surface-3 text-fg" : "text-fg-2 hover:text-fg",
                )}
              >
                {option.label}
              </button>
            );
          })}
        </div>

        <div
          role="region"
          aria-label="A/B 对比"
          className={cn(
            "ml-auto flex items-center gap-2 rounded-md border px-2.5 py-1 text-xs transition-colors duration-150 motion-reduce:transition-none",
            selected.length > 0 ? "border-accent-border bg-accent-soft" : "border-line bg-surface text-fg-3",
          )}
        >
          <IconColumns size={14} className={selected.length > 0 ? "text-accent" : undefined} />
          {selected.length === 0 ? (
            <span>勾选两个同数据集的实验即可 A/B 对比</span>
          ) : selected.length === 1 ? (
            <span>
              已选 <span className="font-medium text-fg">{experiments.find((row) => row.id === selected[0])?.name}</span>
              {firstSelected ? <> · 再选一个「{datasetName(firstSelected.dataset_id)}」下的实验</> : null}
            </span>
          ) : (
            <span className="text-fg">
              A <span className="font-medium">{experiments.find((row) => row.id === selected[0])?.name}</span>
              <span className="mx-1 text-fg-3">vs</span>
              B <span className="font-medium">{experiments.find((row) => row.id === selected[1])?.name}</span>
            </span>
          )}
          <Button size="sm" variant="primary" onClick={goCompare} disabled={!compareReady}>
            A/B 对比
          </Button>
          {selected.length > 0 && (
            <button type="button" onClick={() => setSelected([])} className="text-fg-3 hover:text-fg hover:underline">
              清空
            </button>
          )}
        </div>
      </div>

      <Panel className="overflow-hidden">
        {reloading && <LoadingBar />}
        {phase === "loading" ? (
          <TableSkeleton cols={8} label="正在加载评测实验" />
        ) : phase === "error" ? (
          <ErrorState
            title="实验列表加载失败"
            message={error ?? "加载失败。"}
            hint="评测接口属于阶段二;如果服务端还没更新到这一版,请先升级服务端。"
            onRetry={reload}
          />
        ) : experiments.length === 0 ? (
          <EmptyState
            icon={<IconFlask size={24} />}
            title="还没有评测实验"
            description="选一个数据集、配好被测目标(Mock 零成本、HTTP 接真实 Agent、OpenAI 做模型横评),点「新建实验」就能跑第一轮。"
            actions={
              <Button variant="primary" onClick={() => setCreateOpen(true)} disabled={datasets !== null && datasets.length === 0}>
                <IconPlus size={14} />
                新建实验
              </Button>
            }
          >
            {datasets !== null && datasets.length === 0 && (
              <p className="mt-3 text-xs text-fg-3">
                还没有数据集,
                <Link to={withSearch("/datasets", location.search)} className="text-accent hover:underline">
                  先去建一个
                </Link>
                。
              </p>
            )}
          </EmptyState>
        ) : visible.length === 0 ? (
          <EmptyState
            icon={<IconFlask size={24} />}
            title="没有这个状态的实验"
            description="换个状态筛选看看。"
            actions={
              <Button variant="primary" onClick={() => setStatusFilter("")}>
                查看全部
              </Button>
            }
          />
        ) : (
          <>
            <p className="border-b border-line px-3 py-1.5 text-2xs text-fg-3 xl:hidden">
              列比较多,左右滑动可以看完整的一行
            </p>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[960px] table-fixed text-sm">
                <colgroup>
                  {COLS.map((width, index) =>
                    width ? <col key={index} style={{ width }} /> : <col key={index} />,
                  )}
                </colgroup>
                <thead>
                  <tr className="border-b border-line bg-surface-2/60">
                    <th scope="col" className={`${TH} w-10 text-center`}>
                      <span className="sr-only">选择</span>
                    </th>
                    <th scope="col" className={TH}>实验</th>
                    <th scope="col" className={TH}>数据集</th>
                    <th scope="col" className={TH}>状态</th>
                    <th scope="col" className={TH}>进度</th>
                    <th scope="col" className={`${TH} text-right`}>通过率</th>
                    <th scope="col" className={TH}>创建时间</th>
                    <th scope="col" className={`${TH} text-right`}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((row) => {
                    const can = selectable(row);
                    const checked = selected.includes(row.id);
                    const metrics = row.metrics_summary;
                    const isBase = baselines[row.dataset_id] === row.id;
                    const peerInfo = findComparePeer(experiments, row, baselines);
                    const baseRow = baselines[row.dataset_id]
                      ? experiments.find((exp) => exp.id === baselines[row.dataset_id])
                      : undefined;
                    const deltaVsBase =
                      !isBase &&
                      metrics &&
                      metrics.total > 0 &&
                      baseRow?.metrics_summary &&
                      baseRow.metrics_summary.total > 0
                        ? metrics.pass_rate - baseRow.metrics_summary.pass_rate
                        : null;
                    return (
                      <tr
                        key={row.id}
                        className={cn(
                          "border-b border-line transition-colors duration-100 last:border-b-0 hover:bg-surface-2 focus-within:bg-accent-soft motion-reduce:transition-none",
                          checked && "bg-accent-soft/60",
                        )}
                      >
                        <td className={`${TD} text-center`}>
                          <input
                            type="checkbox"
                            aria-label={`选择实验 ${row.name}`}
                            checked={checked}
                            disabled={!can.ok}
                            title={can.ok ? undefined : can.reason}
                            onChange={() => toggleSelected(row)}
                            className="size-4 rounded-sm border-line-strong accent-accent align-middle"
                          />
                        </td>
                        <td className={TD}>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => navigate(withSearch(`/experiments/${row.id}`, location.search))}
                              className="min-w-0 truncate text-left font-medium text-fg outline-none hover:text-accent"
                              title={row.name}
                            >
                              {row.name}
                            </button>
                            {isBase && (
                              <span className="shrink-0 rounded-sm border border-warn/30 bg-warn-soft px-1.5 py-0.5 text-[10px] font-medium text-warn">
                                基线
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 flex items-center gap-2 text-2xs text-fg-3">
                            {row.tag && (
                              <span className="rounded-sm bg-surface-3 px-1 font-mono text-fg-2" title="版本标签">
                                {row.tag}
                              </span>
                            )}
                            <span className="font-mono">{row.config?.target?.type ?? "-"}</span>
                            {row.config?.target?.type === "mock" && row.config.target.mock_profile && (
                              <span className="font-mono">· {row.config.target.mock_profile}</span>
                            )}
                            {row.config?.target?.type === "openai" && row.config.target.model && (
                              <span className="truncate font-mono" title={row.config.target.model}>· {row.config.target.model}</span>
                            )}
                          </p>
                        </td>
                        <td className={`${TD} truncate text-xs text-fg-2`} title={datasetName(row.dataset_id)}>
                          {datasetName(row.dataset_id)}
                        </td>
                        <td className={TD}>
                          <ExperimentStatusBadge status={row.status} />
                        </td>
                        <td className={`${TD}`}>
                          {row.status === "RUNNING" ? (
                            <Progress
                              value={row.completed_count}
                              max={row.total_count}
                              label={
                                <span className="font-mono tabular-nums">
                                  {row.completed_count} / {row.total_count}
                                </span>
                              }
                            />
                          ) : (
                            <span className="font-mono text-xs text-fg-2 tabular-nums">
                              {row.completed_count} / {row.total_count}
                            </span>
                          )}
                        </td>
                        <td className={`${TD} text-right font-mono text-xs tabular-nums`}>
                          {metrics && metrics.total > 0 ? (
                            <div className="flex flex-col items-end gap-1" title={`${metrics.passed} / ${metrics.total} 题通过`}>
                              <div className="flex items-center gap-1.5">
                                {deltaVsBase !== null && (
                                  <span
                                    className={cn(
                                      "text-[11px]",
                                      deltaVsBase > 0.0005 ? "text-ok" : deltaVsBase < -0.0005 ? "text-danger-fg" : "text-fg-3",
                                    )}
                                    title={`相对基线「${baseRow?.name}」`}
                                  >
                                    {formatSignedPercent(deltaVsBase)}
                                  </span>
                                )}
                                <span className="font-medium text-fg">{formatPercent(metrics.pass_rate)}</span>
                              </div>
                              <div className="h-1.5 w-20 overflow-hidden rounded-full bg-surface-3">
                                <div
                                  className={cn(
                                    "h-full rounded-full",
                                    metrics.pass_rate >= 0.8 ? "bg-ok" : metrics.pass_rate < 0.5 ? "bg-danger" : "bg-accent",
                                  )}
                                  style={{ width: `${Math.round(metrics.pass_rate * 100)}%` }}
                                />
                              </div>
                            </div>
                          ) : (
                            <span className="text-fg-3">-</span>
                          )}
                        </td>
                        <td className={`${TD} text-xs text-fg-3`}>
                          <time dateTime={row.created_at} className="font-mono tabular-nums">
                            {formatTime(row.created_at)}
                          </time>
                        </td>
                        <td className={`${TD} text-right`}>
                          <div className="inline-flex items-center justify-end gap-0.5">
                            {peerInfo && (
                              <Button
                                variant="ghost"
                                size="sm"
                                aria-label={`对比 ${peerInfo.peer.name}`}
                                title={
                                  peerInfo.kind === "baseline"
                                    ? `一键对比基线「${peerInfo.peer.name}」`
                                    : `一键对比上一轮「${peerInfo.peer.name}」`
                                }
                                onClick={() =>
                                  navigate(
                                    withSearch(
                                      `/experiments/compare?a=${peerInfo.peer.id}&b=${row.id}`,
                                      location.search,
                                    ),
                                  )
                                }
                              >
                                <IconColumns size={14} />
                              </Button>
                            )}
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label={`复跑实验 ${row.name}`}
                              title="使用相同配置复跑实验"
                              onClick={() => {
                                setCloneFrom(row);
                                setCreateOpen(true);
                              }}
                            >
                              <IconPlay size={13} />
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label={isBase ? `取消基线 ${row.name}` : `设为基线 ${row.name}`}
                              title={isBase ? "取消基线标记" : "设为该数据集的对比基线"}
                              onClick={() => toggleBaseline(row)}
                              className={isBase ? "text-warn hover:text-warn" : undefined}
                            >
                              <IconFlag size={13} />
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label={`删除实验 ${row.name}`}
                              title="删除实验(连同逐题结果)"
                              onClick={() => {
                                setDeleteError(null);
                                setPendingDelete(row);
                              }}
                              className="text-danger-fg hover:bg-danger-soft hover:text-danger-fg"
                            >
                              <IconTrash size={14} />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="border-t border-line px-3 py-1.5 text-2xs text-fg-3">
              {EXPERIMENT_STATUS_LABEL.RUNNING}的实验会每 2 秒自动刷新;点实验名看逐题结果与 KPI。
            </p>
          </>
        )}
      </Panel>

      <ExperimentCreateDialog
        open={createOpen}
        onClose={closeCreate}
        datasets={datasets}
        defaultDatasetId={datasetFilter || undefined}
        cloneFrom={cloneFrom}
        onCreated={(experiment) => {
          closeCreate();
          navigate(withSearch(`/experiments/${experiment.id}`, location.search));
        }}
      />

      <ConfirmDialog
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        onConfirm={confirmDelete}
        busy={deleting}
        error={deleteError}
        title="删除这个实验?"
        confirmLabel="确认删除"
        message={
          <>
            「{pendingDelete?.name}」和它的逐题结果会被删除,无法恢复;实验产生的追踪会保留在追踪列表里。
            {pendingDelete?.status === "RUNNING" && (
              <span className="mt-1 block text-warn">它还在运行,删除前请先取消。</span>
            )}
          </>
        }
      />
    </div>
  );
}
