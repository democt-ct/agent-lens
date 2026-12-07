/** 追踪摘要条:识别信息 + 用户问题 + 最终输出(可展开)+ KPI + 按模型拆成本。 */

import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { SpanOut, TraceOut } from "../types";
import { cn } from "../lib/cn";
import { formatTime, shortId } from "../lib/format";
import { StatusBadge } from "./Badge";
import { IconArrowLeft, IconChevronDown, IconPlus, IconRefresh, IconTrash } from "./icons";
import { Button, CopyButton, IconButton } from "./ui";
import KpiBar from "./KpiBar";

function Meta({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="inline-flex min-w-0 max-w-full items-baseline gap-1.5">
      <span className="text-fg-3">{label}</span>
      <span className="truncate font-mono text-fg-2">{children}</span>
    </span>
  );
}

function RowLabel({ children }: { children: ReactNode }) {
  return <span className="text-2xs font-medium text-fg-3">{children}</span>;
}

interface Props {
  trace: TraceOut;
  spans: SpanOut[];
  embed: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  /** 打开「转成评测用例」抽屉 */
  onConvert: () => void;
  /** 打开「删除」二次确认 */
  onDelete: () => void;
}

export default function TraceSummary({
  trace,
  spans,
  embed,
  refreshing,
  onRefresh,
  onConvert,
  onDelete,
}: Props) {
  const [open, setOpen] = useState(false);

  return (
    <section className="overflow-hidden rounded-lg border border-line bg-surface shadow-panel">
      {/* 识别信息:返回、项目、会话、追踪 ID、状态、创建时间、刷新 */}
      <div className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-surface-2/70 px-4 py-1.5 text-xs">
        {!embed && (
          <Link
            to="/traces"
            className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
          >
            <IconArrowLeft size={14} />
            追踪列表
          </Link>
        )}
        <Meta label="项目">{trace.project_id}</Meta>
        {trace.session_id && (
          <Meta label="会话">
            <span title={trace.session_id}>{trace.session_id}</span>
          </Meta>
        )}
        <span className="inline-flex min-w-0 items-center gap-0.5">
          <span className="mr-1 text-fg-3">追踪 ID</span>
          <span className="font-mono text-fg-2">{shortId(trace.id)}</span>
          <CopyButton value={trace.id} label="复制追踪 ID" size="sm" />
        </span>
        <StatusBadge status={trace.status} />
        <time dateTime={trace.created_at} className="font-mono text-fg-3 tabular-nums">
          {formatTime(trace.created_at)}
        </time>
        {/* 右上角:转成评测用例 / 删除 / 刷新 */}
        <div className="ml-auto flex items-center gap-1.5">
          <Button size="sm" variant="primary" onClick={onConvert} title="把这条追踪的提问与工具调用存成一条评测用例">
            <IconPlus size={13} />
            转成评测用例
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={onDelete}
            title="删除这条追踪及其全部 Span"
            className="text-danger-fg hover:bg-danger-soft hover:text-danger-fg"
          >
            <IconTrash size={13} />
            删除
          </Button>
          <IconButton label="刷新" onClick={onRefresh}>
            <IconRefresh
              size={14}
              className={cn(refreshing && "animate-spin motion-reduce:animate-none")}
            />
          </IconButton>
        </div>
      </div>

      <div className="grid lg:grid-cols-[minmax(0,1fr)_clamp(540px,46%,680px)]">
        {/* 用户问题 + 最终输出 */}
        <div className="min-w-0 px-5 py-4">
          <RowLabel>用户问题</RowLabel>
          <p className="mt-1 text-lg leading-6 font-semibold break-words text-fg">
            {trace.user_query ?? (
              <span className="font-normal text-fg-3">这条追踪没有记录用户问题</span>
            )}
          </p>

          <div className="mt-3 flex items-center gap-2">
            <RowLabel>最终输出</RowLabel>
            {trace.output && (
              <button
                type="button"
                onClick={() => setOpen((value) => !value)}
                aria-expanded={open}
                className="inline-flex items-center gap-0.5 text-2xs font-medium text-accent hover:underline"
              >
                {open ? "收起" : "展开"}
                <IconChevronDown
                  size={12}
                  className={cn(
                    "transition-transform duration-150 motion-reduce:transition-none",
                    !open && "-rotate-90",
                  )}
                />
              </button>
            )}
          </div>
          {trace.output ? (
            <div
              className={cn(
                "mt-1 text-sm leading-6 break-words text-fg-2",
                open
                  ? "max-h-72 overflow-auto rounded-md border border-line bg-surface-2 p-3 whitespace-pre-wrap"
                  : "line-clamp-1",
              )}
            >
              {trace.output}
            </div>
          ) : (
            <p className="mt-1 text-sm text-fg-3">没有记录最终输出</p>
          )}
        </div>

        <KpiBar trace={trace} spans={spans} />
      </div>
    </section>
  );
}
