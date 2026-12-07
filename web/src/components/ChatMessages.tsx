/** 模型调用的消息渲染:input 里的 messages 变成对话气泡(带角色标签),输出作为"模型输出"气泡。 */

import { useState, type ComponentType } from "react";
import { cn } from "../lib/cn";
import { IconBot, IconInfo, IconUser, IconWrench, type IconProps } from "./icons";
import { stringifyValue } from "./JsonView";

export interface ChatMessage {
  role: string;
  content: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 消息内容 → 纯文本:支持字符串、多模态分段数组、其他结构(转 JSON) */
function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (isRecord(part)) {
          if (typeof part.text === "string") return part.text;
          if (typeof part.type === "string") {
            return `[${part.type === "image_url" || part.type === "image" ? "图片" : part.type}]`;
          }
        }
        return part === null || part === undefined ? "" : String(part);
      })
      .filter(Boolean)
      .join("\n");
  }
  if (content === null || content === undefined) return "";
  return stringifyValue(content);
}

/**
 * 把 input 解析成消息列表。
 * 认三种写法:messages 数组、带 messages 字段的对象、单个字符串(当作一条用户消息)。
 * 不是消息结构时返回 null,交给通用的键值视图。
 */
export function parseMessages(input: unknown): ChatMessage[] | null {
  let list: unknown = input;
  if (typeof input === "string") {
    return input.trim() ? [{ role: "user", content: input }] : null;
  }
  if (isRecord(input) && Array.isArray(input.messages)) list = input.messages;
  if (!Array.isArray(list) || list.length === 0) return null;
  const messages: ChatMessage[] = [];
  for (const item of list) {
    if (!isRecord(item) || typeof item.role !== "string") return null;
    messages.push({ role: item.role, content: contentToText(item.content) });
  }
  return messages;
}

/** 长文本:默认最多显示 8 行,超出时提供"展开全部" */
export function ExpandableText({
  text,
  className,
  lines = 8,
}: {
  text: string;
  className?: string;
  lines?: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const long = text.length > 600 || text.split("\n").length > lines;
  const body = (
    <p
      className={cn("min-w-0 break-words whitespace-pre-wrap", className ?? "text-sm leading-6")}
      style={
        expanded || !long
          ? undefined
          : { WebkitLineClamp: lines, display: "-webkit-box", WebkitBoxOrient: "vertical", overflow: "hidden" }
      }
    >
      {text}
    </p>
  );
  if (!long) return body;
  return (
    <div className="min-w-0">
      {body}
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        className="mt-1 text-2xs font-medium text-accent hover:underline"
      >
        {expanded ? "收起" : "展开全部"}
      </button>
    </div>
  );
}

type MessageKind = "note" | "left" | "right" | "mono";

const ROLE_META: Record<string, { label: string; Icon: ComponentType<IconProps>; kind: MessageKind }> = {
  system: { label: "系统", Icon: IconInfo, kind: "note" },
  developer: { label: "开发者", Icon: IconInfo, kind: "note" },
  user: { label: "用户", Icon: IconUser, kind: "right" },
  assistant: { label: "助手", Icon: IconBot, kind: "left" },
  tool: { label: "工具结果", Icon: IconWrench, kind: "mono" },
  function: { label: "函数结果", Icon: IconWrench, kind: "mono" },
};

function bubbleClass(kind: MessageKind, accent: boolean): string {
  switch (kind) {
    case "note":
      return "rounded-md border border-dashed border-line bg-surface-2 text-fg-2";
    case "right":
      return "rounded-lg rounded-tr-sm border border-accent-border bg-accent-soft";
    case "mono":
      return cn(
        "rounded-md border bg-surface-3 font-mono text-xs leading-5",
        accent ? "border-accent-border" : "border-line",
      );
    default:
      return cn(
        "rounded-lg rounded-tl-sm border",
        accent ? "border-accent-border bg-accent-soft" : "border-line bg-surface-2",
      );
  }
}

function Message({
  role,
  content,
  accent = false,
  mono = false,
}: {
  role: string;
  content: string;
  /** 模型输出:用强调色描边,和输入里的消息区分开 */
  accent?: boolean;
  /** 结构化输出:等宽字体的代码块样式 */
  mono?: boolean;
}) {
  const meta = ROLE_META[role] ?? { label: role, Icon: IconInfo, kind: "left" as MessageKind };
  const kind: MessageKind = mono ? "mono" : meta.kind;
  const Icon = meta.Icon;

  return (
    <div className={cn("flex flex-col", kind === "right" && "items-end")}>
      <div
        className={cn(
          "mb-1 flex items-center gap-1.5 text-2xs text-fg-3",
          kind === "right" && "flex-row-reverse",
          accent && "font-medium text-accent",
        )}
      >
        <Icon size={12} />
        {accent ? "模型输出" : meta.label}
      </div>
      <div
        className={cn("min-w-0 max-w-[94%] px-3 py-2 text-fg", bubbleClass(kind, accent), !mono && "text-sm")}
      >
        <ExpandableText text={content} className={mono ? "font-mono text-xs leading-5" : undefined} />
      </div>
    </div>
  );
}

export default function ChatMessages({
  messages,
  output,
}: {
  messages: ChatMessage[];
  output: unknown;
}) {
  const outputIsText = typeof output === "string";
  const outputText =
    output === null || output === undefined ? "" : outputIsText ? output : stringifyValue(output);

  return (
    <div className="space-y-3 px-4 py-3">
      {messages.map((message, index) => (
        <Message key={index} role={message.role} content={message.content} />
      ))}
      {outputText ? (
        <Message role="assistant" content={outputText} accent mono={!outputIsText} />
      ) : (
        <p className="text-xs text-fg-3">这次调用没有记录输出文本。</p>
      )}
    </div>
  );
}
