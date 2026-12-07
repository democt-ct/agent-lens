# -*- coding: utf-8 -*-
"""AgentLens 服务端入口（契约 §1.6 / §5）。

职责：
- FastAPI 实例与路由注册（ingest / traces / datasets / experiments）
- CORS：允许前端开发服务器 http://localhost:5173
- GET /api/health 健康检查
- 静态托管 web/dist + 单页应用回退；前端未构建时 GET / 返回提示 JSON

启动（仓库根目录）：python -m uvicorn server.app.main:app --port 8000
"""

from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse

from server.app import db, pricing
from server.app.routers import datasets, experiments, ingest, traces

# 仓库根目录（server/app/main.py 向上三级）
REPO_ROOT = Path(__file__).resolve().parents[2]
# 前端构建产物目录（web/ 由网页模块负责，本模块只读）
DIST_DIR = REPO_ROOT / "web" / "dist"


@asynccontextmanager
async def lifespan(app: FastAPI):
    """启动：先加载单价表（文件有问题尽早失败），再开关数据库。"""
    pricing.prewarm()
    async with db.lifespan(app):
        yield


app = FastAPI(title="AgentLens", version="0.1.0", lifespan=lifespan)

# CORS：允许 Vite 开发服务器跨域调用 API（契约 §1.6）
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ],
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(ingest.router)
app.include_router(traces.router)
app.include_router(datasets.router)
app.include_router(experiments.router)


@app.get("/api/health")
async def health():
    """健康检查（契约 §1.1）：返回库路径与当前 trace 总数。"""
    conn = db.get_conn()
    async with conn.execute("SELECT COUNT(*) AS c FROM traces") as cur:
        row = await cur.fetchone()
    return {"ok": True, "db": db.DB_PATH, "traces": row["c"]}


@app.get("/{full_path:path}", include_in_schema=False)
async def spa(full_path: str):
    """静态托管 + 单页应用回退（契约 §1.6）。

    - api 开头的未匹配路径 → 404 JSON（不回退到 index.html）
    - web/dist 存在：命中文件给文件，否则回退 index.html
    - web/dist 不存在：GET / 返回提示 JSON，其余路径 404
    """
    index_file = DIST_DIR / "index.html"
    if full_path == "api" or full_path.startswith("api/"):
        return JSONResponse({"detail": "Not Found"}, status_code=404)

    if index_file.is_file():
        dist_root = DIST_DIR.resolve()
        if full_path:
            candidate = (DIST_DIR / full_path).resolve()
            # 防目录穿越：解析后必须仍在 dist 内
            if candidate.is_file() and candidate.is_relative_to(dist_root):
                # vite 产物带内容哈希，可以永久缓存；其他文件按需重新验证
                if full_path.startswith("assets/"):
                    return FileResponse(
                        candidate,
                        headers={"Cache-Control": "public, max-age=31536000, immutable"},
                    )
                return FileResponse(candidate, headers={"Cache-Control": "no-cache"})
        # index.html 不能缓存：否则重新构建后浏览器仍拿旧页面（2026-11-25 实测踩到）
        return FileResponse(index_file, headers={"Cache-Control": "no-cache"})

    if full_path == "":
        return JSONResponse({
            "service": "AgentLens",
            "frontend": "not built",
            "hint": "cd web && npm install && npm run build",
        })
    return JSONResponse({"detail": "Not Found"}, status_code=404)
