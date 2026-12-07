/** 表单小件:统一的输入框 / 下拉 / 多行文本 / 开关,标题 + 控件 + 说明 + 错误。 */

import type {
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from "react";
import { cn } from "../lib/cn";

/** 所有控件共用的外观:6px 圆角、浅色底、聚焦青色环 */
export const controlClass =
  "h-8 w-full min-w-0 rounded-md border border-line bg-surface px-2.5 text-sm text-fg transition-colors placeholder:text-fg-3 hover:border-line-strong focus:border-accent focus:ring-2 focus:ring-accent/25 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none";

/** 多行文本在 controlClass 基础上改成自适应高度 */
export const textareaClass = cn(controlClass, "h-auto resize-y py-2 leading-5");

/** 字段外壳的公共属性 */
interface FieldShellProps {
  label: string;
  hint?: ReactNode;
  error?: string | null;
  /** label 右侧的附加内容(如「必填」) */
  extra?: ReactNode;
  className?: string;
}

/** 标题 + 控件 + 说明 / 错误 */
function FieldShell({
  label,
  hint,
  error,
  extra,
  className,
  children,
}: FieldShellProps & { children: ReactNode }) {
  return (
    <div className={cn("min-w-0", className)}>
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <span className="text-xs font-medium text-fg-2">{label}</span>
        {extra && <span className="text-2xs text-fg-3">{extra}</span>}
      </div>
      {children}
      {error ? (
        <p role="alert" className="mt-1 text-2xs text-danger-fg">
          {error}
        </p>
      ) : (
        hint && <p className="mt-1 text-2xs leading-4 text-fg-3">{hint}</p>
      )}
    </div>
  );
}

export function TextField({
  label,
  hint,
  error,
  extra,
  className,
  ...rest
}: FieldShellProps & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <FieldShell label={label} hint={hint} error={error} extra={extra} className={className}>
      <input {...rest} className={controlClass} aria-invalid={error ? true : undefined} />
    </FieldShell>
  );
}

export function TextArea({
  label,
  hint,
  error,
  extra,
  className,
  ...rest
}: FieldShellProps & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <FieldShell label={label} hint={hint} error={error} extra={extra} className={className}>
      <textarea {...rest} className={textareaClass} aria-invalid={error ? true : undefined} />
    </FieldShell>
  );
}

export function SelectField({
  label,
  hint,
  error,
  extra,
  className,
  children,
  ...rest
}: FieldShellProps & SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <FieldShell label={label} hint={hint} error={error} extra={extra} className={className}>
      <div className="relative">
        <select {...rest} className={cn(controlClass, "appearance-none pr-8")}>
          {children}
        </select>
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-fg-3"
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </span>
      </div>
    </FieldShell>
  );
}

/** 开关行:左侧标题 + 说明,右侧是原生 checkbox(样式化成小开关) */
export function Toggle({
  label,
  description,
  checked,
  onChange,
  disabled,
}: {
  label: ReactNode;
  description?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-start justify-between gap-3 py-2",
        disabled && "cursor-not-allowed opacity-60",
      )}
    >
      <span className="min-w-0">
        <span className="block text-xs font-medium text-fg">{label}</span>
        {description && (
          <span className="mt-0.5 block text-2xs leading-4 text-fg-3">{description}</span>
        )}
      </span>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className="peer sr-only"
      />
      <span
        aria-hidden="true"
        className={cn(
          "relative mt-0.5 h-5 w-9 shrink-0 rounded-full border transition-colors duration-150 motion-reduce:transition-none peer-focus-visible:ring-2 peer-focus-visible:ring-accent/40",
          checked ? "border-accent bg-accent" : "border-line-strong bg-surface-3",
        )}
      >
        <span
          className={cn(
            "absolute top-0.5 left-0.5 size-3.5 rounded-full bg-surface transition-transform duration-150 motion-reduce:transition-none",
            checked && "translate-x-4 bg-accent-fg",
          )}
        />
      </span>
    </label>
  );
}

/** 一组并排的字段(两列) */
export function FormRow({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("grid gap-4 sm:grid-cols-2", className)}>{children}</div>;
}
