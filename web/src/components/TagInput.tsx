/** 标签输入:一串可增删的小标签(工具名等)。回车 / 逗号添加,退格删最后一个。 */

import { useState, type KeyboardEvent } from "react";
import { cn } from "../lib/cn";
import { IconX } from "./icons";

/** 分隔符:中英文逗号、分号、换行都能把一串文字拆成多个标签 */
const SPLIT_RE = /[,，;；\n]/;

export function TagInput({
  id,
  value,
  onChange,
  placeholder = "输入后按回车添加",
  disabled,
  invalid,
  className,
}: {
  id?: string;
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  className?: string;
}) {
  const [pending, setPending] = useState("");

  const commit = (raw: string) => {
    const parts = raw
      .split(SPLIT_RE)
      .map((part) => part.trim())
      .filter(Boolean);
    if (parts.length === 0) {
      setPending("");
      return;
    }
    const next = [...value];
    for (const part of parts) if (!next.includes(part)) next.push(part);
    onChange(next);
    setPending("");
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return;
    if (event.key === "Enter" || SPLIT_RE.test(event.key)) {
      event.preventDefault();
      commit(pending);
    } else if (event.key === "Backspace" && pending === "" && value.length > 0) {
      onChange(value.slice(0, -1));
    }
  };

  return (
    <div
      className={cn(
        "flex min-h-8 w-full flex-wrap items-center gap-1 rounded-md border bg-surface px-2 py-1 transition-colors focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/25 motion-reduce:transition-none",
        invalid ? "border-danger/60" : "border-line hover:border-line-strong",
        disabled && "opacity-60",
        className,
      )}
    >
      {value.map((tag) => (
        <span
          key={tag}
          className="inline-flex h-6 max-w-full items-center gap-1 rounded-sm bg-surface-3 pl-1.5 pr-0.5 font-mono text-xs text-fg"
        >
          <span className="truncate">{tag}</span>
          {!disabled && (
            <button
              type="button"
              aria-label={`移除 ${tag}`}
              onClick={() => onChange(value.filter((item) => item !== tag))}
              className="flex size-4.5 shrink-0 items-center justify-center rounded-sm text-fg-3 transition-colors hover:bg-line hover:text-fg motion-reduce:transition-none"
            >
              <IconX size={11} />
            </button>
          )}
        </span>
      ))}
      <input
        id={id}
        type="text"
        value={pending}
        disabled={disabled}
        onChange={(event) => setPending(event.target.value)}
        onKeyDown={onKeyDown}
        onBlur={() => pending.trim() && commit(pending)}
        placeholder={value.length === 0 ? placeholder : ""}
        aria-invalid={invalid ? true : undefined}
        className="h-6 min-w-[120px] flex-1 bg-transparent text-sm text-fg outline-none placeholder:text-fg-3"
      />
    </div>
  );
}
