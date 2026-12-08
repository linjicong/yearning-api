#!/usr/bin/env python
"""Yearning 查询工作台 — 本地 Web 界面.

用法:
    python webapp.py                 # 默认 http://127.0.0.1:7860
    python webapp.py --port 8080
    python webapp.py --default-host https://yearning.example.com

复用 yearning_api 客户端；token 与 CLI 共享 ~/.yearning-cli.json。
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

from flask import Flask, jsonify, request  # noqa: E402

from yearning_api.client import YearningClient  # noqa: E402

APP = Flask(__name__)

CONF_PATH = Path.home() / ".yearning-cli.json"
DEFAULT_HOST = "https://yearning.example.com"

# 进程内客户端（登录后填充）
CLIENT: YearningClient | None = None
CLIENT_LOCK_TS = 0.0

# 会话内查询历史（前端也可自己存，这里服务端留一份便于 /api/history）
HISTORY: list[dict] = []

STATE_KEYS = ("host", "token", "user", "real_name")


def _load_conf() -> dict:
    try:
        if CONF_PATH.exists():
            return json.loads(CONF_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        pass
    return {}


def _save_conf(st: dict) -> None:
    try:
        CONF_PATH.write_text(json.dumps(st, ensure_ascii=False, indent=2), encoding="utf-8")
    except OSError:
        pass


def _client() -> YearningClient | None:
    global CLIENT
    if CLIENT is not None and CLIENT.token:
        return CLIENT
    conf = _load_conf()
    host = conf.get("host")
    token = conf.get("token")
    if host and token:
        CLIENT = YearningClient(host=host, token=token)
        CLIENT.user = conf.get("user", "")
        CLIENT.real_name = conf.get("real_name", "")
        return CLIENT
    return None


def _require_client():
    c = _client()
    if c is None:
        return None, (jsonify({"error": "未登录", "code": 401}), 401)
    return c, None


def _err(e: Exception) -> tuple:
    msg = str(e)
    if "401" in msg or "未授权" in msg:
        return jsonify({"error": "登录已过期，请重新登录", "code": 401, "detail": msg}), 200
    return jsonify({"error": msg, "code": 500}), 200


def _json_default(o):
    """JSON 序列化兜底：把查询结果里的非 JSON 类型转成前端认识的形态。

    Yearning 后端把 MySQL 时间字段回成 msgpack ``Timestamp`` 对象（seconds/nanoseconds）；
    protobuf Timestamp 用 nanos。统一转成 ``Timestamp(seconds=N, nanoseconds=M)`` 字符串，
    与插件 client.js 的 tryFormatTs / sqlLiteral 规则一致（表格显示、复制 INSERT 都靠它）。
    """
    sec = getattr(o, "seconds", None)
    if sec is not None:
        nano = getattr(o, "nanoseconds", getattr(o, "nanos", 0)) or 0
        try:
            return f"Timestamp(seconds={int(sec)}, nanoseconds={int(nano)})"
        except (TypeError, ValueError):
            pass
    if hasattr(o, "isoformat"):
        return o.isoformat()
    if isinstance(o, (bytes, bytearray)):
        return bytes(o).decode("utf-8", "replace")
    return str(o)


# ---------------- 页面 ----------------


@APP.get("/")
def index():
    return _load_page()


# ---------------- API ----------------


@APP.get("/api/state")
def state():
    c = _client()
    if c is None:
        return jsonify({"logged_in": False, "default_host": DEFAULT_HOST})
    try:
        audit = c.is_query_audit()
    except Exception as e:  # noqa: BLE001
        return jsonify({"logged_in": True, "host": c.host, "user": c.user,
                        "real_name": c.real_name, "error": f"实例连接失败: {e}",
                        "default_host": DEFAULT_HOST})
    try:
        valid = c.query_status()
    except Exception:
        valid = None
    return jsonify({
        "logged_in": True, "host": c.host, "user": c.user, "real_name": c.real_name,
        "audit": audit, "query_valid": valid, "default_host": DEFAULT_HOST,
    })


@APP.post("/api/login")
def login():
    global CLIENT
    body = request.get_json(force=True, silent=True) or {}
    host = (body.get("host") or DEFAULT_HOST).strip().rstrip("/")
    username = (body.get("username") or "").strip()
    password = body.get("password") or ""
    ldap = bool(body.get("ldap"))
    if not username or not password:
        return jsonify({"error": "用户名和密码不能为空"}), 200
    c = YearningClient(host=host)
    try:
        payload = c.login(username, password, ldap=ldap)
    except Exception as e:  # noqa: BLE001
        return jsonify({"error": f"登录失败: {e}"}), 200
    CLIENT = c
    _save_conf({"host": host, "token": c.token, "user": c.user, "real_name": c.real_name})
    return jsonify({"ok": True, "user": c.user, "real_name": c.real_name, "host": host,
                    "is_record": payload.get("is_record")})


@APP.post("/api/logout")
def logout():
    global CLIENT
    CLIENT = None
    conf = _load_conf()
    conf.pop("token", None)
    _save_conf(conf)
    return jsonify({"ok": True})


@APP.get("/api/sources")
def sources():
    c, e = _require_client()
    if e:
        return e
    try:
        data = c.sources("query")
    except Exception as ex:  # noqa: BLE001
        return _err(ex)
    return jsonify({"data": data})


@APP.get("/api/schemas")
def schemas():
    c, e = _require_client()
    if e:
        return e
    sid = request.args.get("source_id", "")
    if not sid:
        return jsonify({"error": "source_id 不能为空"}), 200
    try:
        data = c.schemas(sid)
    except Exception as ex:  # noqa: BLE001
        return _err(ex)
    return jsonify({"data": data})


@APP.post("/api/apply")
def apply():
    c, e = _require_client()
    if e:
        return e
    body = request.get_json(force=True, silent=True) or {}
    sid = body.get("source_id") or ""
    text = body.get("text") or "Web 工作台申请查询"
    export = 1 if body.get("export") else 0
    if not sid:
        return jsonify({"error": "source_id 不能为空"}), 200
    try:
        resp = c.apply_query_order(sid, text=text, export=export)
    except Exception as ex:  # noqa: BLE001
        return _err(ex)
    return jsonify({"ok": True, "message": str(resp)})


@APP.get("/api/status")
def status():
    c, e = _require_client()
    if e:
        return e
    try:
        audit = c.is_query_audit()
        valid = c.query_status()
    except Exception as ex:  # noqa: BLE001
        return _err(ex)
    return jsonify({"audit": audit, "query_valid": valid})


@APP.post("/api/query")
def query():
    c, e = _require_client()
    if e:
        return e
    body = request.get_json(force=True, silent=True) or {}
    sid = body.get("source_id") or ""
    schema = body.get("schema") or ""
    sql = (body.get("sql") or "").strip()
    wait_audit = float(body.get("wait_audit") or 0)
    if not sid or not schema or not sql:
        return jsonify({"error": "source_id / schema / sql 均不能为空"}), 200
    t0 = time.time()
    try:
        r = c.execute(sid, sql, schema, timeout=180.0, wait_audit=wait_audit)
    except Exception as ex:  # noqa: BLE001
        return jsonify({"error": f"查询执行失败: {ex}", "hint": "若提示连接被中止，"
                        "通常是查询工单未获批准或已过期，请先提交工单并等待批准。"}), 200
    elapsed = time.time() - t0
    HISTORY.insert(0, {
        "ts": time.strftime("%H:%M:%S"), "sql": sql[:200], "schema": schema,
        "query_time": r.get("query_time"), "rows": sum(len(x["data"]) for x in r.get("results", [])),
    })
    del HISTORY[50:]
    out = dict(r)
    out["elapsed"] = round(elapsed, 2)
    # 结果里可能含 msgpack Timestamp / datetime 等非 JSON 类型，用 default 兜底序列化
    # （否则 jsonify 会抛 TypeError: Object of type Timestamp is not JSON serializable → 500）
    return APP.response_class(
        json.dumps(out, ensure_ascii=False, default=_json_default),
        mimetype="application/json",
    )


@APP.post("/api/end")
def end():
    c, e = _require_client()
    if e:
        return e
    try:
        resp = c.end_query_order()
    except Exception as ex:  # noqa: BLE001
        return _err(ex)
    return jsonify({"ok": True, "message": str(resp)})


@APP.get("/api/history")
def history():
    return jsonify({"data": HISTORY})


# ---------------- DDL/DML 工单 + 表名/变更源 + xlsx（对齐插件） ----------------


@APP.get("/api/tables")
def tables():
    c, e = _require_client()
    if e:
        return e
    sid = request.args.get("source_id", "")
    schema = request.args.get("schema", "")
    if not sid or not schema:
        return jsonify({"error": "source_id / schema 不能为空"}), 200
    data = None
    try:
        data = c.tables(sid, schema)
    except Exception:  # noqa: BLE001
        data = None
    if not data:
        # 回退：走查询通道 SHOW TABLES（已批准工单更稳）
        try:
            r = c.execute(sid, "SHOW TABLES", schema, timeout=60)
            if not r.get("error") and not r.get("status") and r.get("results"):
                rows = r["results"][0].get("data") or []
                data = [str(list(row.values())[0]) for row in rows if row]
        except Exception as ex:  # noqa: BLE001
            return _err(ex)
    return jsonify({"data": data or []})


@APP.get("/api/change_sources")
def change_sources():
    c, e = _require_client()
    if e:
        return e
    try:
        data = c.change_sources()
    except Exception as ex:  # noqa: BLE001
        return _err(ex)
    return jsonify({"data": data or []})


@APP.post("/api/sql_test")
def sql_test():
    c, e = _require_client()
    if e:
        return e
    body = request.get_json(force=True, silent=True) or {}
    sid = body.get("source_id") or ""
    data_base = body.get("data_base") or ""
    sql = (body.get("sql") or "").strip()
    kind = int(body.get("kind", 1))
    if not sid or not data_base or not sql:
        return jsonify({"error": "需选数据源/库并填 SQL"}), 200
    try:
        rows = c.sql_test(sid, data_base, sql, kind)
    except Exception as ex:  # noqa: BLE001
        return jsonify({"error": f"预检不可用: {ex}", "unavailable": True}), 200
    if isinstance(rows, dict):
        return jsonify({"data": rows.get("data") or [], "count": rows.get("count", 0)})
    return jsonify({"data": rows or [], "count": len(rows or [])})


@APP.post("/api/sql_post")
def sql_post():
    c, e = _require_client()
    if e:
        return e
    body = request.get_json(force=True, silent=True) or {}
    sid = body.get("source_id") or ""
    data_base = body.get("data_base") or ""
    sql = (body.get("sql") or "").strip()
    if not sid or not data_base or not sql:
        return jsonify({"error": "需选数据源/库并填 SQL"}), 200
    try:
        resp = c.post_sql_order(sid, data_base, body.get("table") or "", sql,
                                text=body.get("text") or "",
                                type_=int(body.get("type", 1)),
                                backup=1 if body.get("backup") else 0,
                                delay=body.get("delay") or "none")
    except Exception as ex:  # noqa: BLE001
        return _err(ex)
    return jsonify({"ok": True, "message": str(resp)})


@APP.get("/api/sql_orders")
def sql_orders():
    c, e = _require_client()
    if e:
        return e
    try:
        r = c.my_orders(page=int(request.args.get("page", 1)),
                        page_size=int(request.args.get("page_size", 20)),
                        type_=int(request.args.get("type", 2)),
                        status=int(request.args.get("status", 8)))
    except Exception as ex:  # noqa: BLE001
        return _err(ex)
    return jsonify(r or {})


@APP.post("/api/sql_undo")
def sql_undo():
    c, e = _require_client()
    if e:
        return e
    body = request.get_json(force=True, silent=True) or {}
    try:
        resp = c.undo_sql_order(body.get("work_id") or "")
    except Exception as ex:  # noqa: BLE001
        return _err(ex)
    return jsonify({"ok": True, "message": str(resp)})


@APP.post("/api/xlsx")
def xlsx():
    _, e = _require_client()
    if e:
        return e
    body = request.get_json(force=True, silent=True) or {}
    field = [str(x) for x in (body.get("field") or [])]
    data = body.get("data") or []
    if not field:
        return jsonify({"error": "field 不能为空"}), 200
    import io

    from flask import send_file
    try:
        from openpyxl import Workbook
        wb = Workbook()
        ws = wb.active
        ws.append(field)
        for row in data:
            ws.append([row.get(f) for f in field])
        buf = io.BytesIO()
        wb.save(buf)
        buf.seek(0)
        return send_file(buf, as_attachment=True, download_name="yearning.xlsx",
                         mimetype="application/vnd.openxmlformats-officedocument."
                                  "spreadsheetml.sheet")
    except Exception as ex:  # noqa: BLE001
        return jsonify({"error": f"xlsx 导出失败: {ex}"}), 200


# ---------------- 单页前端（零外链） ----------------

_PAGE_PATH = Path(__file__).parent / "static" / "index.html"


def _load_page() -> str:
    """读取独立前端文件（static/index.html，自包含零外链）。"""
    try:
        return _PAGE_PATH.read_text(encoding="utf-8")
    except OSError:
        return "<!doctype html><meta charset='utf-8'><p>缺少 static/index.html（前端文件）</p>"


PAGE = _load_page()


def main() -> None:
    global DEFAULT_HOST
    parser = argparse.ArgumentParser(description="Yearning 查询工作台 Web 界面")
    parser.add_argument("--port", type=int, default=7860)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--default-host", default=DEFAULT_HOST,
                        help="登录页默认实例地址")
    args = parser.parse_args()

    DEFAULT_HOST = args.default_host

    print(f"* Yearning 查询工作台: http://{args.host}:{args.port}", flush=True)
    print(f"* 默认实例地址: {DEFAULT_HOST}", flush=True)
    APP.run(host=args.host, port=args.port, debug=False)


if __name__ == "__main__":
    main()
