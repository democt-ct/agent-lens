/** Span 检视器:按类型渲染。模型调用 → 对话气泡;其余 → 键值卡片 + 可切换的原始 JSON。窄屏时变成底部抽屉。 */

import { useMemo, useState, type ReactNode } from "react";
import type { SpanOut } from "../types";
import { cn } from "../lib/cn";
import { formatClock, formatCost, formatDuration, formatTokens, shortId } from "../lib/format";
import { useMediaQuery } from "../lib/hooks";
import { StatusBadge, TypeBadge } from "./Badge";
import ChatMessages, { parseMessages } from "./ChatMessages";
import { DataSection } from "./KeyValueView";
import { IconClock, IconCode, IconMessage, IconTriangleAlert, IconX } from "./icons";
import { CopyButton, Field, IconButton, Segmented } from "./ui";

interface Props {
  span: SpanOut | null;
  parent: SpanOut | null;
  onClose: () => void;
}

/** 从输出里找错误信息(常见的几个字段名),找不到返回空串 */
function errorDetail(output: unknown): string {
  if (typeof output === "string") return output.trim().slice(0, 400);
  if (output && typeof output === "object" && !Array.isArray(output)) {
    const record = output as Record<string, unknown>;
    for (const key of ["error", "message", "exception", "stderr", "detail"]) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) return value.trim().slice(0, 400);
    }
  }
  return "";
}

function StatusCallout({ span }: { span: SpanOut }) {
  const isTimeout = span.status === "TIMEOUT";
  const detail = errorDetail(span.output);
  return (
    <div
      className={cn(
        "mx-4 mt-3 flex gap-2 rounded-md border px-3 py-2 text-xs leading-5",
        isTimeout ? "border-warn/30 bg-warn-soft text-warn" : "border-danger/30 bg-danger-soft text-danger-fg",
      )}
    >
      {isTimeout ? (
        <IconClock size={14} className="mt-0.5 shrink-0" />
      ) : (
        <IconTriangleAlert size={14} className="mt-0.5 shrink-0" />
      )}
      <p className="min-w-0 break-words">
        <span className="font-semibold">{isTimeout ? "这个 Span 超时了" : "这个 Span 出错了"}</span>
        {detail ? (
          <span className="text-fg-2">:{detail}</span>
        ) : (
          <span className="text-fg-3">,输出里没有记录更多细节。</span>
        )}
      </p>
    </div>
  );
}

