/** 拼接类名：过滤掉 false / null / undefined，避免出现多余空格。 */
export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}
