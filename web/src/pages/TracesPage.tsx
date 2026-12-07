/** 追踪列表页:筛选(项目 / 状态 / 关键词)+ 七列表格 + 分页。1280 宽下七列全部可见。 */

import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { getProjects, listTraces } from "../api";
import type { ProjectOut, TraceOut } from "../types";
import { cn } from "../lib/cn";
import { formatCost, formatDuration, formatTokens, shortId } from "../lib/format";
import { useNow } from "../lib/hooks";
import { StatusBadge } from "../components/Badge";
import { IconChevronDown, IconChevronLeft, IconChevronRight, IconInbox, IconRefresh, IconSearch, IconSearchX, IconX } from "../components/icons";
import { EmptyState, ErrorState, ListSkeleton, LoadingBar } from "../components/States";
import { TimeCell } from "../components/TimeCell";
import { Button, CopyButton, Panel } from "../components/ui";
import { withSearch } from "../components/Layout";

const LIMIT = 50;

const STATUS_OPTIONS = [
  { value: "", label: "全部" },
  { value: "SUCCESS", label: "成功" },
  { value: "ERROR", label: "出错" },
  { value: "TIMEOUT", label: "超时" },
];

/** 列宽(px):时间 / 问题(自适应) / 状态 / 延迟 / Tokens / 成本 / Span 数 */
const COLS = [132, undefined, 76, 92, 96, 112, 80];

const SETUP_STEPS: Array<{ label: string; command: string }> = [
  { label: "安装 SDK", command: "pip install -e ./sdk" },
  { label: "启动服务端", command: "python -m uvicorn server.app.main:app --port 8000" },
  { label: "跑一次模拟 Agent", command: "python test_mock_agent.py" },
];

const NUM_CELL = "px-3 text-right font-mono text-fg-2 tabular-nums";
const TH = "h-9 px-3 text-left text-2xs font-medium text-fg-3 whitespace-nowrap";

