/** 瀑布图的纯计算部分:时间窗口、树拍平(带折叠与引导线信息)、时间轴刻度。 */

import type { SpanOut } from "../types";
import { formatAxisTime } from "./format";
import { countDescendants } from "./spanSummary";

export interface TimeWindow {
  start: number;
  end: number;
  total: number;
  /** 没有任何可用时间时为 false */
  valid: boolean;
}

export interface WaterfallRow {
  span: SpanOut;
  /** 根节点为 0 */
  depth: number;
  hasChildren: boolean;
  /** 折叠时隐藏的后代数量 */
  descendantCount: number;
  /** 是否是同级最后一个(决定引导线要不要继续往下画) */
  isLast: boolean;
  /** 各级祖先是否是其同级的最后一个,长度等于 depth */
  ancestorLast: readonly boolean[];
  /** 条的位置与宽度,0~1 的比例 */
  left: number;
  width: number;
  hasTime: boolean;
}

export interface Tick {
  /** 0~1 */
  ratio: number;
  ms: number;
  label: string;
}

function parseMs(iso: string | null): number {
  if (!iso) return NaN;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? NaN : t;
}

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/** 整条追踪的时间窗口:最早 start_time 到最晚 end_time */
export function computeTimeWindow(spans: SpanOut[]): TimeWindow {
  let start = Infinity;
  let end = -Infinity;
  const visit = (list: SpanOut[]) => {
    for (const span of list) {
      const startMs = parseMs(span.start_time);
      const endMs = parseMs(span.end_time);
      if (!Number.isNaN(startMs)) {
        start = Math.min(start, startMs);
        // 缺 end_time 时用 start + latency 兜底
        const candidate = !Number.isNaN(endMs) ? endMs : startMs + (span.latency_ms ?? 0);
        end = Math.max(end, candidate);
      } else if (!Number.isNaN(endMs)) {
        start = Math.min(start, endMs);
        end = Math.max(end, endMs);
      }
      visit(span.children);
    }
  };
  visit(spans);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end - start <= 0) {
    return { start: 0, end: 0, total: 0, valid: false };
  }
  return { start, end, total: end - start, valid: true };
}

/** 先序遍历拍平 Span 树;被折叠的节点只保留自己,不进入子树 */
export function flattenSpans(
  spans: SpanOut[],
  isCollapsed: (id: string) => boolean,
  window: TimeWindow,
): WaterfallRow[] {
  const rows: WaterfallRow[] = [];
  const walk = (list: SpanOut[], depth: number, ancestorLast: readonly boolean[]) => {
    list.forEach((span, index) => {
      const startMs = parseMs(span.start_time);
      const endMs = parseMs(span.end_time);
      const hasTime =
        window.valid && !Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs >= startMs;
      const left = hasTime ? clamp((startMs - window.start) / window.total, 0, 1) : 0;
      const width = hasTime ? clamp((endMs - startMs) / window.total, 0, 1 - left) : 0;
      rows.push({
        span,
        depth,
        hasChildren: span.children.length > 0,
        descendantCount: countDescendants(span),
        isLast: index === list.length - 1,
        ancestorLast,
        left,
        width,
        hasTime,
      });
      if (span.children.length && !isCollapsed(span.id)) {
        walk(span.children, depth + 1, [...ancestorLast, index === list.length - 1]);
      }
    });
  };
  walk(spans, 0, []);
  return rows;
}

const NICE_BASES = [1, 2, 5];

/**
 * 选一个"好看的"刻度步长(1 / 2 / 5 × 10^n):
 * 先要求 5~9 个刻度且间距够放文字;不行就放宽到 3~9 个;再不行就把总时长均分 4 段。
 */
function chooseStep(total: number, widthPx: number): number {
  const minGap = widthPx < 260 ? 34 : 52;
  const relaxedGap = 26;
  let relaxed: number | null = null;
  for (let exp = -3; exp <= 12; exp++) {
    for (const base of NICE_BASES) {
      const step = base * 10 ** exp;
      const count = Math.floor(total / step + 1e-9) + 1;
      if (count > 9) continue;
      if (count < 3) return relaxed ?? total / 4;
      const gap = (step / total) * widthPx;
      if (count >= 5 && gap >= minGap) return step;
      if (relaxed === null && gap >= relaxedGap) relaxed = step;
    }
  }
  return relaxed ?? total / 4;
}

/** 终点刻度与最后一个整刻度之间至少留这么多像素,否则文字会叠在一起 */
const END_TICK_MIN_GAP_PX = 48;

/**
 * 时间轴刻度:数量自适应 5~10 个,文字是"从追踪起点经过的时间"。
 * 末端如果不是整刻度,按剩余像素决定是补一个终点刻度,还是替换掉最后一个整刻度。
 */
export function computeTicks(total: number, widthPx: number): Tick[] {
  if (!(total > 0) || !(widthPx > 0)) return [];
  const step = chooseStep(total, widthPx);
  const ticks: Tick[] = [];
  for (let ms = 0; ms <= total + step * 1e-6; ms += step) {
    ticks.push({ ratio: ms / total, ms, label: formatAxisTime(ms, step) });
  }
  const last = ticks[ticks.length - 1];
  if (!last) return ticks;
  // 末端如果不是整刻度:空间够就补一个终点刻度;太近会叠字,则用它替换最后一个整刻度
  const endTick: Tick = { ratio: 1, ms: total, label: formatAxisTime(total, step) };
  const gapPx = ((total - last.ms) / total) * widthPx;
  if (gapPx >= END_TICK_MIN_GAP_PX) {
    if (ticks.length < 10) ticks.push(endTick);
  } else if (gapPx > 0.5) {
    ticks[ticks.length - 1] = endTick;
  }
  return ticks;
}
