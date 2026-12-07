/** 通用界面小件:按钮 / 图标按钮 / 复制按钮 / 面板 / 分段控件 / 骨架块。 */

import {
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { cn } from "../lib/cn";
import { IconCheck, IconCopy } from "./icons";

type Variant = "primary" | "secondary" | "ghost" | "danger";
type Size = "sm" | "md";

const VARIANT_CLASS: Record<Variant, string> = {
  primary: "bg-accent text-accent-fg hover:bg-accent-hover",
  secondary: "border border-line bg-surface text-fg hover:border-line-strong hover:bg-surface-2",
  ghost: "text-fg-2 hover:bg-surface-3 hover:text-fg",
  danger: "border border-danger/40 bg-danger-soft text-danger-fg hover:border-danger/70",
};

const SIZE_CLASS: Record<Size, string> = {
  sm: "h-7 px-2.5 text-xs",
  md: "h-8 px-3 text-sm",
};

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
}

export function Button({
  variant = "secondary",
  size = "md",
  className,
  type = "button",
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cn(
        "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium transition-colors duration-150 active:translate-y-px disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none motion-reduce:active:translate-y-0",
        SIZE_CLASS[size],
        VARIANT_CLASS[variant],
        className,
      )}
      {...rest}
    />
  );
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** 无障碍名称,同时作为悬停提示 */
  label: string;
  size?: Size;
}

/** 只有图标的按钮:必须传 label */
export function IconButton({ label, size = "md", className, children, ...rest }: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-md text-fg-2 transition-colors duration-150 hover:bg-surface-3 hover:text-fg active:translate-y-px disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none motion-reduce:active:translate-y-0",
        size === "sm" ? "size-6" : "size-7",
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

/** 复制文本:优先剪贴板 API,不可用时(非安全上下文)退回 execCommand */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 继续尝试下面的兜底方案
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

/** 复制按钮:成功后图标短暂变成对勾 */
export function CopyButton({
  value,
  label = "复制",
  size = "md",
  className,
}: {
  value: string;
  label?: string;
  size?: Size;
  className?: string;
}) {
  const [done, setDone] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const onClick = async () => {
    if (!(await copyText(value))) return;
    setDone(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setDone(false), 1600);
  };

  return (
    <IconButton
      size={size}
      label={done ? "已复制" : label}
      onClick={onClick}
      className={cn("text-fg-3 hover:text-fg", className)}
    >
      {done ? <IconCheck size={13} className="text-ok" /> : <IconCopy size={13} />}
    </IconButton>
  );
}

/** 面板:页面上的主要内容容器 */
export function Panel({ className, ...rest }: HTMLAttributes<HTMLElement>) {
  return (
    <section
      className={cn("rounded-lg border border-line bg-surface shadow-panel", className)}
      {...rest}
    />
  );
}

/** 面板标题行:标题 + 补充信息 + 右侧操作 */
export function PanelHeader({
  title,
  meta,
  actions,
  className,
}: {
  title: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <header
      className={cn(
        "flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-2",
        className,
      )}
    >
      <h2 className="text-sm font-semibold text-fg">{title}</h2>
      {meta && <span className="text-2xs text-fg-3">{meta}</span>}
      {actions && <div className="ml-auto flex items-center gap-2">{actions}</div>}
    </header>
  );
}

interface SegmentOption<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
}

/** 分段选择(单选):用于状态筛选、检视器的"对话 / 原始 JSON"切换 */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
  size = "sm",
  className,
}: {
  value: T;
  onChange: (value: T) => void;
  options: Array<SegmentOption<T>>;
  label: string;
  size?: Size;
  className?: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn(
        "inline-flex items-center gap-0.5 rounded-md border border-line bg-surface p-0.5",
        size === "sm" ? "h-7" : "h-8",
        className,
      )}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(option.value)}
            className={cn(
              "inline-flex items-center gap-1 whitespace-nowrap rounded-sm px-2 font-medium transition-colors duration-150 motion-reduce:transition-none",
              size === "sm" ? "h-6 text-xs" : "h-7 text-xs",
              active ? "bg-surface-3 text-fg" : "text-fg-2 hover:text-fg",
            )}
          >
            {option.icon}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** 骨架块:加载态用,形状对齐最终布局 */
export function Skeleton({
  className,
  style,
}: {
  className?: string;
  style?: { animationDelay?: string; left?: string; width?: string };
}) {
  return (
    <div
      aria-hidden="true"
      className={cn("animate-pulse rounded-md bg-surface-3 motion-reduce:animate-none", className)}
      style={style}
    />
  );
}

/** 键值字段(标题 + 内容),用于检视器的元信息 */
export function Field({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <dt className="text-2xs text-fg-3">{label}</dt>
      <dd className="mt-0.5 truncate text-xs text-fg-2">{children}</dd>
    </div>
  );
}

/**
 * 进度条:细条 + 可选文字(评测跑批进度「completed / total」)。
 * value / max 任一不是有效数字时显示不确定态(来回移动的高亮)。
 */
export function Progress({
  value,
  max,
  label,
  tone = "accent",
  className,
}: {
  value: number;
  max: number;
  label?: ReactNode;
  tone?: "accent" | "ok" | "danger";
  className?: string;
}) {
  const valid = Number.isFinite(value) && Number.isFinite(max) && max > 0;
  const pct = valid ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  const fillClass = { accent: "bg-accent", ok: "bg-ok", danger: "bg-danger" }[tone];
  return (
    <div className={cn("min-w-0", className)}>
      {label && <div className="mb-1 flex items-center justify-between gap-2 text-2xs text-fg-3">{label}</div>}
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={valid ? max : undefined}
        aria-valuenow={valid ? value : undefined}
        aria-label={typeof label === "string" ? label : "进度"}
        className="h-1.5 w-full overflow-hidden rounded-full bg-surface-3"
      >
        {valid ? (
          <div className={cn("h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none", fillClass)} style={{ width: `${pct}%` }} />
        ) : (
          <div className="h-full w-1/3 animate-progress rounded-full bg-accent motion-reduce:animate-none" />
        )}
      </div>
    </div>
  );
}
