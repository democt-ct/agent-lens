/** 工具 / 检索 / 编排类 Span 的输入输出:先按结构渲染成键值卡片或列表,可一键切到原始 JSON。 */

import { useMemo, useState } from "react";
import { cn } from "../lib/cn";
import { ExpandableText } from "./ChatMessages";
import { IconCode, IconList } from "./icons";
import JsonView, { stringifyValue } from "./JsonView";
import { CopyButton, Segmented } from "./ui";

type ShapeKind = "empty" | "text" | "scalar" | "list" | "object" | "json";

interface Shape {
  kind: ShapeKind;
  /** 展示在标题旁的规模说明,如 "3 个字段" */
  label: string;
  /** 能不能用更易读的方式呈现(可以的话才提供"键值 / 原始 JSON"切换) */
  summarizable: boolean;
}

const isPrimitive = (value: unknown): boolean =>
  value === null || ["string", "number", "boolean"].includes(typeof value);

/** 判断一个值适合用什么方式展示 */
export function describeShape(value: unknown): Shape {
  if (value === null || value === undefined) {
    return { kind: "empty", label: "未记录", summarizable: false };
  }
  if (typeof value === "string") {
    return { kind: "text", label: `${value.length} 字符`, summarizable: true };
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return {
      kind: "scalar",
      label: typeof value === "number" ? "数字" : "布尔值",
      summarizable: true,
    };
  }
  if (Array.isArray(value)) {
    const primitives = value.every(isPrimitive);
    return { kind: primitives ? "list" : "json", label: `${value.length} 项`, summarizable: primitives };
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return { kind: "empty", label: "空对象", summarizable: false };
  return { kind: "object", label: `${entries.length} 个字段`, summarizable: true };
}

/** 对象里某个字段的值:短的就地显示,长的嵌套结构放进小 JSON 块 */
function FieldValue({ value }: { value: unknown }) {
  if (typeof value === "string") return <ExpandableText text={value} />;
  if (value === null) return <span className="font-mono text-xs text-fg-3">null</span>;
  if (typeof value === "number" || typeof value === "boolean") {
    return <span className="font-mono text-xs text-fg">{String(value)}</span>;
  }
  if (Array.isArray(value) && value.every(isPrimitive) && value.join(", ").length <= 80) {
    return <span className="font-mono text-xs text-fg-2">{stringifyValue(value).replace(/\s+/g, " ")}</span>;
  }
  return <JsonView value={value} maxHeight={200} className="bg-surface" />;
}

export function KeyValueView({ value, shape }: { value: unknown; shape: Shape }) {
  switch (shape.kind) {
    case "text":
      return (
        <div className="rounded-md border border-line bg-surface-2 px-3 py-2.5">
          <ExpandableText text={value as string} />
        </div>
      );
    case "scalar":
      return (
        <p className="inline-block rounded-md border border-line bg-surface-2 px-3 py-1.5 font-mono text-xs text-fg">
          {String(value)}
        </p>
      );
    case "list":
      return (
        <ul className="divide-y divide-line overflow-hidden rounded-md border border-line bg-surface-2">
          {(value as unknown[]).map((item, index) => (
            <li key={index} className="px-3 py-2 text-sm leading-6 break-words whitespace-pre-wrap text-fg">
              {isPrimitive(item) ? String(item) : stringifyValue(item)}
            </li>
          ))}
        </ul>
      );
    case "object":
      return (
        <dl className="divide-y divide-line overflow-hidden rounded-md border border-line bg-surface-2">
          {Object.entries(value as Record<string, unknown>).map(([key, field]) => (
            <div
              key={key}
              className="grid grid-cols-[minmax(72px,30%)_minmax(0,1fr)] gap-3 px-3 py-2 transition-colors hover:bg-surface-3/50 motion-reduce:transition-none"
            >
              <dt className="truncate pt-0.5 font-mono text-xs text-fg-3" title={key}>
                {key}
              </dt>
              <dd className="min-w-0 text-sm leading-6 text-fg">
                <FieldValue value={field} />
              </dd>
            </div>
          ))}
        </dl>
      );
    default:
      return <JsonView value={value} />;
  }
}

/** 一块输入或输出:标题 + 规模 + 视图切换 + 复制,下面是键值视图或原始 JSON */
export function DataSection({
  title,
  value,
  raw = false,
}: {
  title: string;
  value: unknown;
  /** 一开始就用原始 JSON 展示 */
  raw?: boolean;
}) {
  const shape = useMemo(() => describeShape(value), [value]);
  const text = useMemo(() => stringifyValue(value), [value]);
  const [view, setView] = useState<"kv" | "raw">(raw ? "raw" : "kv");

  return (
    <section>
      <div className="flex min-h-7 items-center gap-2">
        <h3 className="text-xs font-semibold text-fg">{title}</h3>
        <span className="text-2xs text-fg-3">{shape.label}</span>
        <div className="ml-auto flex items-center gap-1.5">
          {shape.summarizable && (
            <Segmented
              label={`${title}的展示方式`}
              size="sm"
              value={view}
              onChange={(next) => setView(next)}
              options={[
                { value: "kv", label: "键值", icon: <IconList size={12} /> },
                { value: "raw", label: "原始 JSON", icon: <IconCode size={12} /> },
              ]}
            />
          )}
          <CopyButton value={text} label={`复制${title}`} size="sm" />
        </div>
      </div>
      <div className={cn("mt-2", shape.kind === "empty" && "mt-1.5")}>
        {shape.kind === "empty" ? (
          <p className="rounded-md border border-dashed border-line px-3 py-3 text-xs text-fg-3">没有记录</p>
        ) : view === "raw" ? (
          <JsonView value={value} />
        ) : (
          <KeyValueView value={value} shape={shape} />
        )}
      </div>
    </section>
  );
}
