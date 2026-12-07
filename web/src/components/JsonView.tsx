/** 轻量 JSON 语法高亮:一个正则切词就够,不引第三方库。内容太长时退回纯文本,保证不卡。 */

import { useMemo, useState } from "react";
import { cn } from "../lib/cn";

/** 超过这个长度就不做高亮(纯文本展示),避免一次渲染上万个节点 */
const MAX_HIGHLIGHT_CHARS = 150_000;
/** 每行高度(px),用来判断默认高度放不放得下 */
const LINE_HEIGHT = 20;

type TokenType = "key" | "str" | "num" | "bool" | "null" | "punct";
interface Token {
  type: TokenType | "plain";
  text: string;
}

const TOKEN_CLASS: Record<TokenType, string> = {
  key: "text-json-key",
  str: "text-json-str",
  num: "text-json-num",
  bool: "text-json-bool",
  null: "text-json-bool",
  punct: "text-json-punct",
};

// 依次匹配:字符串(后面跟冒号的是键) / 数字 / true|false|null / 标点
const TOKEN_RE = /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|([{}[\],:])/g;

/** 任意值 → 缩进两格的 JSON 文本;循环引用等极端情况退回 String() */
export function stringifyValue(value: unknown): string {
  if (value === undefined) return "";
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

/** 切词:相邻的同类型片段合并,减少 DOM 节点数 */
export function tokenizeJson(text: string): Token[] {
  const tokens: Token[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  const push = (type: Token["type"], slice: string) => {
    const prev = tokens[tokens.length - 1];
    if (prev && prev.type === type) prev.text += slice;
    else tokens.push({ type, text: slice });
  };
  TOKEN_RE.lastIndex = 0;
  while ((match = TOKEN_RE.exec(text)) !== null) {
    if (match.index > last) push("plain", text.slice(last, match.index));
    if (match[1] !== undefined) {
      push(match[2] ? "key" : "str", match[1]);
      if (match[2]) push("punct", match[2]);
    } else if (match[3] !== undefined) {
      push("num", match[3]);
    } else if (match[4] !== undefined) {
      push(match[4] === "null" ? "null" : "bool", match[4]);
    } else if (match[5] !== undefined) {
      push("punct", match[5]);
    }
    last = TOKEN_RE.lastIndex;
  }
  if (last < text.length) push("plain", text.slice(last));
  return tokens;
}

/** 没有内容时的占位块 */
export function EmptyValue({ text = "没有记录" }: { text?: string }) {
  return (
    <p className="rounded-md border border-dashed border-line px-3 py-3 text-xs text-fg-3">{text}</p>
  );
}

/** JSON 展示块:语法高亮 + 限高滚动 + 过长时"展开全部" */
export default function JsonView({
  value,
  className,
  maxHeight = 288,
}: {
  value: unknown;
  className?: string;
  /** 折叠状态下的最大高度(px) */
  maxHeight?: number;
}) {
  const text = useMemo(() => stringifyValue(value), [value]);
  const lines = useMemo(() => text.split("\n").length, [text]);
  const tokens = useMemo(
    () => (text.length > MAX_HIGHLIGHT_CHARS ? null : tokenizeJson(text)),
    [text],
  );
  const [expanded, setExpanded] = useState(false);

  if (value === null || value === undefined || text === "" || text === "undefined") {
    return <EmptyValue />;
  }

  const overflows = lines * LINE_HEIGHT + 24 > maxHeight;

  return (
    <div className={cn("relative overflow-hidden rounded-md border border-line bg-surface-2", className)}>
      <pre
        className="overflow-auto p-3 font-mono text-xs leading-5 whitespace-pre text-fg"
        style={{ maxHeight: expanded ? undefined : maxHeight }}
      >
        {tokens
          ? tokens.map((token, index) =>
              token.type === "plain" ? (
                token.text
              ) : (
                <span key={index} className={TOKEN_CLASS[token.type]}>
                  {token.text}
                </span>
              ),
            )
          : text}
      </pre>
      {overflows && !expanded && (
        <>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-linear-to-t from-surface-2 to-transparent"
          />
          <button
            type="button"
            onClick={() => setExpanded(true)}
            className="absolute inset-x-0 bottom-1 py-1 text-center text-2xs font-medium text-accent hover:underline"
          >
            展开全部({lines} 行)
          </button>
        </>
      )}
      {expanded && (
        <button
          type="button"
          onClick={() => setExpanded(false)}
          className="w-full border-t border-line py-1.5 text-center text-2xs text-fg-3 transition-colors hover:bg-surface-3 hover:text-fg motion-reduce:transition-none"
        >
          收起
        </button>
      )}
    </div>
  );
}
