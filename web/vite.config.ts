import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// dev 服务器(5173)把 /api 代理到本机服务端,避免跨域。
// 默认 8000(契约值);本机 8000 被 Docker 占用时,启动前设 $env:AGENTLENS_API="http://127.0.0.1:8800"
const apiTarget = process.env.AGENTLENS_API ?? "http://127.0.0.1:8000";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      "/api": apiTarget,
    },
  },
});
