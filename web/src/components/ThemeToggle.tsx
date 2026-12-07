/** 顶栏的主题切换:自动(跟随系统)→ 浅色 → 深色,循环切换,选择会存下来。 */

import { useTheme } from "../lib/useTheme";
import { IconMonitor, IconMoon, IconSun } from "./icons";
import { IconButton } from "./ui";

const MODE_NAME = { system: "自动", light: "浅色", dark: "深色" } as const;

export default function ThemeToggle() {
  const { preference, resolved, toggle } = useTheme();

  const Icon = preference === "system" ? IconMonitor : resolved === "dark" ? IconMoon : IconSun;
  const current =
    preference === "system" ? `自动（当前${MODE_NAME[resolved]}）` : MODE_NAME[preference];
  const label = `主题：${current}，点击切换`;

  return (
    <IconButton label={label} onClick={toggle}>
      <Icon size={16} />
    </IconButton>
  );
}
