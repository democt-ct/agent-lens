/** 主题偏好:跟随系统 / 浅色 / 深色,存 localStorage;实际主题写到 <html class="dark">。 */

import { useCallback, useEffect, useState } from "react";

export type ThemePreference = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

/** localStorage 键;index.html 里的启动脚本也读这个名字 */
export const THEME_STORAGE_KEY = "agentlens.theme";

const DARK_QUERY = "(prefers-color-scheme: dark)";

function readPreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === "light" || stored === "dark" || stored === "system") return stored;
  } catch {
    // 隐私模式下读不到存储,按"跟随系统"处理
  }
  return "system";
}

function systemPrefersDark(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(DARK_QUERY).matches
    : false;
}

/**
 * 主题状态。切换规则:每次点击都先切到与当前相反的外观;
 * 如果切过去的结果恰好等于系统偏好,就回到"跟随系统",这样系统以后变了还能跟着走。
 */
export function useTheme() {
  const [preference, setPreference] = useState<ThemePreference>(readPreference);
  const [systemDark, setSystemDark] = useState<boolean>(systemPrefersDark);

  useEffect(() => {
    const mq = window.matchMedia(DARK_QUERY);
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    setSystemDark(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const systemTheme: ResolvedTheme = systemDark ? "dark" : "light";
  const resolved: ResolvedTheme = preference === "system" ? systemTheme : preference;

  useEffect(() => {
    document.documentElement.classList.toggle("dark", resolved === "dark");
    try {
      localStorage.setItem(THEME_STORAGE_KEY, preference);
    } catch {
      // 存不了就只在本次会话生效
    }
  }, [preference, resolved]);

  const toggle = useCallback(() => {
    setPreference((current) => {
      const effective: ResolvedTheme = current === "system" ? systemTheme : current;
      const opposite: ResolvedTheme = effective === "dark" ? "light" : "dark";
      return opposite === systemTheme ? "system" : opposite;
    });
  }, [systemTheme]);

  return { preference, resolved, toggle };
}
