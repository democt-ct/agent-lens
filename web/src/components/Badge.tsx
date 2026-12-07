/** 徽标:运行状态(统一一处定义)与 Span 类型,以及评测体系的状态 / 分桶 / 变化类型。 */

import type { ReactNode } from "react";
import type { ChangeType, EvalRunStatus, ExperimentStatus } from "../types";
import { bucketLabel, bucketShort } from "../lib/eval";
import { cn } from "../lib/cn";
import { typeBadgeClass, typeLabel } from "../lib/spanMeta";
import {
  IconCheck,
  IconCircleAlert,
  IconClock,
  IconRefresh,
  IconTriangleAlert,
} from "./icons";

const STATUS_META: Record<string, { label: string; className: string }> = {
  SUCCESS: { label: "成功", className: "bg-ok-soft text-ok" },
  ERROR: { label: "出错", className: "bg-danger-soft text-danger-fg" },
  TIMEOUT: { label: "超时", className: "bg-warn-soft text-warn" },
};

const BADGE_BASE =
  "inline-flex h-5 shrink-0 items-center gap-1 rounded-sm px-1.5 text-2xs font-medium whitespace-nowrap";

const BADGE_CONTENT = "h-5 shrink-0 items-center gap-1 rounded-sm px-1.5 text-2xs font-medium whitespace-nowrap";

/** 状态徽标:成功绿(对勾) / 出错红(三角感叹号) / 超时橙(时钟);未知状态原样显示 */
export function StatusBadge({ status, className }: { status: string; className?: string }) {
  const meta = STATUS_META[status];
  const Icon =
    status === "SUCCESS"
      ? IconCheck
      : status === "ERROR"
        ? IconTriangleAlert
        : status === "TIMEOUT"
          ? IconClock
          : null;
  return (
    <span className={cn(BADGE_BASE, meta?.className ?? "bg-surface-3 text-fg-2", className)}>
      {Icon && <Icon size={12} strokeWidth={2.25} />}
      {meta?.label ?? (status || "未知")}
    </span>
  );
}

/** Span 类型徽标:显示英文类型名(与 SDK 一致),悬停显示中文名 */
export function TypeBadge({ type, className }: { type: string; className?: string }) {
  return (
    <span
      title={typeLabel(type)}
      className={cn(
        BADGE_CONTENT,
        "h-[18px] font-mono lowercase",
        typeBadgeClass(type),
        className ?? "inline-flex",
      )}
    >
      {type || "unknown"}
    </span>
  );
}

/* ───────────────────────── 阶段二三新增徽标(同一套 BADGE_BASE) ───────────────────────── */

/** 小计数徽标:分桶条数、退步题数等 */
export function CountBadge({
  children,
  tone = "neutral",
  className,
  title,
}: {
  children: ReactNode;
  tone?: "neutral" | "accent" | "ok" | "danger" | "warn";
  className?: string;
  title?: string;
}) {
  const toneClass = {
    neutral: "bg-surface-3 text-fg-2",
    accent: "bg-accent-soft text-accent",
    ok: "bg-ok-soft text-ok",
    danger: "bg-danger-soft text-danger-fg",
    warn: "bg-warn-soft text-warn",
  }[tone];
  return (
    <span title={title} className={cn(BADGE_BASE, "font-mono tabular-nums", toneClass, className)}>
      {children}
    </span>
  );
}

/** 分桶徽标:默认三桶用首字母,自定义桶原样显示;悬停给中文说明 */
export function BucketBadge({ bucket, className }: { bucket: string; className?: string }) {
  return (
    <span
      title={bucketLabel(bucket)}
      className={cn(BADGE_BASE, "font-mono", bucket.startsWith("C") ? "bg-warn-soft text-warn" : "bg-surface-3 text-fg-2", className)}
    >
      {bucketShort(bucket)}
    </span>
  );
}

const EXPERIMENT_BADGE: Record<ExperimentStatus, { label: string; className: string }> = {
  RUNNING: { label: "运行中", className: "bg-accent-soft text-accent" },
  COMPLETED: { label: "已完成", className: "bg-ok-soft text-ok" },
  FAILED: { label: "失败", className: "bg-danger-soft text-danger-fg" },
  CANCELED: { label: "已取消", className: "bg-surface-3 text-fg-2" },
};

/** 实验状态:运行中(青,带转圈)/ 已完成 / 失败 / 已取消 */
export function ExperimentStatusBadge({
  status,
  className,
}: {
  status: string;
  className?: string;
}) {
  const meta = EXPERIMENT_BADGE[status as ExperimentStatus];
  return (
    <span className={cn(BADGE_BASE, meta?.className ?? "bg-surface-3 text-fg-2", className)}>
      {status === "RUNNING" && (
        <IconRefresh size={11} strokeWidth={2.25} className="animate-spin motion-reduce:animate-none" />
      )}
      {meta?.label ?? status ?? "未知"}
    </span>
  );
}

const EVAL_BADGE: Record<EvalRunStatus, { label: string; className: string; Icon: typeof IconCheck }> = {
  PASS: { label: "通过", className: "bg-ok-soft text-ok", Icon: IconCheck },
  FAIL: { label: "未通过", className: "bg-danger-soft text-danger-fg", Icon: IconTriangleAlert },
  TIMEOUT: { label: "超时", className: "bg-warn-soft text-warn", Icon: IconClock },
  ERROR: { label: "异常", className: "bg-danger-soft text-danger-fg", Icon: IconCircleAlert },
};

/** 单题结果:通过 / 未通过 / 超时 / 异常 */
export function EvalStatusBadge({
  status,
  className,
  compact = false,
}: {
  status: string;
  className?: string;
  /** 紧凑模式只放图标,悬停显示文字 */
  compact?: boolean;
}) {
  const meta = EVAL_BADGE[status as EvalRunStatus];
  const Icon = meta?.Icon;
  return (
    <span
      title={meta?.label ?? status}
      className={cn(BADGE_BASE, meta?.className ?? "bg-surface-3 text-fg-2", compact && "w-5 justify-center px-0", className)}
    >
      {Icon && <Icon size={12} strokeWidth={2.25} />}
      {!compact && (meta?.label ?? status ?? "未知")}
    </span>
  );
}

const CHANGE_BADGE: Record<ChangeType, { label: string; className: string }> = {
  REGRESSION: { label: "退步", className: "bg-danger-soft text-danger-fg" },
  IMPROVED: { label: "改善", className: "bg-ok-soft text-ok" },
  BOTH_FAIL: { label: "双败", className: "border border-danger/30 bg-surface text-danger-fg" },
  BOTH_PASS: { label: "双过", className: "border border-ok/30 bg-surface text-ok" },
};

/** A/B 变化类型:退步(红实底)/ 改善(绿实底)/ 双败 / 双过(描边) */
export function ChangeBadge({ change, className }: { change: ChangeType; className?: string }) {
  const meta = CHANGE_BADGE[change];
  return <span className={cn(BADGE_BASE, meta.className, className)}>{meta.label}</span>;
}
