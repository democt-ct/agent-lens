/** 页面级状态:空状态 / 错误状态 / 加载骨架 / 细进度条。不是一行灰字,而是有图标、有解释、有下一步动作。 */

import type { ReactNode } from "react";
import { cn } from "../lib/cn";
import { Skeleton } from "./ui";
import { IconCircleAlert, IconRefresh } from "./icons";

function StateShell({
  tone,
  icon,
  title,
  description,
  children,
  actions,
  state,
}: {
  tone: "neutral" | "danger";
  icon: ReactNode;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  /** 便于样式与自审脚本识别 */
  state: "empty" | "error";
}) {
  return (
    <div
      data-state={state}
      className="flex flex-col items-center justify-center px-6 py-14 text-center"
    >
      <div
        className={cn(
          "flex size-12 items-center justify-center rounded-full",
          tone === "danger" ? "bg-danger-soft text-danger" : "bg-accent-soft text-accent",
        )}
      >
        {icon}
      </div>
      <h3 className="mt-4 text-base font-semibold text-fg">{title}</h3>
      {description && (
        <p className="mt-1.5 max-w-md text-sm leading-5 text-fg-2">{description}</p>
      )}
      {children}
      {actions && (
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">{actions}</div>
      )}
    </div>
  );
}

/** 错误状态:说明出了什么事、可能的原因,并给出"重试" */
export function ErrorState({
  title,
  message,
  hint,
  onRetry,
  actions,
}: {
  title: string;
  message: string;
  hint?: string;
  onRetry?: () => void;
  actions?: ReactNode;
}) {
  return (
    <StateShell
      tone="danger"
      state="error"
      icon={<IconCircleAlert size={24} />}
      title={title}
      description={
        <>
          {message}
          {hint && <span className="mt-1 block text-xs text-fg-3">{hint}</span>}
        </>
      }
      actions={
        <>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-sm font-medium text-accent-fg transition-colors hover:bg-accent-hover active:translate-y-px motion-reduce:transition-none motion-reduce:active:translate-y-0"
            >
              <IconRefresh size={14} />
              重试
            </button>
          )}
          {actions}
        </>
      }
    />
  );
}

/** 空状态:图标 + 标题 + 说明 + 引导动作 */
export function EmptyState({
  icon,
  title,
  description,
  children,
  actions,
}: {
  icon: ReactNode;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <StateShell
      tone="neutral"
      state="empty"
      icon={icon}
      title={title}
      description={description}
      actions={actions}
    >
      {children}
    </StateShell>
  );
}

/** 重新拉取数据时,面板顶部的一条细进度条 */
export function LoadingBar() {
  return (
    <div aria-hidden="true" className="h-0.5 w-full overflow-hidden bg-accent-soft">
      <div className="h-full w-1/3 animate-progress rounded-full bg-accent motion-reduce:animate-none" />
    </div>
  );
}

const BAR_WIDTHS = [0.9, 0.52, 0.74, 0.33, 0.86, 0.45, 0.66, 0.28];

