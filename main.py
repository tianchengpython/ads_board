# /// script
# requires-python = ">=3.11"
# dependencies = ["fastapi==0.139.0", "uvicorn==0.51.0"]
# ///
"""广告数据看板：独立系统，FastAPI 异步，数据和登录账号都存 JSON，不连数据库。

启动：
    uv run main.py        # 自动装依赖
    python main.py        # 已装 fastapi、uvicorn 的环境
"""
import asyncio
import json
import os
import secrets
import time
from contextlib import asynccontextmanager
from datetime import date
from pathlib import Path
from typing import Annotated, Literal

import uvicorn
from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import rules
from board import Board

ROOT = Path(__file__).resolve().parent
DATA_FILE = ROOT / "data" / "test_data.json"
USERS_FILE = ROOT / "data" / "users.json"
WEB = ROOT / "web"

COOKIE = "ads_board_session"
SESSION_SECONDS = 12 * 3600
sessions: dict[str, dict] = {}  # token -> {username, name, expires}；只在内存，重启后需重新登录


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.board = await asyncio.to_thread(Board.load, DATA_FILE)
    yield


app = FastAPI(title="广告数据看板", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(GZipMiddleware, minimum_size=1000, compresslevel=5)


# ---------- 登录 ----------
class Credentials(BaseModel):
    username: str
    password: str


def find_session(request: Request):
    token = request.cookies.get(COOKIE, "")
    session = sessions.get(token)
    if session and session["expires"] < time.time():
        del sessions[token]
        return None
    return session


async def current_user(request: Request):
    session = find_session(request)
    if not session:
        raise HTTPException(401, "未登录或登录已过期")
    return session


async def check_password(cred: Credentials):
    """每次登录都重读 users.json，改账号不用重启。"""
    users = json.loads(await asyncio.to_thread(USERS_FILE.read_text, encoding="utf-8"))
    for u in users:
        if u["username"] == cred.username:
            ok = secrets.compare_digest(u["password"].encode(), cred.password.encode())
            return u if ok else None
    return None


@app.post("/api/login")
async def login(cred: Credentials):
    user = await check_password(cred)
    if not user:
        raise HTTPException(401, "账号或密码错误")
    now = time.time()
    for old in [t for t, s in sessions.items() if s["expires"] < now]:
        del sessions[old]
    token = secrets.token_urlsafe(32)
    sessions[token] = {"username": user["username"], "name": user.get("name") or user["username"],
                       "expires": now + SESSION_SECONDS}
    resp = JSONResponse({"ok": True})
    resp.set_cookie(COOKIE, token, max_age=SESSION_SECONDS, httponly=True, samesite="lax")
    return resp


@app.post("/api/logout")
async def logout(request: Request):
    sessions.pop(request.cookies.get(COOKIE, ""), None)
    resp = JSONResponse({"ok": True})
    resp.delete_cookie(COOKIE)
    return resp


# ---------- 数据接口 ----------
User = Annotated[dict, Depends(current_user)]


async def get_board(request: Request, _: User) -> Board:
    return request.app.state.board


async def get_shops(shop: str = ""):
    """shop=id1,id2 多选；空 = 全部。"""
    return {s.strip() for s in shop.split(",") if s.strip()}


async def get_range(board: Annotated[Board, Depends(get_board)],
                    start: Annotated[date | None, Query(alias="from")] = None,
                    end: Annotated[date | None, Query(alias="to")] = None):
    return board.date_range(start, end)


BoardDep = Annotated[Board, Depends(get_board)]
Shops = Annotated[set, Depends(get_shops)]
Range = Annotated[tuple, Depends(get_range)]
Metric = Literal["spend", "sales"]


@app.get("/api/me")
async def me(user: User, board: BoardDep):
    first, last = board.bounds()
    return {"username": user["username"], "name": user["name"],
            "firstDate": first.isoformat(), "today": last.isoformat()}


@app.get("/api/shops")
async def shops(board: BoardDep):
    return board.shop_list()


@app.get("/api/skus")
async def skus(board: BoardDep, shops: Shops):
    return board.sku_list(shops)


@app.get("/api/alert-rules")
async def alert_rules(_: User):
    return rules.public()


# 聚合是纯 CPU 计算，放线程里跑，避免长区间查询卡住事件循环
@app.get("/api/overview")
async def overview(board: BoardDep, days: Range, shops: Shops, sku: str = ""):
    return await asyncio.to_thread(board.overview, *days, shops, sku)


@app.get("/api/detail")
async def detail(board: BoardDep, days: Range, shops: Shops, sku: str = ""):
    # 行数多且都是普通 dict，直接出 JSON，省掉逐字段校验
    return JSONResponse(await asyncio.to_thread(board.detail, *days, shops, sku))


@app.get("/api/ad-sku-trend")
async def ad_sku_trend(board: BoardDep, days: Range, shops: Shops, metric: Metric = "spend",
                       limit: Annotated[int, Query(ge=1)] = 10):
    return await asyncio.to_thread(board.ad_sku_trend, *days, shops, metric, limit)


@app.get("/api/ad-strategy-trend")
async def ad_strategy_trend(board: BoardDep, days: Range, shops: Shops, sku: str, metric: Metric = "spend"):
    return await asyncio.to_thread(board.ad_strategy_trend, *days, shops, sku, metric)


# ---------- 页面 ----------
@app.get("/")
async def index(request: Request):
    if not find_session(request):
        return RedirectResponse("/login", 302)
    return FileResponse(WEB / "index.html", headers={"Cache-Control": "no-store"})


@app.get("/login")
async def login_page(request: Request):
    if find_session(request):
        return RedirectResponse("/", 302)
    return FileResponse(WEB / "login.html", headers={"Cache-Control": "no-store"})


@app.get("/fitting")
async def fitting_page():
    """3D 试衣间。不含经营数据，不需要登录。"""
    return FileResponse(WEB / "fitting.html", headers={"Cache-Control": "no-store"})


# 只挂静态资源目录；data/ 不对外
app.mount("/static", StaticFiles(directory=WEB / "static"), name="static")


if __name__ == "__main__":
    host, port = os.environ.get("ADS_BOARD_HOST", "127.0.0.1"), int(os.environ.get("ADS_BOARD_PORT", "8020"))
    print(f"广告数据看板: http://{host}:{port}")
    uvicorn.run(app, host=host, port=port)
