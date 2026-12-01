# -*- coding: utf-8 -*-
"""Yearning plugin 的 Python 桥（被 Host 经 subprocess 调用，stdio JSON 行协议）.

用法:
    python bridge.py <command> [args...]

命令（一行 JSON 输出，code==0 成功）:
    state                 登录态 + 实例地址
    login {user,password,host,ldap}
    logout
    sources               查询数据源列表
    schemas {source_id}   库列表
    status                审核开关 + 工单状态
    apply {source_id,text,export}
    query {source_id,schema,sql,wait_audit}
    end                   结束当前查询工单
    save_conf {host}      保存默认实例地址

token 缓存在 ~/.yearning-cli.json（与 CLI/Web 共享），8h 有效。
"""

from __future__ import annotations

import json
import os
import re
import sys
import time
from datetime import datetime
from pathlib import Path

# 孤立代理（U+D800–U+DFFF）无法编码成 UTF-8。上游脏数据若带进来，会让整行 JSON
# 输出或 xlsx 保存直接失败（openpyxl 以 utf-8 严格编码）。统一换成 U+FFFD：
# 损坏可见，但不中断 stdio 协议与导出。
_LONE_SURROGATE_RE = re.compile("[\ud800-\udfff]")


def _safe_text(s: str) -> str:
    """把字符串中的孤立代理换成 U+FFFD，其余字符原样保留。"""
    return _LONE_SURROGATE_RE.sub("\ufffd", s)


# ---------------- 时间戳格式化（与 client.js 的 tryFormatTs 规则一致） ----------------
# Yearning/Go 后端把 MySQL 时间字段回成 Protobuf Timestamp 字符串
# `Timestamp(seconds=1787310814, nanoseconds=0)`，界面表格会转成本地可读时间，
# 但导出曾把裸值写进文件。这里在**写文件的一端**再做一次同样的转换：
#   * 前端 bundle 可能尚未重建（改 client.js 需要重建 Web 产物），服务端兜底后
#     Excel 立刻正确；
#   * 两边都转也不会出问题 —— 已格式化的文本不再匹配下列规则，保持原样（幂等）。
_TS_NAME_RE = re.compile(r"(time|date|_at$|^at$|^ts$|created|updated|expire|approve)",
                         re.I)
_PROTO_TS_RE = re.compile(r"^Timestamp\(seconds=(\d+)(?:,\s*nanoseconds=(\d+))?\)$",
                          re.I)


def _fmt_local(ms: int) -> str:
    """本地时区的 '2024/6/1 08:12:05'，与浏览器 toLocaleString('zh-CN') 对齐。"""
    dt = datetime.fromtimestamp(ms / 1000)
    return (f"{dt.year}/{dt.month}/{dt.day} "
            f"{dt.hour:02d}:{dt.minute:02d}:{dt.second:02d}")