function UsageStrip({ span }: { span: SpanOut }) {
  const items: Array<[string, string]> = [
    ["输入", formatTokens(span.prompt_tokens)],
    ["输出", formatTokens(span.completion_tokens)],
    ["合计", formatTokens(span.prompt_tokens + span.completion_tokens)],
    ["成本", formatCost(span.cost_usd)],
  ];
  return (
    <dl className="flex flex-wrap gap-x-5 gap-y-1 border-t border-line px-4 py-2.5 text-2xs text-fg-3">
      {items.map(([label, value]) => (
        <div key={label} className="flex items-baseline gap-1.5">
          <dt>{label}</dt>
          <dd className="font-mono text-fg-2 tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function SpanDetail({
  span,
  parent,
  showClose,
  onClose,
}: {
  span: SpanOut;
  parent: SpanOut | null;
  showClose: boolean;
  onClose: () => void;
}) {
  // 只有模型调用才尝试按消息解析;解析不出来就退回键值视图
  const messages = useMemo(
    () => (span.span_type === "llm" ? parseMessages(span.input) : null),
    [span],
  );
  const [view, setView] = useState<"chat" | "raw">("chat");
  const hasUsage = span.prompt_tokens > 0 || span.completion_tokens > 0 || span.cost_usd > 0;

  return (
    <>
      <header className="shrink-0 border-b border-line px-4 pt-3 pb-3">
        <div className="flex items-center gap-2">
          <TypeBadge type={span.span_type} />
          <StatusBadge status={span.status} />
          {span.model && (
            <span
              className="ml-auto max-w-[55%] truncate rounded-sm bg-surface-3 px-1.5 py-0.5 font-mono text-2xs text-fg-2"
              title={span.model}
            >
              {span.model}
            </span>
          )}
          {showClose && (
            <IconButton
              label="关闭"
              size="sm"
              onClick={onClose}
              className={cn(!span.model && "ml-auto", "-mr-1")}
            >
              <IconX size={14} />
            </IconButton>
          )}
        </div>
        <h2 className="mt-2 truncate font-mono text-base font-semibold text-fg" title={span.name}>
          {span.name}
        </h2>

        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2.5">
          <Field label="耗时">
            <span className="font-mono tabular-nums">{formatDuration(span.latency_ms)}</span>
          </Field>
          <Field label="成本">
            <span
              className={cn("font-mono tabular-nums", span.cost_usd > 0 ? "text-fg" : "text-fg-3")}
              title={formatCost(span.cost_usd)}
            >
              {formatCost(span.cost_usd)}
            </span>
          </Field>
          <Field label="开始">
            <span className="font-mono tabular-nums">{formatClock(span.start_time)}</span>
          </Field>
          <Field label="结束">
            <span className="font-mono tabular-nums">{formatClock(span.end_time)}</span>
          </Field>
          {hasUsage && (
            <Field label="Tokens">
              <span className="font-mono tabular-nums">
                输入 {formatTokens(span.prompt_tokens)} / 输出 {formatTokens(span.completion_tokens)}
              </span>
            </Field>
          )}
          {parent && (
            <Field label="父级 Span">
              <span className="font-mono" title={parent.name}>
                {parent.name}
              </span>
            </Field>
          )}
          <Field label="Span ID" className="col-span-2">
            <span className="inline-flex items-center gap-1">
              <span className="font-mono">{shortId(span.id)}</span>
              <CopyButton value={span.id} label="复制 Span ID" size="sm" className="-my-1" />
            </span>
          </Field>
        </dl>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {(span.status === "ERROR" || span.status === "TIMEOUT") && <StatusCallout span={span} />}

        {messages ? (
          <>
            <div className="flex items-center px-4 pt-3">
              <Segmented
                label="展示方式"
                size="sm"
                value={view}
                onChange={setView}
                options={[
                  { value: "chat", label: "对话", icon: <IconMessage size={12} /> },
                  { value: "raw", label: "原始 JSON", icon: <IconCode size={12} /> },
                ]}
              />
            </div>
            {view === "chat" ? (
              <>
                <ChatMessages messages={messages} output={span.output} />
                {hasUsage && <UsageStrip span={span} />}
              </>
            ) : (
              <div className="space-y-4 p-4">
                <DataSection title="输入" value={span.input} raw />
                <DataSection title="输出" value={span.output} raw />
              </div>
            )}
          </>
        ) : (
          <div className="space-y-4 p-4">
            <DataSection title="输入" value={span.input} />
            <DataSection title="输出" value={span.output} />
          </div>
        )}
      </div>
    </>
  );
}

/** 没选中 Span 时的占位:一枚压在时间条上的镜片 */
function LensIllustration() {
  return (
    <svg width="72" height="72" viewBox="0 0 72 72" fill="none" aria-hidden="true" focusable="false">
      <circle cx="36" cy="36" r="30" className="stroke-line-strong" strokeWidth="1.5" />
      <circle cx="36" cy="36" r="21" className="stroke-accent" strokeWidth="1.5" opacity="0.55" />
      <rect x="23" y="29" width="16" height="4" rx="1.5" className="fill-type-llm" />
      <rect x="29" y="37" width="21" height="4" rx="1.5" className="fill-type-tool" />
      <rect x="26" y="45" width="11" height="4" rx="1.5" className="fill-type-retrieval" />
    </svg>
  );
}

function EmptyInspector() {
  return (
    <div data-state="empty" className="flex flex-col items-center px-6 py-12 text-center">
      <LensIllustration />
      <h3 className="mt-4 text-sm font-semibold text-fg">选择一个 Span 查看详情</h3>
      <p className="mt-1 max-w-xs text-xs leading-5 text-fg-2">
        点击左侧时间线里的任意一行。键盘可以用方向键上下移动、左右折叠展开,回车选中。
      </p>
    </div>
  );
}

export default function Inspector({ span, parent, onClose }: Props) {
  const desktop = useMediaQuery("(min-width: 1024px)");

  // 手机 / 平板:没选中 Span 时不渲染抽屉,免得占着屏幕下方
  if (!desktop && !span) return null;

  const body: ReactNode = span ? (
    <SpanDetail key={span.id} span={span} parent={parent} showClose={!desktop} onClose={onClose} />
  ) : (
    <EmptyInspector />
  );

  return (
    <>
      {!desktop && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-30 bg-scrim lg:hidden"
          onClick={onClose}
        />
      )}
      <aside
        aria-label="Span 检视器"
        className={cn(
          "flex flex-col overflow-hidden border-line-strong bg-surface",
          "fixed inset-x-0 bottom-0 z-40 max-h-[82dvh] animate-slide-up rounded-t-xl border-t shadow-drawer motion-reduce:animate-none",
          "lg:sticky lg:top-16 lg:z-auto lg:max-h-[calc(100dvh-5rem)] lg:animate-none lg:rounded-lg lg:border lg:border-line lg:shadow-panel",
        )}
      >
        {!desktop && (
          <div className="flex shrink-0 justify-center pt-2">
            <button
              type="button"
              aria-label="收起面板"
              onClick={onClose}
              className="h-1.5 w-10 rounded-full bg-line-strong"
            />
          </div>
        )}
        {body}
      </aside>
    </>
  );
}
