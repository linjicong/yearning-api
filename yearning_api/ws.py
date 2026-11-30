"""WebSocket + msgpack 层：查询执行与工单列表。

协议事实（源码取证）：
- 执行查询：GET /api/v2/query/results?source_id=xxx
  * JWT 放在 WebSocket 子协议（Sec-WebSocket-Protocol，裸 token，无 Bearer）
  * 上行二进制 msgpack {type:4, sql, schema}；文本 "ping" 心跳
  * 下行二进制 msgpack queryResults{error, results, query_time, status, heartbeat, is_only, export}
  * results[].field = [{title, dataIndex, width, ...}], results[].data = [{col: value}]
  * status=True 表示工单过期/无效（需重新申请）
- 我的 SQL 工单列表：GET /api/v2/common/list，上行 JSON {current,pageSize,expr}，下行 JSON
- 查询工单列表：GET /api/v2/audit/query/list?tp=order|record，上行/下行均 JSON
"""

from __future__ import annotations

import json
import re
import time
from typing import TYPE_CHECKING

import msgpack
import websocket

if TYPE_CHECKING:  # pragma: no cover
    from yearning_api.client import YearningClient


def _ws_url(client: "YearningClient", path: str) -> str:
    """http(s) -> ws(s) 并拼 /api/v2 前缀。"""
    base = client.host.rstrip("/")
    if base.startswith("https://"):
        base = "wss://" + base[len("https://"):]
    elif base.startswith("http://"):
        base = "ws://" + base[len("http://"):]
    elif not base.startswith(("ws://", "wss://")):
        base = "ws://" + base
    return f"{base}/api/v2{path}"


def _connect(client: "YearningClient", path: str, timeout: float = 30.0) -> websocket.WebSocket:
    url = _ws_url(client, path)
    # wss 内网自签证书：复用 client 的 CA bundle（ssl 上下文）。
    # 注意：不设 VERIFY_X509_STRICT —— 部分内部自签根证书缺 AKI 扩展，
    # strict 模式会报 Missing Authority Key Identifier；requests/urllib3 的默认
    # 行为同样不带 strict，这里对齐它。
    sslopt = None
    ca = client.ca_bundle
    if url.startswith("wss://") and ca:
        import ssl
        ctx = ssl.create_default_context(cafile=ca)
        try:
            ctx.verify_flags &= ~ssl.VERIFY_X509_STRICT
        except AttributeError:  # 旧 Python 无该标志
            pass
        sslopt = {"context": ctx}
    # 兼容两种服务端行为：yee 原样回显子协议（协商成功）；
    # 部分代理/网关不回显。用 header 捎带 token 的方式握手失败时再降级。
    try:
        return websocket.create_connection(url, subprotocols=[client.token],
                                           timeout=timeout, sslopt=sslopt)
    except websocket.WebSocketException:
        # 降级：无子协议直连（token 已在 query 无关路径，真实后端必带子协议）
        return websocket.create_connection(url, timeout=timeout, sslopt=sslopt)


# ---------------- 查询执行 ----------------

AUTO_LIMIT_DEFAULT = 1000


def wrap_auto_limit(sql: str, limit: int = AUTO_LIMIT_DEFAULT) -> tuple[str, bool]:
    """裸 SELECT（无 LIMIT）自动补 LIMIT，防止误拖生产库。

    启发式判定：去除注释与空白后以 select 开头、单条语句、
    全文无 limit 子句时在末尾追加 ` LIMIT <n>`。
    返回 (sql, 是否包装)。显式 LIMIT / 多语句 / 带 UNION 由用户负责。
    """
    cleaned = sql.strip().rstrip(";").strip()
    # 去行注释与块注释后判断
    no_comments = re.sub(r"(--[^\n]*|/\*.*?\*/)", " ", cleaned, flags=re.S)
    low = no_comments.strip().lower()
    if not low.startswith("select"):
        return sql, False
    if ";" in cleaned.rstrip(";"):
        return sql, False  # 多语句不包
    if re.search(r"\blimit\b", low):
        return sql, False
    return f"{cleaned} LIMIT {limit}", True