def _try_format_ts(name: str, raw):
    """命中时间戳规则返回本地可读文本，否则返回 None（调用方保持原值）。"""
    if raw is None or raw is True or raw is False:
        return None
    s = raw if isinstance(raw, str) else str(raw)
    s = s.strip()
    m = _PROTO_TS_RE.match(s)
    if m:
        nanos = int(m.group(2) or 0)
        return _fmt_local(int(m.group(1)) * 1000 + nanos // 1_000_000)
    # 裸数字 unix 秒/毫秒 —— 仅列名含时间语义才转，避免误转订单号等大数字
    if _TS_NAME_RE.search(str(name)) and re.fullmatch(r"\d{10,13}", s):
        ms = int(s) * 1000 if len(s) == 10 else int(s)
        dt = datetime.fromtimestamp(ms / 1000)
        if 1971 < dt.year < 2100:
            return _fmt_local(ms)
    return None


def _configure_stdio() -> None:
    """把 stdio 固定成 UTF-8，与 Host(Node) 的读写保持一致。

    Host 用 ``stdin.write(JSON.stringify(...))`` 写 UTF-8 字节，读 stdout 也按
    UTF-8 解码。但子进程 stdio 默认跟随 locale（中文 Windows 为 GBK），errors
    默认是 surrogateescape —— 此前只改了 stdout/stderr，**漏了 stdin**，于是
    daemon 里 ``for line in sys.stdin`` 把 UTF-8 中文按 GBK 解码：多数情况变成
    静默乱码（工单说明、中文 SQL 字面量都会被打坏），GBK 解不掉的落单字节则
    变成孤立代理 ``\\udcXX``，写进单元格后 openpyxl 编码失败：

        'utf-8' codec can't encode character '\\udca6' in position 4:
        surrogates not allowed
    """
    for stream, errors in ((sys.stdin, "strict"),
                           (sys.stdout, "strict"),
                           (sys.stderr, "backslashreplace")):
        if stream is None or not hasattr(stream, "reconfigure"):
            continue
        try:
            enc = (getattr(stream, "encoding", "") or "").replace("-", "").lower()
            if enc == "utf8" and getattr(stream, "errors", "") == errors:
                continue
            stream.reconfigure(encoding="utf-8", errors=errors)
        except (AttributeError, ValueError, OSError):
            # 非常规流（如被替换过的 sys.stdout）：保持原样，不影响主流程
            pass


_configure_stdio()

# 定位 yearning_api：插件包内 python/ 目录优先，其次工作区
_HERE = Path(__file__).parent
_CANDIDATES = [
    _HERE.parent / "python" / "yearning_api",   # bundle 内（未打包时开发布局）
    _HERE,                                       # plugin/python 直接放 yearning_api
    Path("D:\\ai-workspace\\yearning\\yearning_api"),
]
for _c in _CANDIDATES:
    if (_c / "client.py").exists():
        sys.path.insert(0, str(_c.parent))
        break

CONF_PATH = Path.home() / ".yearning-cli.json"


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


def _client():
    from yearning_api.client import YearningClient

    conf = _load_conf()
    host = conf.get("host")
    token = conf.get("token")
    if not host or not token:
        return None
    c = YearningClient(host=host, token=token)
    c.user = conf.get("user", "")
    c.real_name = conf.get("real_name", "")
    return c


# daemon 模式的输出接管（_SINK(msg_dict) 非 None 时 out() 不直接打印）
_SINK = None


def out(ok: bool, payload=None, error: str = "", text: str = ""):
    """一行 JSON 输出。payload 为 null 时用 text 兜底（后端某些接口信息在 text）。"""
    if payload is None and not error and text:
        payload = text
    msg = {"ok": ok, "payload": payload, "error": error}
    if _SINK is not None:
        _SINK(msg)
        sys.exit(0 if ok else 1)
    print(_safe_text(json.dumps(msg, ensure_ascii=False, default=str)))
    sys.exit(0 if ok else 1)


# ---------------- 自动登录凭据（~/.yearning-cred.json，600 权限） ----------------
# 用户勾选「自动登录」后保存；token 8h 过期时自动重登续期。退出登录即删除。

CRED_PATH = Path.home() / ".yearning-cred.json"


def _load_cred() -> dict:
    try:
        if CRED_PATH.exists():
            return json.loads(CRED_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        pass
    return {}


def _save_cred(cred: dict) -> None:
    try:
        CRED_PATH.write_text(json.dumps(cred, ensure_ascii=False, indent=2), encoding="utf-8")
        try:
            os.chmod(CRED_PATH, 0o600)
        except OSError:
            pass
    except OSError:
        pass


def _clear_cred() -> None:
    try:
        CRED_PATH.unlink()
    except OSError:
        pass


def _auto_relogin() -> bool:
    """凭据存在时自动重登（token 过期续期）。成功返回 True。"""
    cred = _load_cred()
    if not cred.get("password"):
        return False
    try:
        from yearning_api.client import YearningClient
        host = cred.get("host") or _load_conf().get("host") or ""
        if not host:
            return False
        c = YearningClient(host=host)
        c.login(cred.get("user", ""), cred.get("password", ""), ldap=bool(cred.get("ldap")))
        _save_conf({"host": host, "token": c.token, "user": c.user, "real_name": c.real_name})
        return True
    except Exception:  # noqa: BLE001
        return False


# ---------------- 缓存（数据库/表名列表） ----------------
# 文件缓存（~/.yearning-cli-cache.json），按 host+source_id 键控。
# 失效策略：TTL 过期或显式 refresh；换 host 自动失效。

CACHE_PATH = Path.home() / ".yearning-cli-cache.json"
CACHE_TTL = 3600  # 秒


def _cache_key(host: str, source_id: str, kind: str) -> str:
    return f"{host}::{source_id}::{kind}"


def _cache_load() -> dict:
    try:
        if CACHE_PATH.exists():
            return json.loads(CACHE_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        pass
    return {}


def _cache_save(data: dict) -> None:
    try:
        CACHE_PATH.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    except OSError:
        pass


def cache_get(host: str, source_id: str, kind: str, ttl: float = None):
    """命中且未过期返回数据，否则 None。ttl=None 用全局 CACHE_TTL。"""
    if ttl is None:
        ttl = CACHE_TTL
    data = _cache_load()
    ent = data.get(_cache_key(host, source_id, kind))
    if not isinstance(ent, dict):
        return None
    ts = ent.get("ts", 0)
    if time.time() - ts > ttl:
        return None
    return ent.get("data")


def cache_put(host: str, source_id: str, kind: str, payload) -> None:
    data = _cache_load()
    # 顺带清掉过期项与旧 host 的项（写时懒清理）
    now = time.time()
    cleaned = {}
    for k, v in data.items():
        if isinstance(v, dict) and now - v.get("ts", 0) <= CACHE_TTL and k.split("::")[0] == host:
            cleaned[k] = v
    cleaned[_cache_key(host, source_id, kind)] = {"ts": now, "data": payload}
    _cache_save(cleaned)


def main(retried: bool = False) -> None:
    """执行一条命令。retried=True 表示这是自动重登后的重试（不再递归）。"""
    args = sys.argv[1:]
    if not args or args[0] == "--daemon":
        out(False, error="no command")

    cmd, rest = args[0], args[1:]
    body = {}
    if rest and rest[0]:
        try:
            body = json.loads(rest[0])
        except ValueError:
            body = {}

    try:
        if cmd == "state":
            conf = _load_conf()
            out(True, {
                "host": conf.get("host", ""),
                "user": conf.get("user", ""),
                "real_name": conf.get("real_name", ""),
                "logged_in": bool(conf.get("token")),
            })

        elif cmd == "boot":
            # 首屏合并加载：state + status + sources (+ 自动选中源的 schemas/tables
            # + 可选 change_sources)
            # 一个 Python 进程返回全部首屏数据，替代 4-5 次独立调用（每次 ~1s 进程开销）。
            # last_schemas: 前端 localStorage 的 {source_id: schema} 记忆，用于选库。
            # order_zone_open: 工单区展开时预取 change_sources（命中缓存秒回）。
            conf = _load_conf()
            payload = {
                "host": conf.get("host", ""),
                "user": conf.get("user", ""),
                "real_name": conf.get("real_name", ""),
                "logged_in": False,
            }
            if conf.get("token"):
                payload["logged_in"] = True
                try:
                    from yearning_api.client import YearningClient
                    c = YearningClient(host=conf["host"], token=conf["token"])
                    payload["audit"] = c.is_query_audit()
                    payload["query_valid"] = c.query_status()
                    srcs = c.sources("query")
                    payload["sources"] = srcs
                    # 工单区展开时顺带预取变更源（5 分钟缓存优先）
                    if body.get("order_zone_open"):
                        csrcs = cache_get(c.host, "", "change_sources", ttl=300)
                        if csrcs is None:
                            try:
                                csrcs = c.change_sources()
                                cache_put(c.host, "", "change_sources", csrcs)
                            except Exception:
                                csrcs = None
                        if csrcs is not None:
                            payload["change_sources"] = csrcs
                    # 自动选中场景：工单生效时列表只剩 1 个源 —— 预取它的库/表
                    if srcs and len(srcs) == 1:
                        sid = srcs[0]["source_id"]
                        last = (body.get("last_schemas") or {}).get(sid)
                        dbs = cache_get(c.host, sid, "schemas")
                        if dbs is None:
                            try:
                                dbs = c.schemas(sid)
                                cache_put(c.host, sid, "schemas", dbs)
                            except Exception:
                                dbs = []
                        payload["auto"] = {"source_id": sid, "schemas": dbs}
                        if dbs:
                            use = last if last in dbs else dbs[0]
                            payload["auto"]["schema"] = use
                            tbls = cache_get(c.host, sid, f"tables::{use}")
                            if tbls is None:
                                tbls = []
                                try:
                                    tbls = c.tables(sid, use)
                                except Exception:
                                    tbls = []
                                if tbls:
                                    cache_put(c.host, sid, f"tables::{use}", tbls)
                                else:
                                    try:
                                        r = c.execute(sid, "SHOW TABLES", use, timeout=60)
                                        if not r.get("error") and not r.get("status") and r.get("results"):
                                            rows = r["results"][0].get("data") or []
                                            tbls = [str(list(rw.values())[0]) for rw in rows if rw]
                                            cache_put(c.host, sid, f"tables::{use}", tbls)
                                    except Exception:
                                        tbls = []
                            payload["auto"]["tables"] = tbls
                except Exception as e:  # noqa: BLE001
                    # token 过期：有凭据则自动重登并重试一次 boot
                    if not retried and _auto_relogin():
                        main(retried=True)
                        return
                    msg = str(e)
                    payload["boot_error"] = msg
                    # token 失效且无法自动重登：清 token 按未登录处理（前端直接显示登录卡）
                    if ("401" in msg or "jwt" in msg.lower()
                            or "segments" in msg or "登录过期" in msg):
                        conf2 = _load_conf()
                        conf2.pop("token", None)
                        _save_conf(conf2)
                        payload["logged_in"] = False
                        payload.pop("boot_error", None)
            out(True, payload)

        elif cmd == "login":
            from yearning_api.client import YearningClient

            host = (body.get("host") or _load_conf().get("host") or "").rstrip("/")
            if not host:
                out(False, error="host is empty")
            c = YearningClient(host=host)
            payload = c.login(body.get("user", ""), body.get("password", ""),
                              ldap=bool(body.get("ldap")))
            _save_conf({"host": host, "token": c.token, "user": c.user,
                        "real_name": c.real_name})
            # 自动登录凭据：勾选 remember 时保存；不勾则清除旧凭据
            if body.get("remember"):
                _save_cred({
                    "host": host, "user": body.get("user", ""),
                    "password": body.get("password", ""),
                    "ldap": bool(body.get("ldap")),
                })
            else:
                _clear_cred()
            out(True, {"user": c.user, "real_name": c.real_name, "host": host,
                       "auto_login": bool(body.get("remember"))})

        elif cmd == "logout":
            conf = _load_conf()
            conf.pop("token", None)
            _save_conf(conf)
            _clear_cred()  # 退出登录同时清除自动登录凭据
            out(True, {"ok": True})

        elif cmd == "save_conf":
            host = (body.get("host") or "").rstrip("/")
            if not host:
                out(False, error="host is empty")
            conf = _load_conf()
            conf["host"] = host
            _save_conf(conf)
            out(True, {"host": host})

        else:
            c = _client()
            if c is None:
                out(False, error="not logged in")
            if cmd == "sources":
                # 注意：查询工单激活时后端会过滤到单源，此列表是动态语义 —— 不缓存
                out(True, {"data": c.sources("query")})
            elif cmd == "change_sources":
                # DDL/DML 变更源（ddl∪dml 权限并集，不受查询工单影响）—— 短缓存 5 分钟
                hit = cache_get(c.host, "", "change_sources", ttl=300)
                if hit is not None:
                    out(True, {"data": hit, "cached": True})
                    return
                data = c.change_sources()
                cache_put(c.host, "", "change_sources", data)
                out(True, {"data": data, "cached": False})
            elif cmd == "schemas":
                sid = body.get("source_id", "")
                refresh = bool(body.get("refresh"))
                if not refresh:
                    hit = cache_get(c.host, sid, "schemas")
                    if hit is not None:
                        out(True, {"data": hit, "cached": True})
                        return
                data = None
                err = None
                try:
                    data = c.schemas(sid)
                except Exception as e:  # noqa: BLE001
                    err = str(e)
                if not data:
                    # 回退：走工单查询通道 SHOW DATABASES（已批准工单可用且更稳）
                    try:
                        r = c.execute(sid, "SHOW DATABASES", "information_schema", timeout=60)
                        if not r.get("error") and not r.get("status") and r.get("results"):
                            rows = r["results"][0].get("data") or []
                            data = [str(list(row.values())[0]) for row in rows if row]
                    except Exception as e:  # noqa: BLE001
                        err = err or str(e)
                if data:
                    cache_put(c.host, sid, "schemas", data)
                    out(True, {"data": data, "cached": False})
                else:
                    out(False, error=err or "库列表获取失败")
            elif cmd == "fields":
                sid = body.get("source_id", "")
                schema = body.get("schema", "")
                table = body.get("table", "")
                kind = f"fields::{schema}::{table}"
                if not body.get("refresh"):
                    hit = cache_get(c.host, sid, kind)
                    if hit is not None:
                        out(True, {"data": hit, "cached": True})
                        return
                cols = []
                try:
                    d = c.table_fields(sid, schema, table)
                    rows = d.get("rows") or [] if isinstance(d, dict) else []
                    for rw in rows:
                        cols.append(str(rw.get("field") or rw.get("Field") or ""))
                    cols = [x for x in cols if x]
                except Exception:
                    cols = []
                if cols:
                    cache_put(c.host, sid, kind, cols)
                    out(True, {"data": cols, "cached": False})
                else:
                    out(False, error="列名获取失败")
            elif cmd == "tables":
                sid = body.get("source_id", "")
                schema = body.get("schema", "")
                refresh = bool(body.get("refresh"))
                if not refresh:
                    hit = cache_get(c.host, sid, f"tables::{schema}")
                    if hit is not None:
                        out(True, {"data": hit, "cached": True})
                        return
                data = None
                err = None
                try:
                    data = c.tables(sid, schema)
                except Exception as e:  # noqa: BLE001
                    err = str(e)
                if not data:
                    # 回退：走工单查询通道 SHOW TABLES（已批准工单可用且更稳）
                    try:
                        r = c.execute(sid, "SHOW TABLES", schema, timeout=60)
                        if not r.get("error") and not r.get("status") and r.get("results"):
                            rows = r["results"][0].get("data") or []
                            data = [str(list(row.values())[0]) for row in rows if row]
                    except Exception as e:  # noqa: BLE001
                        err = err or str(e)
                if data:
                    cache_put(c.host, sid, f"tables::{schema}", data)
                    out(True, {"data": data, "cached": False})
                else:
                    out(False, error=err or "表名列表获取失败")
            elif cmd == "status":
                audit = c.is_query_audit()
                valid = c.query_status()
                out(True, {"audit": audit, "query_valid": valid})
            elif cmd == "apply":
                resp = c.apply_query_order(
                    body.get("source_id", ""), text=body.get("text", ""),
                    export=1 if body.get("export") else 0)
                payload = {"message": str(resp)}
                try:
                    payload["audit"] = c.is_query_audit()
                    payload["query_valid"] = c.query_status()
                except Exception:  # noqa: BLE001
                    pass
                out(True, payload)
            elif cmd == "query":
                r = c.execute(body.get("source_id", ""), body.get("sql", ""),
                              body.get("schema", ""), timeout=180.0,
                              wait_audit=float(body.get("wait_audit") or 0))
                out(True, r)
            elif cmd == "end":
                resp = c.end_query_order()
                out(True, {"message": str(resp)})
            elif cmd == "sql_test":
                rows = c.sql_test(body.get("source_id", ""), body.get("data_base", ""),
                                  body.get("sql", ""), int(body.get("kind", 1)))
                if isinstance(rows, dict):
                    out(True, {"data": rows.get("data") or [], "count": rows.get("count", 0)})
                else:
                    out(True, {"data": rows or [], "count": len(rows or [])})
            elif cmd == "sql_post":
                resp = c.post_sql_order(
                    body.get("source_id", ""), body.get("data_base", ""),
                    body.get("table", ""), body.get("sql", ""),
                    text=body.get("text", ""),
                    type_=int(body.get("type", 1)),
                    backup=1 if body.get("backup") else 0,
                    delay=body.get("delay") or "none")
                out(True, {"message": str(resp)})
            elif cmd == "sql_orders":
                r = c.my_orders(page=int(body.get("page") or 1),
                                page_size=int(body.get("page_size") or 20),
                                type_=int(body.get("type", 2)),
                                status=int(body.get("status", 8)))
                out(True, r)
            elif cmd == "sql_undo":
                resp = c.undo_sql_order(body.get("work_id", ""))
                out(True, {"message": str(resp)})
            elif cmd == "xlsx":
                # 结果导出 xlsx（openpyxl）：写临时文件返回路径
                import tempfile

                try:
                    from openpyxl import Workbook
                except ImportError:
                    out(False, error="openpyxl 未安装: pip install openpyxl")
                field = [_safe_text(str(f)) for f in (body.get("field") or [])]
                data = body.get("data") or []
                for row in data:
                    if not isinstance(row, dict):
                        out(False, error=f"xlsx data 每行必须是对象，收到 {type(row).__name__}")
                wb = Workbook()
                ws = wb.active
                ws.title = "result"
                ws.append(field)
                for row in data:
                    vals = []
                    for f in field:
                        v = row.get(f)
                        # 时间戳列转本地可读时间（与界面表格一致；幂等，见 _try_format_ts）
                        ts = _try_format_ts(f, v)
                        if ts is not None:
                            vals.append(ts)
                        elif isinstance(v, str):
                            # 兜底：上游若仍送来孤立代理（openpyxl 以 utf-8 严格编码，
                            # 遇到就抛 "surrogates not allowed"），逐格过滤
                            vals.append(_safe_text(v))
                        else:
                            vals.append(v)
                    ws.append(vals)
                # 列宽自适应（近似）
                for i, name in enumerate(field, 1):
                    width = max(len(str(name)), *(len(str(row.get(name) or "")) for row in data[:200])) if data else len(str(name))
                    ws.column_dimensions[ws.cell(row=1, column=i).column_letter].width = min(max(width + 2, 8), 60)
                fd, path = tempfile.mkstemp(prefix="yearning_export_", suffix=".xlsx")
                os.close(fd)
                wb.save(path)
                out(True, {"file": path})
            else:
                out(False, error=f"unknown command: {cmd}")
    except PermissionError as e:
        # token 过期（REST 401）：有保存凭据则自动重登一次并重跑当前命令
        if not retried and _auto_relogin():
            main(retried=True)
            return
        out(False, error=f"登录过期或未授权: {e}")
    except Exception as e:  # noqa: BLE001
        msg = str(e)
        # wss 连接被拒也常见于 token 失效 —— 有凭据时自动重登重试一次
        if (not retried and _load_cred().get("password")
                and ("Connection to remote host was lost" in msg
                     or "401" in msg or "invalid or expired jwt" in msg)):
            if _auto_relogin():
                main(retried=True)
                return
        out(False, error=msg)


def daemon_loop() -> None:
    """常驻模式：stdin 每行 {"id":n,"cmd":...,"body":{...}}，stdout 每行 {"id":n,...}。

    复用 main() 单次执行体（out() 经 _SINK 捕获），单条命令异常不致死。
    父进程关闭 stdin 时退出。启动后先发一行 ready 心跳。
    """
    global _SINK
    print(_safe_text(json.dumps({"ok": True, "payload": {"daemon": "ready"}, "error": ""},
                                ensure_ascii=False)), flush=True)
    while True:
        # 显式 readline：stdin 若出现非法字节（不应发生），报错退出而不是静默
        # 降级成乱码（Host 侧会回退一次性进程并拿到可读错误）
        try:
            line = sys.stdin.readline()
        except (UnicodeDecodeError, ValueError) as e:
            print(_safe_text(json.dumps({"ok": False, "payload": None,
                                         "error": f"stdin 解码失败: {e}"},
                                        ensure_ascii=False)), flush=True)
            return
        if not line:
            return
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except ValueError:
            continue
        rid = req.get("id")
        cmd = req.get("cmd", "")
        body = req.get("body") or {}
        holder: dict = {}

        def sink(msg):
            holder["msg"] = msg

        sys.argv = ["bridge.py", cmd, json.dumps(body, ensure_ascii=False)]
        _SINK = sink
        try:
            main(retried=False)
        except SystemExit:
            pass
        except Exception as e:  # noqa: BLE001  不应到达（main 已兜底），双保险
            holder["msg"] = {"ok": False, "payload": None, "error": str(e)}
        finally:
            _SINK = None
        msg = holder.get("msg") or {"ok": False, "payload": None, "error": "no response"}
        msg["id"] = rid
        print(_safe_text(json.dumps(msg, ensure_ascii=False, default=str)), flush=True)


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--daemon":
        daemon_loop()
    else:
        main()
