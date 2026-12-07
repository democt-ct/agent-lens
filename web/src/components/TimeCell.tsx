/** 列表里的时间单元格:默认显示相对时间,悬停 / 聚焦时浮出完整时间。 */

import { formatRelativeTime, formatTime } from "../lib/format";
import { cn } from "../lib/cn";

export function TimeCell({
  iso,
  now,
  className,
}: {
  iso: string;
  now: number;
  className?: string;
}) {
  return (
    <span className={cn("group/time relative inline-flex", className)}>
      <time dateTime={iso} className="tabular-nums">
        {formatRelativeTime(iso, now)}
      </time>
      {/* 浮层放在单元格上方:表格容器会裁切溢出内容,放下方最后几行会被切掉 */}
      <span
        role="tooltip"
        className="pointer-events-none absolute bottom-full left-0 z-20 mb-1.5 whitespace-nowrap rounded-md border border-line bg-surface px-2 py-1 font-mono text-2xs text-fg opacity-0 shadow-pop transition-opacity duration-150 group-hover/time:opacity-100 group-focus-within/time:opacity-100 motion-reduce:transition-none"
      >
        {formatTime(iso)}
      </span>
    </span>
  );
}