def ws_execute(client: "YearningClient", source_id: str, sql: str, schema: str,
               timeout: float = 120.0, export: bool = False, wait_audit: float = 0.0,
               auto_limit: bool = True) -> dict:
    """连接查询 WebSocket、发送 SQL、收取结果。详见 client.execute 文档。

    auto_limit=True 时裸 SELECT 自动补 LIMIT 1000，结果里带 auto_limit=True 标记。
    """
    if not client.token:
        raise PermissionError("未登录：请先 client.login(...) 或传入 token")

    # 可选等待审核通过
    if wait_audit > 0:
        _wait_query_ready(client, wait_audit)

    sql, limited = wrap_auto_limit(sql) if auto_limit else (sql, False)

    path = f"/query/results?source_id={source_id}"
    ws = _connect(client, path, timeout=timeout)
    try:
        # 启动即视为可用（后端在 token 校验失败时会直接断开）
        payload = msgpack.packb({"type": 4, "sql": sql, "schema": schema}, use_bin_type=True)
        ws.send_binary(payload)
        deadline = time.time() + timeout
        while time.time() < deadline:
            ws.settimeout(max(1.0, deadline - time.time()))
            try:
                opcode, data = ws.recv_data()
            except websocket.WebSocketTimeoutException:
                continue
            if opcode == websocket.ABNF.OPCODE_TEXT:
                text = data.decode("utf-8", "replace") if isinstance(data, bytes) else str(data)
                if text == "pong":
                    continue
                continue  # 其他文本忽略
            if opcode != websocket.ABNF.OPCODE_BINARY:
                continue
            resp = msgpack.unpackb(data, raw=False)
            if resp.get("heartbeat") == "pong":
                continue
            out = _normalize(resp)
            out["auto_limit"] = limited
            return out
        raise TimeoutError(f"等待查询结果超时（{timeout}s）")
    finally:
        try:
            ws.close()
        except Exception:
            pass


def _normalize(resp: dict) -> dict:
    """msgpack 解出的 dict 规整为稳定结构。"""
    out = {
        "status": bool(resp.get("status", False)),
        "error": resp.get("error", ""),
        "query_time": resp.get("query_time", 0),
        "export": bool(resp.get("export", False)),
        "is_only": bool(resp.get("is_only", False)),
        "heartbeat": resp.get("heartbeat", ""),
        "results": [],
    }
    for r in resp.get("results") or []:
        fields = [f.get("title") or f.get("dataIndex") or "?" for f in (r.get("field") or [])]
        out["results"].append({"field": fields, "data": r.get("data") or []})
    return out


def _wait_query_ready(client: "YearningClient", wait: float) -> None:
    """轮询 query_status 直到 False（存在已批准工单）或超时。"""
    deadline = time.time() + wait
    last = None
    while time.time() < deadline:
        try:
            last = client.query_status()
            if last is False:
                return
        except Exception as e:  # noqa: BLE001
            last = repr(e)
        time.sleep(min(5.0, max(1.0, wait / 10)))
    raise TimeoutError(f"等待查询工单批准超时（最后状态: {last}）")


# ---------------- 工单列表（WebSocket JSON） ----------------


def ws_list_orders(client: "YearningClient", page: int = 1, page_size: int = 20,
                   type_: int = 2, status: int = 8, text: str = "", work_id: str = "") -> dict:
    """我的 SQL 工单列表（WebSocket JSON 双发）。"""
    expr = {"type": type_, "status": status, "text": text, "work_id": work_id,
            "picker": ["", ""], "valve": False, "explain": "", "username": ""}
    req = {"current": page, "pageSize": page_size, "expr": expr}
    return _ws_json_roundtrip(client, "/common/list", req)


def ws_query_orders(client: "YearningClient", page: int = 1, page_size: int = 20,
                    status: int = 7, tp: str = "order", username: str = "",
                    work_id: str = "") -> dict:
    """查询工单列表（tp=order 全部 / record 我的）。"""
    expr = {"status": status, "username": username, "work_id": work_id,
            "real_name": "", "export": 0, "picker": ["", ""]}
    req = {"current": page, "pageSize": page_size, "expr": expr}
    return _ws_json_roundtrip(client, f"/audit/query/list?tp={tp}", req)


def _ws_json_roundtrip(client: "YearningClient", path: str, req: dict,
                       timeout: float = 30.0) -> dict:
    if not client.token:
        raise PermissionError("未登录：请先 client.login(...) 或传入 token")
    ws = _connect(client, path, timeout=timeout)
    try:
        ws.send(json.dumps(req))
        deadline = time.time() + timeout
        while time.time() < deadline:
            ws.settimeout(max(1.0, deadline - time.time()))
            try:
                opcode, data = ws.recv_data()
            except websocket.WebSocketTimeoutException:
                continue
            if opcode not in (websocket.ABNF.OPCODE_TEXT, websocket.ABNF.OPCODE_BINARY):
                continue
            if isinstance(data, bytes):
                data = data.decode("utf-8", "replace")
            if isinstance(data, str) and data == "pong":
                continue
            try:
                body = json.loads(data)
            except (ValueError, TypeError):
                continue
            payload = body.get("payload", body)
            if isinstance(payload, dict) and "data" in payload:
                return payload
            return payload
        raise TimeoutError(f"WebSocket 列表等待响应超时（{timeout}s）: {path}")
    finally:
        try:
            ws.close()
        except Exception:
            pass
