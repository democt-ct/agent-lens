/** Span 瀑布图(时间线):树形缩进 + 引导线、可折叠、自适应刻度、悬停提示与时间游标。 */

import {
  Fragment,
  useCallback,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import type { SpanOut } from "../types";
import { cn } from "../lib/cn";
import {
  estimateTextWidth,
  formatCost,
  formatDuration,
  formatElapsed,
  formatPercent,
  formatTokens,
} from "../lib/format";
import { useElementWidth } from "../lib/hooks";
import { typeBarClass, typeLabel } from "../lib/spanMeta";
import { hasStatus, timeShareByType, treeStats } from "../lib/spanSummary";
import {
  computeTicks,
  computeTimeWindow,
  flattenSpans,
  type WaterfallRow,
} from "../lib/waterfall";
import { TypeBadge } from "./Badge";
import { IconChevronRight, IconClock, IconFold, IconTriangleAlert, IconUnfold } from "./icons";
import { Button, Panel } from "./ui";

/** 每级缩进的像素;引导线画在每级折叠按钮的中心 */
const INDENT = 14;
const GUIDE_X0 = 12;

interface TipState {
  row: WaterfallRow;
  left: number;
  top?: number;
  bottom?: number;
}

/** 树形引导线:祖先还有后续兄弟时画竖线,自己这一级画一个"└"形的肘线 */
function GuideLines({ row }: { row: WaterfallRow }) {
  const lines: Array<{ left: number; top: string; width: number; height: string }> = [];
  for (let level = 0; level < row.depth - 1; level++) {
    if (!row.ancestorLast[level]) {
      lines.push({ left: GUIDE_X0 + level * INDENT, top: "0", width: 1, height: "100%" });
    }
  }
  if (row.depth > 0) {
    const x = GUIDE_X0 + (row.depth - 1) * INDENT;
    lines.push({ left: x, top: "0", width: 1, height: row.isLast ? "50%" : "100%" });
    lines.push({ left: x, top: "50%", width: INDENT, height: "1px" });
  }
  if (lines.length === 0) return null;
  return (
    <>
      {lines.map((line, index) => (
        <span
          key={index}
          aria-hidden="true"
          className={cn("pointer-events-none absolute bg-guide", line.height === "1px" && "-translate-y-px")}
          style={{
            left: line.left,
            top: line.top,
            width: line.width,
            height: line.height,
          }}
        />
      ))}
    </>
  );
}

/** 悬停提示:名称 / 类型 / 模型 / 耗时 / tokens / 成本 */
function Tip({ tip }: { tip: TipState }) {
  const { span } = tip.row;
  const rows: Array<[string, string]> = [["类型", typeLabel(span.span_type)]];
  if (span.model) rows.push(["模型", span.model]);
  rows.push(["耗时", formatDuration(span.latency_ms)]);
  if (span.prompt_tokens || span.completion_tokens) {
    rows.push(["Tokens", `输入 ${formatTokens(span.prompt_tokens)} / 输出 ${formatTokens(span.completion_tokens)}`]);
  }
  rows.push(["成本", formatCost(span.cost_usd)]);
  if (span.status !== "SUCCESS") rows.push(["状态", span.status]);

  return (
    <div
      role="tooltip"
      className="pointer-events-none absolute z-20 w-max max-w-[300px] rounded-md border border-line bg-surface p-2.5 text-xs shadow-pop"
      style={{
        left: `clamp(0.5rem, ${tip.left}px, calc(100% - 19rem))`,
        top: tip.top,
        bottom: tip.bottom,
      }}
    >
      <div className="flex items-center gap-2">
        <span className="truncate font-mono font-semibold text-fg">{span.name}</span>
        <TypeBadge type={span.span_type} />
      </div>
      <dl className="mt-1.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5">
        {rows.map(([key, value]) => (
          <Fragment key={key}>
            <dt className="text-fg-3">{key}</dt>
            <dd className="truncate font-mono text-fg-2 tabular-nums">{value}</dd>
          </Fragment>
        ))}
      </dl>
    </div>
  );
}

interface Props {
  spans: SpanOut[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

export default function Waterfall({ spans, selectedId, onSelect }: Props) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [tip, setTip] = useState<TipState | null>(null);
  const [laneRef, laneWidth] = useElementWidth<HTMLDivElement>();
  const bodyRef = useRef<HTMLDivElement>(null);
  const crossRef = useRef<HTMLDivElement>(null);
  const crossLabelRef = useRef<HTMLDivElement>(null);

  const timeWindow = useMemo(() => computeTimeWindow(spans), [spans]);
  const rows = useMemo(
    () => flattenSpans(spans, (id) => collapsed.has(id), timeWindow),
    [spans, collapsed, timeWindow],
  );
  const ticks = useMemo(() => computeTicks(timeWindow.total, laneWidth), [timeWindow, laneWidth]);
  const typeShare = useMemo(() => timeShareByType(spans), [spans]);
  const totalCount = useMemo(() => treeStats(spans).count, [spans]);
  const branchIds = useMemo(() => {
    const ids: string[] = [];
    const visit = (list: SpanOut[]) => {
      for (const span of list) {
        if (span.children.length) ids.push(span.id);
        visit(span.children);
      }
    };
    visit(spans);
    return ids;
  }, [spans]);
  const showError = useMemo(() => hasStatus(spans, "ERROR"), [spans]);
  const showTimeout = useMemo(() => hasStatus(spans, "TIMEOUT"), [spans]);

  const anyCollapsed = collapsed.size > 0;
  const thinLabels = ticks.length > 1 && laneWidth / (ticks.length - 1) < 52;
  const tabStopId =
    selectedId && rows.some((row) => row.span.id === selectedId)
      ? selectedId
      : (rows[0]?.span.id ?? null);

  const toggleCollapse = useCallback((id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const focusRow = useCallback((id: string) => {
    window.requestAnimationFrame(() => {
      const selector = `[data-span-id="${CSS.escape(id)}"]`;
      bodyRef.current?.querySelector<HTMLElement>(selector)?.focus();
    });
  }, []);

  const toggleAll = () => setCollapsed(anyCollapsed ? new Set<string>() : new Set(branchIds));

  /** 时间游标:直接改 DOM,不走 React 状态,鼠标移动时不触发重渲染 */
  const onMouseMove = (event: MouseEvent<HTMLDivElement>) => {
    const lane = laneRef.current;
    const body = bodyRef.current;
    const line = crossRef.current;
    const label = crossLabelRef.current;
    if (!lane || !body || !line || !label) return;
    const laneRect = lane.getBoundingClientRect();
    const bodyRect = body.getBoundingClientRect();
    const x = Math.min(Math.max(event.clientX - laneRect.left, 0), laneRect.width);
    const offset = laneRect.left - bodyRect.left + x;
    line.style.transform = `translateX(${offset}px)`;
    label.style.transform = `translateX(${offset}px)`;
    const text = label.firstElementChild;
    if (text) {
      text.textContent = timeWindow.valid
        ? formatElapsed((x / Math.max(laneRect.width, 1)) * timeWindow.total)
        : "";
    }
  };

  const showTip = (event: MouseEvent<HTMLDivElement>, row: WaterfallRow) => {
    const body = bodyRef.current;
    if (!body) return;
    const bodyRect = body.getBoundingClientRect();
    const rowRect = event.currentTarget.getBoundingClientRect();
    const laneLeft = laneRef.current?.offsetLeft ?? 0;
    const left = laneLeft + row.left * laneWidth;
    // 靠上的行提示放下方,其余放上方,避免被面板边缘裁掉
    const below = rowRect.top - bodyRect.top < 96;
    setTip(
      below
        ? { row, left, top: rowRect.bottom - bodyRect.top + 6 }
        : { row, left, bottom: bodyRect.height - (rowRect.top - bodyRect.top) + 6 },
    );
  };

  /** 键盘:上下移动、左右折叠展开、Home/End 跳首尾、回车或空格选中 */
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>, row: WaterfallRow, index: number) => {
    let target: WaterfallRow | undefined;
    const isCollapsed = collapsed.has(row.span.id);
    switch (event.key) {
      case "ArrowDown":
        target = rows[index + 1];
        break;
      case "ArrowUp":
        target = rows[index - 1];
        break;
      case "ArrowRight":
        if (row.hasChildren && isCollapsed) {
          toggleCollapse(row.span.id);
        } else {
          const next = rows[index + 1];
          if (next && next.depth === row.depth + 1) target = next;
        }
        break;
      case "ArrowLeft":
        if (row.hasChildren && !isCollapsed) {
          toggleCollapse(row.span.id);
        } else {
          target = rows.find((item) => item.span.id === row.span.parent_id);
        }
        break;
      case "Home":
        target = rows[0];
        break;
      case "End":
        target = rows[rows.length - 1];
        break;
      case "Enter":
      case " ":
        event.preventDefault();
        onSelect(row.span.id);
        return;
      default:
        return;
    }
    event.preventDefault();
    if (target) {
      onSelect(target.span.id);
      focusRow(target.span.id);
    }
  };

  return (
    <Panel className="wf overflow-hidden">
      {/* 标题 + 图例(带耗时占比)+ 全部折叠 / 展开 */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-4 py-2">
        <div className="flex items-baseline gap-2">
          <h2 className="text-sm font-semibold text-fg">Span 时间线</h2>
          <span className="text-2xs text-fg-3 tabular-nums">
            {totalCount} 个 Span<span className="hidden xl:inline"> · 点击行查看详情</span>
          </span>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-2">
          <div
            className="flex flex-wrap items-center gap-x-3 gap-y-1"
            title="百分比是各类型 Span 自身耗时(不含子节点)的占比"
          >
            {typeShare.map((share) => (
              <span key={share.type} className="inline-flex items-center gap-1.5 text-2xs">
                <i className={cn("size-2 rounded-[2px]", typeBarClass(share.type))} />
                <span className="font-mono text-fg-2">{share.type}</span>
                <span className="text-fg-3 tabular-nums">{formatPercent(share.share)}</span>
              </span>
            ))}
            {showError && (
              <span className="inline-flex items-center gap-1.5 text-2xs text-fg-2">
                <i className="hatch size-2 rounded-[2px] bg-bar-error" />
                出错
              </span>
            )}
            {showTimeout && (
              <span className="inline-flex items-center gap-1.5 text-2xs text-fg-2">
                <i className="hatch size-2 rounded-[2px] bg-bar-timeout" />
                超时
              </span>
            )}
          </div>
          {branchIds.length > 0 && (
            <Button variant="ghost" size="sm" onClick={toggleAll}>
              {anyCollapsed ? <IconUnfold size={13} /> : <IconFold size={13} />}
              {anyCollapsed ? "全部展开" : "全部折叠"}
            </Button>
          )}
        </div>
      </div>

      <div
        ref={bodyRef}
        className="group relative cursor-crosshair px-2 sm:px-0"
        onMouseMove={onMouseMove}
        onMouseLeave={() => setTip(null)}
      >
        {/* 刻度行:与下方每行的泳道严格对齐 */}
        <div className="wf-grid h-12 border-b border-line sm:h-6" aria-hidden="true">
          <div className="wf-name flex items-center pl-4 text-2xs text-fg-3 sm:hidden">时间轴</div>
          <div ref={laneRef} className="wf-lane relative h-full">
            {ticks.map((tick, index) => {
              const last = index === ticks.length - 1;
              const visible = !thinLabels || index % 2 === 0 || last;
              return (
                <span
                  key={index}
                  className={cn(
                    "absolute top-0 h-6 font-mono text-2xs leading-6 text-fg-3 whitespace-nowrap tabular-nums",
                    index === 0 ? "" : last && tick.ratio === 1 ? "-translate-x-full" : "-translate-x-1/2",
                  )}
                  style={{ left: `${tick.ratio * 100}%`, visibility: visible ? "visible" : "hidden" }}
                >
                  {tick.label}
                </span>
              );
            })}
          </div>
          <div className="wf-dur text-right text-2xs leading-6 text-fg-3">耗时</div>
        </div>

        {/* 行列表 */}
        <div className="relative" role="tree" aria-label="Span 时间线">
          {/* 刻度竖线:整列贯通,画在一层覆盖层上,比每行各画一遍省事且对齐 */}
          <div aria-hidden="true" className="wf-grid pointer-events-none absolute inset-0">
            <div className="wf-lane relative h-full">
              {ticks.map((tick, index) => (
                <span
                  key={index}
                  className="absolute inset-y-0 w-px bg-grid"
                  style={{ left: `${tick.ratio * 100}%` }}
                />
              ))}
            </div>
          </div>

          {rows.map((row, index) => {
            const { span } = row;
            const isSelected = span.id === selectedId;
            const isCollapsed = collapsed.has(span.id);
            const isError = span.status === "ERROR";
            const isTimeout = span.status === "TIMEOUT";
            const duration = formatDuration(span.latency_ms);
            const barPx = row.width * laneWidth;
            // 条够宽时显示"名称 · 耗时",只够放耗时时就只放耗时
            const inBar =
              barPx >= estimateTextWidth(span.name, 11) + estimateTextWidth(duration, 11) + 28
                ? `${span.name} · ${duration}`
                : barPx >= estimateTextWidth(duration, 11) + 16
                  ? duration
                  : "";

            return (
              <div
                key={span.id}
                role="treeitem"
                data-span-id={span.id}
                aria-level={row.depth + 1}
                aria-selected={isSelected}
                aria-expanded={row.hasChildren ? !isCollapsed : undefined}
                tabIndex={span.id === tabStopId ? 0 : -1}
                onClick={() => onSelect(span.id)}
                onKeyDown={(event) => onKeyDown(event, row, index)}
                onMouseEnter={(event) => showTip(event, row)}
                onMouseLeave={() => setTip(null)}
                className={cn(
                  "wf-grid relative h-12 select-none outline-none transition-colors duration-100 sm:h-[34px] motion-reduce:transition-none",
                  isSelected ? "bg-accent-soft" : "hover:bg-surface-2",
                  "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent",
                )}
              >
                {isSelected && (
                  <span aria-hidden="true" className="absolute inset-y-0 left-0 w-0.5 bg-accent" />
                )}

                {/* 名称列:缩进 + 引导线 + 折叠按钮 + 状态图标 + 名称 + 类型 */}
                <div
                  className="wf-name relative flex min-w-0 items-center gap-1 pr-2"
                  style={{ paddingLeft: 4 + row.depth * INDENT }}
                >
                  <GuideLines row={row} />
                  {row.hasChildren ? (
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-label={isCollapsed ? "展开子节点" : "折叠子节点"}
                      onClick={(event) => {
                        event.stopPropagation();
                        toggleCollapse(span.id);
                      }}
                      className="flex h-4 w-4 shrink-0 items-center justify-center rounded-sm text-fg-3 transition-colors hover:bg-surface-3 hover:text-fg motion-reduce:transition-none"
                    >
                      <IconChevronRight
                        size={12}
                        className={cn(
                          "transition-transform duration-150 motion-reduce:transition-none",
                          !isCollapsed && "rotate-90",
                        )}
                      />
                    </button>
                  ) : (
                    <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                      <span className="size-1 rounded-full bg-line-strong" />
                    </span>
                  )}
                  {isError && <IconTriangleAlert size={13} className="shrink-0 text-danger" />}
                  {isTimeout && <IconClock size={13} className="shrink-0 text-warn" />}
                  <span
                    title={span.name}
                    className={cn(
                      "min-w-0 flex-1 truncate text-sm",
                      isError ? "font-medium text-danger" : isTimeout ? "font-medium text-warn" : "text-fg",
                    )}
                  >
                    {span.name}
                  </span>
                  {isCollapsed && row.descendantCount > 0 && (
                    <span
                      title={`已折叠 ${row.descendantCount} 个子 Span`}
                      className="shrink-0 rounded-sm bg-surface-3 px-1 font-mono text-2xs text-fg-2 tabular-nums"
                    >
                      +{row.descendantCount}
                    </span>
                  )}
                  <TypeBadge type={span.span_type} className="hidden xl:inline-flex" />
                </div>

                {/* 时间泳道 */}
                <div className="wf-lane relative h-full min-w-0">
                  {row.hasTime ? (
                    <div
                      className={cn(
                        "absolute top-1/2 h-[18px] -translate-y-1/2 overflow-hidden rounded-xs outline-2 outline-offset-1 transition-[outline-color] duration-100 motion-reduce:transition-none",
                        isError
                          ? "bg-bar-error"
                          : isTimeout
                            ? "bg-bar-timeout"
                            : typeBarClass(span.span_type),
                        isSelected ? "outline-accent" : "outline-transparent",
                      )}
                      style={{
                        left: `${row.left * 100}%`,
                        width: `max(${row.width * 100}%, 2px)`,
                      }}
                    >
                      {(isError || isTimeout) && <span aria-hidden="true" className="hatch absolute inset-0" />}
                      {inBar && (
                        <span className="relative flex h-full items-center px-1.5 text-2xs font-medium whitespace-nowrap text-on-bar">
                          {inBar}
                        </span>
                      )}
                    </div>
                  ) : (
                    <span className="absolute top-1/2 -translate-y-1/2 text-2xs text-fg-3">
                      没有时间信息
                    </span>
                  )}
                </div>

                <div
                  className={cn(
                    "wf-dur truncate pr-4 text-right font-mono text-xs text-fg-2 tabular-nums",
                    isSelected && "text-fg",
                  )}
                >
                  {duration}
                </div>
              </div>
            );
          })}
        </div>

        {/* 时间游标 + 读数:悬停时跟随鼠标 */}
        <div
          ref={crossRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-0 w-px bg-accent/70 opacity-0 transition-opacity duration-100 group-hover:opacity-100 motion-reduce:transition-none"
        />
        <div
          ref={crossLabelRef}
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-0 flex h-6 items-center opacity-0 transition-opacity duration-100 group-hover:opacity-100 motion-reduce:transition-none"
        >
          <span className="-translate-x-1/2 rounded-sm bg-accent px-1.5 font-mono text-2xs leading-4 font-medium text-accent-fg tabular-nums" />
        </div>
        {tip && <Tip tip={tip} />}
      </div>
    </Panel>
  );
}
