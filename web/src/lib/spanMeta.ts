/** Span 类型的展示元信息:中文名与配色。类名必须写成字面量,Tailwind 才能扫描到。 */

/** 四种已知类型;不在表里的类型按中性色处理 */
export const TYPE_LABEL: Record<string, string> = {
  llm: "模型调用",
  tool: "工具调用",
  retrieval: "检索",
  chain: "编排",
};

/** 类型 → 时间条颜色 */
const TYPE_BAR: Record<string, string> = {
  llm: "bg-type-llm",
  tool: "bg-type-tool",
  retrieval: "bg-type-retrieval",
  chain: "bg-type-chain",
};

/** 类型 → 徽标(底色 + 文字色) */
const TYPE_BADGE: Record<string, string> = {
  llm: "bg-type-llm-soft text-type-llm-fg",
  tool: "bg-type-tool-soft text-type-tool-fg",
  retrieval: "bg-type-retrieval-soft text-type-retrieval-fg",
  chain: "bg-type-chain-soft text-type-chain-fg",
};

export function typeLabel(type: string): string {
  return TYPE_LABEL[type] ?? type;
}

export function typeBarClass(type: string): string {
  return TYPE_BAR[type] ?? "bg-type-chain";
}

export function typeBadgeClass(type: string): string {
  return TYPE_BADGE[type] ?? "bg-surface-3 text-fg-2";
}

/** 小图表的分类色(按模型拆成本等),最多 5 类,超出后循环使用 */
export const CATEGORY_FILLS = ["bg-cat-1", "bg-cat-2", "bg-cat-3", "bg-cat-4", "bg-cat-5"];

export function categoryFill(index: number): string {
  return CATEGORY_FILLS[index % CATEGORY_FILLS.length];
}
