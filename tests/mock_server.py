#!/usr/bin/env python
"""Yearning 3.x 协议 mock 服务端 — 端到端验证 yearning-api 客户端。

复刻真实后端（Yearning-go）的关键协议行为：
- POST /login -> {code:1200, payload:{token,...}}，JWT HS256（模拟 yee 中间件校验）
- GET /api/v2/fetch/source?tp=query（Bearer 鉴权）
- GET /api/v2/fetch/is_query, /fetch/query_status
- POST /api/v2/query/post, DELETE /api/v2/query/undo
- GET /api/v2/query/results?source_id=xxx：WebSocket 升级，子协议=JWT，
  上行 msgpack {type:4,sql,schema}，下行 msgpack {error,results,query_time,status,...}
- GET /api/v2/audit/query/list?tp=order：WebSocket JSON 列表
- GET /api/v2/common/list：WebSocket JSON 我的工单

仅用于本仓库测试，不是生产实现。运行: python tests/mock_server.py [port]
"""

from __future__ import annotations

import hashlib
import json
import sys
import threading
import time

import jwt
from flask import Flask, request

import msgpack
from gevent.pywsgi import WSGIServer
from geventwebsocket.handler import WebSocketHandler, Client

APP = Flask(__name__)
SECRET = "mock-secret"
PASSWORD = "mock-pass"

# 保存原始 wsgi_app 再包装，避免自引用递归
_ORIG_WSGI = APP.wsgi_app


class EchoProtocolApp:
    """WSGI 包装：把多值子协议头压缩成第一个（模拟 yee 原样回显 JWT 子协议）。
    注意：只做 environ 头压缩，实际回显由 EchoWebSocketHandler 完成。"""

    def __init__(self, wsgi):
        self._wsgi = wsgi

    def __call__(self, environ, start_response):
        requested = environ.get("HTTP_SEC_WEBSOCKET_PROTOCOL", "")
        first = requested.split(",")[0].strip() if requested else ""
        if first:
            environ["HTTP_SEC_WEBSOCKET_PROTOCOL"] = first
        return self._wsgi(environ, start_response)


_echo = EchoProtocolApp(_ORIG_WSGI)
APP.wsgi_app = _echo


class EchoWebSocketHandler(WebSocketHandler):
    """回显客户端请求的子协议（模拟 yee 服务端原样回显 JWT 子协议）。

    同时接管 WebSocket 会话分发：gevent-websocket 0.10.1 + Flask 3 的
    run_websocket->application 集成在该组合下不会路由到 Flask 视图
    （视图不执行、连接被静默关闭），因此 WS 会话在这里直接处理，
    不再依赖 Flask 的 /query/results、/common/list、/audit/query/list 视图。
    """

    def upgrade_websocket(self):
        requested = self.environ.get("HTTP_SEC_WEBSOCKET_PROTOCOL", "")
        first = requested.split(",")[0].strip() if requested else ""
        if first:
            self.environ["HTTP_SEC_WEBSOCKET_PROTOCOL"] = first
            self.application = _ProtocolEchoApp(self.application, first)
        return super().upgrade_websocket()

    def run_websocket(self):
        if getattr(self, 'prevent_wsgi_call', False):
            return
        if not hasattr(self.server, 'clients'):
            self.server.clients = {}
        try:
            self.server.clients[self.client_address] = Client(
                self.client_address, self.websocket)
            ws = self.websocket
            path = self.environ.get("PATH_INFO", "")
            query = self.environ.get("QUERY_STRING", "")
            _handle_ws_session(ws, path, query)
        finally:
            del self.server.clients[self.client_address]
            if not self.websocket.closed:
                self.websocket.close()
            self.environ.update({'wsgi.websocket': None})
            self.websocket = None


def _ws_user(ws) -> str | None:
    """从子协议解析 JWT 用户（模拟 WsTokenParse）。"""
    proto = ws.protocol or ""
    token = proto.split(",")[0].strip()
    try:
        claims = jwt.decode(token, SECRET, algorithms=["HS256"])
        return claims["name"]
    except Exception:
        return None


