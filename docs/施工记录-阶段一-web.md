# 施工记录 · 阶段一 · 网页(web/)

日期:2026-11-24
模块:`web/`(Vite 7 + React 19 + TypeScript 5.9 + Tailwind v4 + react-router-dom 7)
依据:`docs/契约-API-v1.md` §1.3 / §1.4 / §1.5 / §4

## 一、新建文件清单(共 18 个,全部 UTF-8 无 BOM)

| 文件 | 内容 |
| --- | --- |
| `web/package.json` | 依赖全 caret;scripts:dev / build(`tsc -b && vite build`)/ preview(`vite preview --port 4173`) |
| `web/index.html` | `lang="zh-CN"`,标题 AgentLens,`#root` 挂载点 |
| `web/vite.config.ts` | react 插件 + @tailwindcss/vite 插件;`server.proxy["/api"] = "http://127.0.0.1:8000"`;无 tailwind.config.js / postcss.config.js |
| `web/tsconfig.json` | solution 文件,references → tsconfig.app.json |
| `web/tsconfig.app.json` | strict 全开,noEmit,include `src/` |
| `web/src/main.tsx` | StrictMode + BrowserRouter 入口 |
| `web/src/App.tsx` | `/` → 重定向 `/traces`(保留查询串);`/traces`、`/traces/:id` 套 Layout;兜底路由 |
| `web/src/index.css` | `@import "tailwindcss";` + 中文字体栈 |
| `web/src/types.ts` | TraceOut / SpanOut(嵌套 children)/ ProjectOut / 列表与详情响应类型,与契约 §1.3/§1.4 字段一致 |
| `web/src/api.ts` | listTraces / getTrace / getProjects fetch 封装;网络失败、非 2xx(含 404 detail)抛中文 Error |
| `web/src/format.ts` | 时间 `toLocaleString("zh-CN")`;耗时 <1000ms → "123 ms",否则 "1.23 s";成本 `$0.000667`(toFixed(6));空值 "—" |
| `web/src/components/Layout.tsx` | 顶栏「AgentLens」+ 导航;`?embed=1` 时不渲染顶栏与返回链接;导出 `withSearch()` 让内部跳转保留查询串 |
| `web/src/components/Badge.tsx` | 类型徽标 llm=violet / tool=sky / retrieval=emerald / chain=slate;状态徽标 SUCCESS=绿 / ERROR=红 / TIMEOUT=橙 |
| `web/src/components/Waterfall.tsx` | 递归拍平 Span 树;顶部时间轴 0/25/50/75/100%;行 = [缩进+名称+类型徽标 260px | 条区 1fr | 耗时 80px];条 left%/width% 按 `(start_time − 最早 start_time) / 总时长` 真实计算;条色 llm=violet-500 / tool=sky-500 / retrieval=emerald-500 / chain=slate-400;ERROR/TIMEOUT 行名称与条变红/橙;min-width 2px;行是 button,选中 bg-violet-50、hover 变色 |
| `web/src/components/SpanInspector.tsx` | 名称/类型/模型/状态/起止时间/耗时/tokens/成本;输入、输出 JSON(`JSON.stringify(x, null, 2)`)可折叠,pre max-h-64 带滚动 |
| `web/src/pages/TracesPage.tsx` | 项目下拉(← /api/v1/projects)、状态下拉、关键词回车搜索;表格 7 列(时间/用户问题截断/状态/延迟/Tokens/成本/Span 数);点行跳详情(带查询串);上一页/下一页(limit 50,按 total 禁用);空状态「还没有数据,先运行 python test_mock_agent.py」;加载中「加载中……」、报错红字 + 重试按钮 |
| `web/src/pages/TraceDetailPage.tsx` | 摘要(trace id、状态、用户问题、最终输出可折叠、总耗时/总 Tokens/总成本/Span 数);左瀑布图 + 右检视器 grid 布局;数据到位默认选中第一个根 span;embed 时隐藏返回链接 |
| `web/src/vite-env.d.ts` | vite/client 类型引用 |

## 二、验证记录

环境:Windows 11,PowerShell 5.1.19041,Node 24 / npm 11(vendor 目录),工作目录 `D:\zhuomian\agent\agent-lens`。

1. **安装依赖**:`npm install --registry=https://registry.npmmirror.com --no-fund --no-audit`
   → `added 87 packages in 9s`,退出码 0。唯一警告:esbuild@0.28.2 的 postinstall 被 npm allowScripts 策略跳过,不影响构建(平台二进制走 optionalDependencies,后续 vite build 正常即为证)。

2. **构建**:`npm run build`(= `tsc -b && vite build`)
   → vite v7.3.8,`✓ 49 modules transformed`,`built in 758ms`;产物:
   - `web/dist/index.html` 0.40 kB(gzip 0.27 kB)
   - `web/dist/assets/index-DC-7hYlu.css` 13.49 kB(gzip 3.71 kB)
   - `web/dist/assets/index-ChCHRiS8.js` 278.52 kB(gzip 88.32 kB)
   退出码 0,`web/dist/` 下 index.html 与 assets/ 均存在。

3. **类型检查**:`npx tsc --noEmit -p tsconfig.app.json`
   → 退出码 0,零错误(strict + noUnusedLocals + noUnusedParameters 全开)。

4. **preview 冒烟**(未启动 uvicorn,纯前端验证):
   - `Start-Process npm.cmd -ArgumentList "run","preview","--","--port","4173" -PassThru -WindowStyle Hidden`(PID 记录在案),vite 正常启动,输出 `Local: http://localhost:4173/`。
   - `Invoke-WebRequest http://localhost:4173/` → **HTTP 200,397 字节,内容含 `id="root"` 节点(root-node: True)**。
   - 过程中发现:`http://127.0.0.1:4173/` 连接失败 —— 原因是 vite preview 默认只绑 `localhost`(本机解析为 IPv6 ::1),不绑 127.0.0.1;属 vite 默认行为,非代码缺陷。生产环境由 server/ 静态托管 dist(契约 §1.6),不受影响;如需本机回环 IPv4 访问,给 preview 加 `--host 127.0.0.1` 即可。
   - 清理:`taskkill /PID <pid> /T /F` 终止 6 个进程(npm.cmd → cmd.exe → node 全链),`Get-NetTCPConnection -LocalPort 4173` 确认端口已无监听("released")。

## 三、没做 / 有风险的地方

1. **未与真实服务端联调**:本轮未启动 uvicorn,列表/详情页的数据展示是按契约字段实现的静态逻辑;服务端模块就绪后,跑 `python test_mock_agent.py` 生成两条样例 trace 再过一遍页面即可确认。
2. **代理边界**:`/api` 代理只在 vite dev(5173)下生效;preview 与生产 dist 由 server 直接托管,`fetch("/api/...")` 相对路径天然同源,无需代理。
3. **embed 模式**:顶栏与返回链接已按契约隐藏;列表页行跳转、详情页内部状态切换都会保留 `?embed=1`(经 `withSearch` 拼接)。
4. **Span 无时间数据时**:若某 span 缺 start_time/end_time,瀑布条不渲染、耗时显示 "—",不参与时间轴计算;契约下 SDK 正常打点都会带时间,此为兜底路径,未专门造数据测试。
5. 未跑任何 GUI/端到端测试(按测试克制约定),仅构建 + 类型检查 + HTTP 冒烟。