/** 详情页骨架:形状对齐"摘要 + 四个 KPI + 时间线"的最终布局 */
export function DetailSkeleton() {
  return (
    <div aria-busy="true" aria-label="正在加载追踪" className="space-y-4">
      <div className="rounded-lg border border-line bg-surface shadow-panel">
        <div className="flex h-10 items-center gap-3 border-b border-line px-5">
          <Skeleton className="h-3 w-16" />
          <Skeleton className="h-3 w-44" />
          <Skeleton className="h-3 w-28" />
          <Skeleton className="ml-auto h-3 w-36" />
        </div>
        <div className="grid lg:grid-cols-[minmax(0,1fr)_clamp(540px,46%,680px)]">
          <div className="space-y-3 p-5">
            <Skeleton className="h-3 w-14" />
            <Skeleton className="h-5 w-3/5" />
            <Skeleton className="h-3 w-4/5" />
          </div>
          <div className="border-t border-line p-5 lg:border-l lg:border-t-0">
            <div className="grid grid-cols-4 gap-4">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="space-y-2">
                  <Skeleton className="h-3 w-12" style={{ animationDelay: `${i * 80}ms` }} />
                  <Skeleton className="h-6 w-20" style={{ animationDelay: `${i * 80 + 60}ms` }} />
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_clamp(320px,34%,460px)]">
        <div className="wf overflow-hidden rounded-lg border border-line bg-surface shadow-panel">
          <div className="flex h-11 items-center px-4">
            <Skeleton className="h-3.5 w-20" />
          </div>
          <div className="px-2 pb-2">
            {BAR_WIDTHS.map((width, i) => (
              <div key={i} className="wf-grid h-[34px]">
                <div className="wf-name pr-3">
                  <Skeleton className="h-3" style={{ width: `${45 + (i % 3) * 14}%` }} />
                </div>
                <div className="wf-lane relative h-full">
                  <Skeleton
                    className="absolute top-1/2 h-[18px] -translate-y-1/2 rounded-xs"
                    style={{ left: `${i * 11}%`, width: `${width * 38}%`, animationDelay: `${i * 90}ms` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
        <div className="hidden rounded-lg border border-line bg-surface p-4 lg:block">
          <Skeleton className="h-4 w-2/3" />
          <div className="mt-4 grid grid-cols-2 gap-3">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-8" />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/** 通用表格骨架:表头 + rows 行(默认 5 行),每行 cols 列(默认 5 列),第一列窄、第二列宽 */
export function TableSkeleton({ cols = 5, rows = 5, label = "正在加载" }: { cols?: number; rows?: number; label?: string }) {
  const template = Array.from({ length: cols }, (_, index) =>
    index === 0 ? "96px" : index === 1 ? "minmax(0,2fr)" : "minmax(0,1fr)",
  ).join(" ");
  return (
    <div aria-busy="true" aria-label={label}>
      <div className="grid items-center gap-3 border-b border-line px-4 py-2.5" style={{ gridTemplateColumns: template }}>
        {Array.from({ length: cols }, (_, index) => (
          <Skeleton key={index} className="h-3 w-12" />
        ))}
      </div>
      {Array.from({ length: rows }, (_, row) => (
        <div
          key={row}
          className="grid items-center gap-3 border-b border-line px-4 py-3 last:border-b-0"
          style={{ gridTemplateColumns: template }}
        >
          {Array.from({ length: cols }, (_, col) => (
            <Skeleton
              key={col}
              className="h-3.5"
              style={{ width: `${30 + ((row + col) % 4) * 15}%`, animationDelay: `${row * 60 + col * 30}ms` }}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

/** 列表页骨架:表头 + 8 行 */
export function ListSkeleton() {
  return (
    <div aria-busy="true" aria-label="正在加载追踪列表">
      <div className="grid h-9 grid-cols-[132px_minmax(0,1fr)_76px_92px_96px_112px_80px] items-center border-b border-line px-3">
        {[0, 1, 2, 3, 4, 5, 6].map((i) => (
          <Skeleton key={i} className="h-3 w-10" />
        ))}
      </div>
      {BAR_WIDTHS.map((_, row) => (
        <div
          key={row}
          className="grid h-11 grid-cols-[132px_minmax(0,1fr)_76px_92px_96px_112px_80px] items-center border-b border-line px-3 last:border-b-0"
        >
          <Skeleton className="h-3 w-16" style={{ animationDelay: `${row * 60}ms` }} />
          <div className="space-y-1.5 pr-4">
            <Skeleton className="h-3" style={{ width: `${40 + (row % 4) * 12}%` }} />
            <Skeleton className="h-2 w-1/3" />
          </div>
          <Skeleton className="h-5 w-12" />
          <Skeleton className="ml-auto h-3 w-12" />
          <Skeleton className="ml-auto h-3 w-10" />
          <Skeleton className="ml-auto h-3 w-20" />
          <Skeleton className="ml-auto h-3 w-4" />
        </div>
      ))}
    </div>
  );
}