def _handle_ws_session(ws, path: str, query: str) -> None:
    """按路径分发 WS 会话（协议行为与 Yearning 后端一致）。"""
    from urllib.parse import parse_qs

    user = _ws_user(ws)
    if user is None:
        ws.close()
        return
    qs = parse_qs(query)

    if path == "/api/v2/query/results":
        source_id = (qs.get("source_id") or [""])[0]
        with LOCK:
            o = STATE["query_orders"].get(user)
            if not o or o["status"] != 2 or o["source_id"] != source_id:
                ws.close()
                return
        while not ws.closed:
            msg = ws.receive()
            if msg is None:
                break
            if isinstance(msg, str) and msg == "ping":
                ws.send(msgpack.packb({"heartbeat": "pong", "is_only": True},
                                      use_bin_type=True))
                continue
            try:
                req = msgpack.unpackb(msg, raw=False)
            except Exception:
                continue
            sql = req.get("sql", "")
            t0 = time.time()
            if "bad" in sql.lower():
                resp = {"error": "syntax error near 'bad'", "results": None, "status": False,
                        "query_time": 3, "export": True, "is_only": True, "heartbeat": ""}
            else:
                data = [dict(r) for r in STATE["rows"]]
                field = [{"title": k, "dataIndex": k, "width": 200, "resizable": True,
                          "ellipsis": True} for k in data[0].keys()]
                field[0]["fixed"] = "left"
                resp = {"error": "", "results": [{"field": field, "data": data}],
                        "query_time": int((time.time() - t0) * 1000), "status": False,
                        "export": True, "is_only": True, "heartbeat": ""}
            ws.send(msgpack.packb(resp, use_bin_type=True))
        return

    if path == "/api/v2/audit/query/list":
        while not ws.closed:
            msg = ws.receive()
            if msg is None:
                break
            if msg == "ping":
                continue
            try:
                json.loads(msg)
            except ValueError:
                continue
            with LOCK:
                rows = [dict(v) for v in STATE["query_orders"].values()]
                for r in rows:
                    r.setdefault("real_name", "")
            ws.send(json.dumps(ok({"data": rows, "page": len(rows)})))
        return

    if path == "/api/v2/common/list":
        while not ws.closed:
            msg = ws.receive()
            if msg is None:
                break
            if msg == "ping":
                continue
            try:
                json.loads(msg)
            except ValueError:
                continue
            rows = [dict(r) for r in STATE["sql_orders"]]
            ws.send(json.dumps(ok({"data": rows, "page": len(rows)})))
        return

    ws.close()


class _ProtocolEchoApp:
    """临时包装：app_protocol 返回客户端请求的第一个协议。"""

    def __init__(self, inner, proto):
        self._inner = inner
        self._proto = proto

    def app_protocol(self, path):
        return self._proto

    def __call__(self, environ, start_response):
        return self._inner(environ, start_response)


# 内存状态
STATE = {
    "users": {"alice": {"password": PASSWORD, "real_name": "Alice"}},
    "sources": [
        {"source": "订单库", "id_c": "prod", "source_id": "src-order-001"},
        {"source": "用户库", "id_c": "prod", "source_id": "src-user-002"},
    ],
    "databases": ["mydb", "order_db", "report_db"],
    "tables": {"mydb": ["users", "orders", "products"],
               "order_db": ["order_main", "order_item"],
               "report_db": ["daily_report"]},
    "query_orders": {},  # username -> {work_id, source_id, status, ...}
    "rows": [{"id": 1, "name": "张三"}, {"id": 2, "name": "李四"}],
    "sql_orders": [
        {"work_id": "W-1001", "username": "alice", "type": 1, "status": 2,
         "date": "2026-11-27 10:00", "data_base": "mydb", "table": "orders",
         "text": "更新订单"},
    ],
}
LOCK = threading.Lock()


def ok(payload=None, text=""):
    return {"code": 1200, "text": text, "payload": payload}


def err(code=5555, text="error"):
    return {"code": code, "text": text, "payload": None}


def auth_token() -> str:
    h = request.headers.get("Authorization", "")
    if h.startswith("Bearer "):
        return h[len("Bearer "):]
    if h:
        return h
    # WebSocket 升级请求：token 在子协议里（真实 yee 后端走 WsTokenParse）
    proto = request.headers.get("Sec-WebSocket-Protocol", "")
    if proto:
        return proto.split(",")[0].strip()
    return ""


def require_auth():
    token = auth_token()
    try:
        claims = jwt.decode(token, SECRET, algorithms=["HS256"])
        return claims["name"], None
    except Exception:
        return None, ({"code": 401, "text": "invalid or expired jwt", "payload": None}, 401)


@APP.post("/login")
def login():
    u = request.get_json(force=True)
    user = STATE["users"].get(u.get("username"))
    if not user or u.get("password") != user["password"]:
        return err(5555, "user or password error")
    token = jwt.encode({"name": u["username"], "real_name": user["real_name"],
                        "exp": int(time.time()) + 28800}, SECRET, algorithm="HS256")
    return ok({"token": token, "user": u["username"], "username": u["username"],
               "real_name": user["real_name"], "is_record": 2})


@APP.get("/api/v2/fetch/source")
def fetch_source():
    user, e = require_auth()
    if e:
        return e
    tp = request.args.get("tp", "query")
    if tp == "count":
        return ok({"ddl": 2, "dml": 2, "query": 2})
    # 查询审核开启且有进行中工单 -> 只返回该工单数据源
    with LOCK:
        o = STATE["query_orders"].get(user)
        if tp == "query" and o and o["status"] == 2:
            srcs = [s for s in STATE["sources"] if s["source_id"] == o["source_id"]]
            return ok(srcs)
    return ok(STATE["sources"])


@APP.get("/api/v2/fetch/is_query")
def is_query():
    _, e = require_auth()
    if e:
        return e
    return ok({"status": True, "export": True})


@APP.get("/api/v2/fetch/base")
def fetch_base():
    _, e = require_auth()
    if e:
        return e
    return ok(STATE["databases"])