export default function TracesPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const now = useNow();

  // 筛选条件
  const [projects, setProjects] = useState<ProjectOut[]>([]);
  const [projectId, setProjectId] = useState("");
  const [status, setStatus] = useState("");
  const [queryInput, setQueryInput] = useState(""); // 输入框里的值
  const [query, setQuery] = useState(""); // 实际生效的关键词
  const [offset, setOffset] = useState(0);

  // 列表数据
  const [items, setItems] = useState<TraceOut[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [settled, setSettled] = useState(false); // 第一次请求结束过(决定用骨架屏还是细进度条)
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  // 项目下拉只拉一次;失败不打断列表
  useEffect(() => {
    getProjects()
      .then(setProjects)
      .catch(() => setProjects([]));
  }, []);

  // 关键词输入后停顿 300ms 自动生效(回车则立即生效)
  useEffect(() => {
    const next = queryInput.trim();
    if (next === query) return;
    const timer = window.setTimeout(() => {
      setQuery(next);
      setOffset(0);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [queryInput, query]);

  // 列表随筛选条件 / 分页 / 手动刷新变化重新加载
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    listTraces({
      projectId: projectId || undefined,
      status: status || undefined,
      q: query || undefined,
      limit: LIMIT,
      offset,
    })
      .then((data) => {
        if (!alive) return;
        setItems(data.items);
        setTotal(data.total);
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!alive) return;
        setLoading(false);
        setSettled(true);
      });
    return () => {
      alive = false;
    };
  }, [projectId, status, query, offset, tick]);

  useEffect(() => {
    document.title = "追踪列表 · AgentLens";
  }, []);

  const hasFilter = Boolean(projectId || status || query);
  const showSkeleton = loading && !settled;
  const reloading = loading && settled;

  const reload = () => setTick((value) => value + 1);
  const clearFilters = () => {
    setProjectId("");
    setStatus("");
    setQueryInput("");
    setQuery("");
    setOffset(0);
  };
  const openTrace = (trace: TraceOut) =>
    navigate(withSearch(`/traces/${trace.id}`, location.search));

  const page = Math.floor(offset / LIMIT) + 1;
  const pages = Math.max(1, Math.ceil(total / LIMIT));

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-fg">追踪列表</h1>
          <p className="mt-0.5 text-xs text-fg-3 tabular-nums">
            {error ? "列表暂时不可用" : `共 ${total} 条追踪`}
          </p>
        </div>
        <Button onClick={reload} disabled={loading}>
          <IconRefresh
            size={14}
            className={cn(reloading && "animate-spin motion-reduce:animate-none")}
          />
          刷新
        </Button>
      </div>

      {/* 筛选区 */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative">
          <select
            aria-label="按项目筛选"
            value={projectId}
            onChange={(e) => {
              setProjectId(e.target.value);
              setOffset(0);
            }}
            className="h-8 max-w-56 appearance-none rounded-md border border-line bg-surface pr-8 pl-2.5 text-sm text-fg transition-colors hover:border-line-strong focus:border-accent focus:ring-2 focus:ring-accent/25 focus:outline-none motion-reduce:transition-none"
          >
            <option value="">全部项目</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}({project.trace_count})
              </option>
            ))}
          </select>
          <IconChevronDown
            size={14}
            className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-fg-3"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1 rounded-md border border-line bg-surface p-0.5">
          {STATUS_OPTIONS.map((option) => {
            const active = status === option.value;
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setStatus(option.value);
                  setOffset(0);
                }}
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

        <div className="relative min-w-[220px] max-w-md flex-1">
          <IconSearch
            size={14}
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-fg-3"
          />
          <input
            type="text"
            aria-label="搜索追踪"
            value={queryInput}
            onChange={(e) => setQueryInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                setQuery(queryInput.trim());
                setOffset(0);
              }
            }}
            placeholder="搜索问题、输出或追踪 ID"
            className="h-8 w-full rounded-md border border-line bg-surface pr-8 pl-8 text-sm text-fg transition-colors placeholder:text-fg-3 hover:border-line-strong focus:border-accent focus:ring-2 focus:ring-accent/25 focus:outline-none motion-reduce:transition-none"
          />
          {queryInput && (
            <button
              type="button"
              aria-label="清空搜索"
              onClick={() => setQueryInput("")}
              className="absolute top-1/2 right-1.5 flex size-6 -translate-y-1/2 items-center justify-center rounded-sm text-fg-3 transition-colors hover:bg-surface-3 hover:text-fg motion-reduce:transition-none"
            >
              <IconX size={12} />
            </button>
          )}
        </div>

        {hasFilter && (
          <Button variant="ghost" onClick={clearFilters}>
            清除筛选
          </Button>
        )}
      </div>

      {/* 表格与状态 */}
      <Panel className="overflow-hidden">
        {reloading && <LoadingBar />}

        {showSkeleton ? (
          <ListSkeleton />
        ) : error ? (
          <ErrorState
            title="列表加载失败"
            message={error}
            hint="服务端默认在 http://127.0.0.1:8000;如果换了端口,开发时用 AGENTLENS_API 指过去。"
            onRetry={reload}
          />
        ) : items.length === 0 ? (
          hasFilter ? (
            <EmptyState
              icon={<IconSearchX size={24} />}
              title="没有符合条件的追踪"
              description="换个关键词,或者放宽项目、状态的筛选。"
              actions={
                <Button variant="primary" onClick={clearFilters}>
                  清除筛选
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={<IconInbox size={24} />}
              title="还没有追踪数据"
              description="接入 SDK 后,Agent 每次运行都会上报一条追踪。照下面三步打一条试试:"
              actions={
                <Button variant="primary" onClick={reload}>
                  <IconRefresh size={14} />
                  我已经打点了,刷新看看
                </Button>
              }
            >
              <ol className="mt-5 w-full max-w-2xl space-y-1.5 text-left">
                {SETUP_STEPS.map((step, index) => (
                  <li
                    key={step.command}
                    className="flex items-center gap-3 rounded-md border border-line bg-surface-2 px-3 py-1.5"
                  >
                    <span className="font-mono text-2xs text-fg-3 tabular-nums">{index + 1}</span>
                    <span className="w-24 shrink-0 text-xs text-fg-2">{step.label}</span>
                    <code className="min-w-0 flex-1 truncate text-xs text-fg" title={step.command}>
                      {step.command}
                    </code>
                    <CopyButton value={step.command} label="复制命令" size="sm" />
                  </li>
                ))}
              </ol>
            </EmptyState>
          )
        ) : (
          <>
            <p className="border-b border-line px-3 py-1.5 text-2xs text-fg-3 lg:hidden">
              列比较多,左右滑动可以看完整的一行
            </p>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] table-fixed text-sm">
                <colgroup>
                  {COLS.map((width, index) =>
                    width ? <col key={index} style={{ width }} /> : <col key={index} />,
                  )}
                </colgroup>
                <thead>
                  <tr className="border-b border-line bg-surface-2/60">
                    <th scope="col" className={TH}>
                      时间
                    </th>
                    <th scope="col" className={TH}>
                      用户问题
                    </th>
                    <th scope="col" className={TH}>
                      状态
                    </th>
                    <th scope="col" className={cn(TH, "text-right")}>
                      延迟
                    </th>
                    <th scope="col" className={cn(TH, "text-right")}>
                      Tokens
                    </th>
                    <th scope="col" className={cn(TH, "text-right")}>
                      成本
                    </th>
                    <th scope="col" className={cn(TH, "text-right")}>
                      Span 数
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((trace) => (
                    <tr
                      key={trace.id}
                      onClick={(e) => {
                        // 点在链接上(含 Ctrl / 中键)交给浏览器处理,其余区域整行可点
                        if ((e.target as HTMLElement).closest("a")) return;
                        openTrace(trace);
                      }}
                      className="group relative border-b border-line transition-colors duration-100 last:border-b-0 hover:bg-surface-2 focus-within:bg-accent-soft focus-within:ring-2 focus-within:ring-inset focus-within:ring-accent motion-reduce:transition-none"
                    >
                      <td className={cn("px-3 py-2 align-middle", "text-fg-2")}>
                        <TimeCell iso={trace.created_at} now={now} />
                      </td>
                      <td className="min-w-0 px-3 py-1.5 align-middle">
                        <Link
                          to={withSearch(`/traces/${trace.id}`, location.search)}
                          aria-label={`查看追踪:${trace.user_query ?? shortId(trace.id)}`}
                          className="block after:absolute after:inset-0 after:content-[''] focus:outline-none"
                        >
                          <span className="block truncate text-sm text-fg">
                            {trace.user_query ?? (
                              <span className="text-fg-3">没有记录用户问题</span>
                            )}
                          </span>
                          <span className="mt-0.5 block truncate font-mono text-2xs text-fg-3">
                            {trace.project_id} · {trace.session_id ?? "无会话"}
                          </span>
                        </Link>
                      </td>
                      <td className="px-3 py-2 align-middle">
                        <StatusBadge status={trace.status} />
                      </td>
                      <td className={cn(NUM_CELL, "py-2 align-middle whitespace-nowrap")}>
                        {formatDuration(trace.latency_ms)}
                      </td>
                      <td className={cn(NUM_CELL, "py-2 align-middle")}>
                        {formatTokens(trace.total_tokens)}
                      </td>
                      <td
                        className={cn(
                          NUM_CELL,
                          "py-2 align-middle",
                          trace.cost_usd === 0 && "text-fg-3",
                        )}
                      >
                        {formatCost(trace.cost_usd)}
                      </td>
                      <td className={cn(NUM_CELL, "py-2 align-middle")}>{trace.span_count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-3 py-2 text-xs text-fg-3">
              <span className="tabular-nums">
                第 {offset + 1}-{Math.min(offset + LIMIT, total)} 条,共 {total} 条
              </span>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  disabled={offset === 0 || loading}
                  onClick={() => setOffset(Math.max(0, offset - LIMIT))}
                >
                  <IconChevronLeft size={12} />
                  上一页
                </Button>
                <span className="tabular-nums">
                  第 {page} / {pages} 页
                </span>
                <Button
                  size="sm"
                  disabled={offset + LIMIT >= total || loading}
                  onClick={() => setOffset(offset + LIMIT)}
                >
                  下一页
                  <IconChevronRight size={12} />
                </Button>
              </div>
            </div>
          </>
        )}
      </Panel>
    </div>
  );
}
