/** 展示格式化工具：时间 / 耗时 / 成本 / tokens / ID。空值统一显示 "-"。 */

export const EMPTY = "-";

const MS_DAY = 86_400_000;

const pad = (n: number): string => String(n).padStart(2, "0");

function toDate(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

const startOfDay = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** ISO 时间 → "YYYY-MM-DD HH:mm:ss"（浏览器本地时区）；无效值返回 "-" */
export function formatTime(iso: string | null | undefined): string {
  const d = toDate(iso);
  if (!d) return EMPTY;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(
    d.getMinutes(),
  )}:${pad(d.getSeconds())}`;
}

/** ISO 时间 → "HH:mm:ss.SSS"，带毫秒，用于 Span 的起止时刻 */
export function formatClock(iso: string | null | undefined): string {
  const d = toDate(iso);
  if (!d) return EMPTY;
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${String(
    d.getMilliseconds(),
  ).padStart(3, "0")}`;
}

/** 相对时间（中文）：刚刚 / N 分钟前 / N 小时前 / 昨天 HH:mm / N 天前 / MM-DD HH:mm */
export function formatRelativeTime(iso: string | null | undefined, now: number = Date.now()): string {
  const d = toDate(iso);
  if (!d) return EMPTY;
  const diff = Math.max(0, now - d.getTime());
  const seconds = Math.floor(diff / 1000);
  if (seconds < 45) return "刚刚";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24 && startOfDay(d) === startOfDay(new Date(now))) return `${hours} 小时前`;
  const days = Math.round((startOfDay(new Date(now)) - startOfDay(d)) / MS_DAY);
  if (days === 1) return `昨天 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (days < 7) return `${days} 天前`;
  if (d.getFullYear() === new Date(now).getFullYear()) {
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  return formatTime(iso);
}

/** 耗时：<1 ms / 123 ms / 1.23 s / 85.2 s / 1.25 h（超过 1 分钟保持紧凑写法，方便放进 KPI 格） */
export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return EMPTY;
  if (ms < 1) return "<1 ms";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)} s`;
  if (ms < 3_600_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${(ms / 3_600_000).toFixed(2)} h`;
}

/** 把耗时拆成「数值 + 单位」，KPI 里单位用小一号字 */
export function splitDuration(ms: number | null | undefined): { value: string; unit: string } | null {
  const text = formatDuration(ms);
  const idx = text.lastIndexOf(" ");
  if (idx < 0) return null;
  return { value: text.slice(0, idx), unit: text.slice(idx + 1) };
}

/** 成本：小于 1 美元保留 6 位小数（"$0.001111"），更大的保留 4 位并加千分位 */
export function formatCost(usd: number | null | undefined): string {
  if (usd === null || usd === undefined || !Number.isFinite(usd)) return EMPTY;
  if (usd === 0) return "$0";
  const digits = Math.abs(usd) >= 1 ? 4 : 6;
  return `$${usd.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

/** tokens 数量：带千分位，如 "2,500"；0 正常显示 */
export function formatTokens(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return EMPTY;
  return n.toLocaleString("en-US");
}

/** 占比：0 → "0%"，≥10% 取整，否则保留 1 位小数 */
export function formatPercent(ratio: number | null | undefined): string {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return EMPTY;
  const pct = ratio * 100;
  if (pct === 0) return "0%";
  return `${pct >= 10 ? Math.round(pct) : pct.toFixed(1)}%`;
}

/** 时间轴游标处的时刻：从追踪起点算起经过了多久 */
export function formatElapsed(ms: number): string {
  if (!Number.isFinite(ms)) return EMPTY;
  if (ms < 1000) return `${ms.toFixed(0)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

/** 时间轴刻度文字：步长小于 1 秒用毫秒，否则用秒，小数位数跟着步长走 */
export function formatAxisTime(ms: number, stepMs: number): string {
  if (ms < 1000 && stepMs < 1000) return `${Math.round(ms)} ms`;
  const decimals = stepMs % 1000 === 0 ? 0 : stepMs >= 100 ? 1 : 2;
  return `${(ms / 1000).toFixed(decimals)} s`;
}

/** 长 ID 截断：前 8 位 + … + 后 4 位；完整值放在 title / 复制按钮里 */
export function shortId(id: string | null | undefined): string {
  if (!id) return EMPTY;
  return id.length <= 14 ? id : `${id.slice(0, 8)}…${id.slice(-4)}`;
}

/** 粗略估算文字宽度（px）：CJK 按一个字宽，其余按 0.58em；用来判断条内放不放得下文字 */
export function estimateTextWidth(text: string, fontSize: number): number {
  let width = 0;
  for (const ch of text) width += ch.charCodeAt(0) > 0x2e7f ? fontSize : fontSize * 0.58;
  return width;
}

/* ───────────────────────── 评测页用的格式 ───────────────────────── */

/** 带符号的占比差："+12.5%" / "-8.0%" / "0.0%"（通过率、得分、幻觉率的变化量） */
export function formatSignedPercent(ratio: number | null | undefined): string {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return EMPTY;
  const pct = ratio * 100;
  const body = Math.abs(pct) >= 10 ? Math.abs(pct).toFixed(1) : Math.abs(pct).toFixed(1);
  if (Math.abs(pct) < 0.05) return "0.0%";
  return `${pct > 0 ? "+" : "-"}${body}%`;
}

/** 得分等 0~1 的小数：固定两位，如 "0.85" */
export function formatScore(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return EMPTY;
  return value.toFixed(2);
}

/** 带符号的耗时差："+123 ms" / "-1.20 s" / "0 ms"（延迟变化） */
export function formatSignedDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return EMPTY;
  if (Math.abs(ms) < 0.5) return "0 ms";
  return `${ms > 0 ? "+" : "-"}${formatDuration(Math.abs(ms))}`;
}

/** 带符号的成本差："+$0.001234" / "-$0.000500" */
export function formatSignedCost(usd: number | null | undefined): string {
  if (usd === null || usd === undefined || !Number.isFinite(usd)) return EMPTY;
  if (usd === 0) return "$0";
  return `${usd > 0 ? "+" : "-"}${formatCost(Math.abs(usd))}`;
}

/** 带符号的数字差（步数、题数）："+2" / "-1" / "0" */
export function formatSignedNumber(value: number | null | undefined, digits = 0): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return EMPTY;
  if (value === 0) return "0";
  return `${value > 0 ? "+" : "-"}${Math.abs(value).toFixed(digits)}`;
}