@APP.get("/api/v2/fetch/table")
def fetch_table():
    _, e = require_auth()
    if e:
        return e
    db = request.args.get("data_base", "")
    return ok(STATE["tables"].get(db, []))


@APP.get("/api/v2/fetch/query_status")
def query_status():
    user, e = require_auth()
    if e:
        return e
    with LOCK:
        o = STATE["query_orders"].get(user)
        if o and o["status"] == 2:
            return ok(False)  # 有有效工单 -> False
    return ok(True)


@APP.post("/api/v2/query/post")
def query_post():
    user, e = require_auth()
    if e:
        return e
    body = request.get_json(force=True)
    with LOCK:
        if user in STATE["query_orders"] and STATE["query_orders"][user]["status"] == 2:
            return err(5555, "工单已存在")
        STATE["query_orders"][user] = {
            "work_id": f"W-{int(time.time())}", "username": user,
            "source_id": body.get("source_id", ""), "text": body.get("text", ""),
            "export": body.get("export", 0), "status": 1, "date": time.strftime("%Y-%m-%d %H:%M"),
        }
    return ok("工单已提交,请等待审核人审核！")


@APP.delete("/api/v2/query/undo")
def query_undo():
    user, e = require_auth()
    if e:
        return e
    with LOCK:
        o = STATE.get("query_orders", {}).get(user)
        if o:
            o["status"] = 3
    return ok("工单已结束")


@APP.post("/api/v2/common/post")
def sql_order_post():
    """SQL 工单提交（复刻 sqlOrderPost：建记录、补 work_id/status=2/current_step=1）。"""
    user, e = require_auth()
    if e:
        return e
    body = request.get_json(force=True)
    if not body.get("source_id") or not body.get("sql"):
        return err(5555, "sql or source_id is empty")
    with LOCK:
        order = {
            "work_id": f"W-{int(time.time())}", "username": user, "real_name": "",
            "type": body.get("type", 1), "status": 2, "current_step": 1,
            "assigned": "auditor", "date": time.strftime("%Y-%m-%d %H:%M"),
            "source_id": body["source_id"], "data_base": body.get("data_base", ""),
            "table": body.get("table", ""), "sql": body["sql"],
            "text": body.get("text", ""), "backup": body.get("backup", 0),
            "delay": body.get("delay", "none"), "execute_time": 0,
        }
        STATE["sql_orders"].append(order)
    return ok("工单已提交成功！")


@APP.put("/api/v2/fetch/test")
def sql_test():
    """SQL 预审核（复刻 FetchTest：返回审核阶段/结果列表）。"""
    _, e = require_auth()
    if e:
        return e
    body = request.get_json(force=True)
    sql = (body.get("sql") or "").lower()
    if "bad" in sql:
        return ok({"data": [{"level": 2, "table_name": body.get("data_base", ""),
                             "result": "syntax error", "text": "禁止的语法"}], "count": 1})
    return ok({"data": [], "count": 0})


@APP.post("/api/v2/audit/order/state")
def audit_order_state():
    """工单状态操作（复刻 AuditOrderState：tp=undo 撤单置 status=6）。"""
    _, e = require_auth()
    if e:
        return e
    body = request.get_json(force=True)
    tp = body.get("tp")
    with LOCK:
        if tp == "undo":
            for o in STATE["sql_orders"]:
                if o["work_id"] == body.get("work_id"):
                    o["status"] = 6
                    return ok("工单已撤销！")
            return err(5555, "工单不存在")
        if tp == "agree":
            for o in STATE["sql_orders"]:
                if o["work_id"] == body.get("work_id"):
                    o["status"] = 5
                    o["current_step"] += 1
                    return ok("审核成功！")
        if tp == "reject":
            for o in STATE["sql_orders"]:
                if o["work_id"] == body.get("work_id"):
                    o["status"] = 3
                    return ok("工单已驳回！")
    return err(5555, "工单不存在")


# 注：/audit/query/list、/common/list、/query/results 的 WebSocket 会话
# 由 EchoWebSocketHandler.run_websocket 直接处理（见 _handle_ws_session），
# Flask 侧不再注册这三个 WS 路由。


def approve_all():
    """把所有待审工单置为已批准（测试辅助）。"""
    with LOCK:
        for o in STATE["query_orders"].values():
            if o["status"] == 1:
                o["status"] = 2
                o["approval_time"] = time.strftime("%Y-%m-%d %H:%M")


@APP.post("/_test/approve")
def test_approve():
    approve_all()
    return ok("approved")


@APP.post("/_test/reset")
def test_reset():
    """重置工单状态（e2e 幂等用）。"""
    with LOCK:
        STATE["query_orders"] = {}
        STATE["sql_orders"] = [o for o in STATE["sql_orders"]
                               if o.get("work_id") == "W-1001"]
    return ok("reset")


def main(port=8899):
    server = WSGIServer(("127.0.0.1", port), APP, handler_class=EchoWebSocketHandler)
    print(f"mock server on http://127.0.0.1:{port}", file=sys.stderr)
    server.serve_forever()


if __name__ == "__main__":
    main(int(sys.argv[1]) if len(sys.argv) > 1 else 8899)
