/** 通用小 hook:当前时间 / 媒体查询 / 元素宽度 / 内嵌模式。 */

import { useEffect, useRef, useState, type RefObject } from "react";
import { useSearchParams } from "react-router-dom";

/** 返回"现在",每隔 intervalMs 刷新一次,用于相对时间的自动更新 */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/** 是否匹配某个媒体查询(如 "(min-width: 1024px)"),随窗口变化更新 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(query).matches
      : false,
  );
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = (e: MediaQueryListEvent) => setMatches(e.matches);
    setMatches(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}

/** 监听元素宽度(ResizeObserver),用于按可用像素计算时间轴刻度 */
export function useElementWidth<T extends HTMLElement>(): [
  RefObject<T | null>,
  number,
] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setWidth(el.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/** URL 带 ?embed=1 时为内嵌模式:不渲染顶栏与返回按钮 */
export function useEmbed(): boolean {
  const [searchParams] = useSearchParams();
  return searchParams.get("embed") === "1";
}

/**
 * 固定间隔轮询(delayMs 为 null 时停)。页面切到后台时跳过这一次,回来再继续;
 * 用于评测详情页 / 列表页在 RUNNING 状态下每 2 秒刷新。
 */
export function useInterval(callback: () => void, delayMs: number | null): void {
  const saved = useRef(callback);
  useEffect(() => {
    saved.current = callback;
  }, [callback]);
  useEffect(() => {
    if (delayMs === null) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      saved.current();
    }, delayMs);
    return () => window.clearInterval(timer);
  }, [delayMs]);
}
