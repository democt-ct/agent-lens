/** 全局布局:顶栏(品牌 + 三项导航 + 主题切换);URL 带 ?embed=1 时只渲染页面内容,供抽屉内嵌。 */

import { NavLink, Outlet } from "react-router-dom";
import { cn } from "../lib/cn";
import { useEmbed } from "../lib/hooks";
import { IconLens } from "./icons";
import ThemeToggle from "./ThemeToggle";

/** 页面内容容器:全宽工具型布局,超宽屏封顶 1600px */
export const CONTAINER = "mx-auto w-full max-w-[1600px] px-gutter";

/** 给内部跳转路径带上当前查询串(如 ?embed=1),保证内嵌模式下跳转不丢参数 */
export function withSearch(path: string, search: string): string {
  if (!search) return path;
  return `${path}${path.includes("?") ? "&" : "?"}${search.replace(/^\?/, "")}`;
}

/** 顶栏导航三项;详情页(/traces/:id 等)也点亮所属栏目 */
const NAV_ITEMS: Array<{ to: string; label: string }> = [
  { to: "/traces", label: "追踪列表" },
  { to: "/datasets", label: "数据集" },
  { to: "/experiments", label: "评测实验" },
];

export default function Layout() {
  const embed = useEmbed();

  if (embed) {
    // 内嵌模式:不渲染顶栏,也不渲染任何返回链接
    return (
      <main className={cn(CONTAINER, "py-4")}>
        <Outlet />
      </main>
    );
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-30 border-b border-line bg-surface/90 backdrop-blur-md supports-[backdrop-filter]:bg-surface/80">
        <div className={cn(CONTAINER, "flex h-12 items-center gap-6")}>
          <NavLink to="/traces" className="flex shrink-0 items-center gap-2 text-fg" aria-label="AgentLens 首页">
            <span className="text-accent">
              <IconLens size={20} />
            </span>
            <span className="text-base font-semibold tracking-tight">AgentLens</span>
          </NavLink>
          <nav aria-label="主导航" className="flex min-w-0 items-center gap-1 overflow-x-auto text-sm">
            {NAV_ITEMS.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) =>
                  cn(
                    "rounded-md whitespace-nowrap px-2.5 py-1 transition-colors duration-150 motion-reduce:transition-none",
                    isActive ? "bg-surface-3 font-medium text-fg" : "text-fg-2 hover:bg-surface-2 hover:text-fg",
                  )
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <ThemeToggle />
          </div>
        </div>
      </header>
      <main className={cn(CONTAINER, "flex-1 py-5")}>
        <Outlet />
      </main>
    </div>
  );
}
