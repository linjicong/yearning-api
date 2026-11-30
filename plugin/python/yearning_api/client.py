"""Yearning 3.x API 客户端（无公共 SDK，协议逆向自官方前后端源码）。

协议事实（源码取证，Yearning v3.1.9.1 == next 分支，2025-03 提交）：
- 登录  POST /login {username,password}   -> {code:1200, payload:{token,...}}  JWT HS256, 8h 有效
- LDAP  POST /ldap  {username,password}
- REST  前缀 /api/v2，鉴权头 Authorization: Bearer <token>（yee JWT 中间件 AuthScheme=Bearer）
- 数据源 GET /api/v2/fetch/source?tp=query -> [{source, id_c, source_id}]（按用户权限过滤）
- 提交查询工单 POST /api/v2/query/post {source_id, export, text}
- 工单状态 GET /api/v2/fetch/query_status -> bool（true=无需申请/已失效）
- 执行查询 WS GET /api/v2/query/results?source_id=xxx，子协议=裸 JWT
  上行 msgpack {type:4, sql, schema}；心跳文本 "ping"/"pong"
  下行 msgpack {error, results:[{field,data}], query_time, status, heartbeat, is_only, export}
- 查询审核开启时（is_query）：工单 status 1=待审核 2=已批(可查) 3=结束 4=驳回
"""

from __future__ import annotations

import json
import os
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional

import requests


CODE_OK = 1200


def _ca_bundle_path() -> Optional[str]:
    """定位内网 CA PEM（公司自签证书支持）。

    查找顺序：
    1. 环境变量 YEARNING_CA_BUNDLE
    2. yearning_api 包同目录的 *.pem（任意文件名）
    3. ~/.yearning-ca.pem
    返回 None 则用系统默认（certifi）。
    """
    env = os.environ.get("YEARNING_CA_BUNDLE")
    if env and Path(env).exists():
        return env
    here = Path(__file__).parent
    for pem in sorted(here.glob("*.pem")):
        return str(pem)
    home = Path.home() / ".yearning-ca.pem"
    if home.exists():
        return str(home)
    return None


def _make_session() -> requests.Session:
    s = requests.Session()
    ca = _ca_bundle_path()
    if ca:
        s.verify = ca
    return s


@dataclass
class YearningClient:
    """Yearning 3.x REST + WebSocket 客户端。

    参数:
        host: 例如 http://yearning.example.com（不带 /api/v2）
        token: 登录后的 JWT，可跳过 login 直接复用（8 小时有效）
        timeout: REST 请求超时（秒）
    """

    host: str
    token: Optional[str] = None
    timeout: float = 60.0
    user: str = ""
    real_name: str = ""
    session: requests.Session = field(default_factory=_make_session, repr=False)

    @property
    def ca_bundle(self) -> Optional[str]:
        """当前使用的自定义 CA bundle（内网自签证书）；None=系统默认。"""
        v = self.session.verify
        return v if isinstance(v, str) else None

    # ---------- 基础 ----------

    def _base(self) -> str:
        return self.host.rstrip("/")

    def _api(self) -> str:
        return f"{self._base()}/api/v2"

    def _headers(self) -> dict:
        h = {"Content-Type": "application/json"}
        if self.token:
            h["Authorization"] = f"Bearer {self.token}"
        return h

    def _check(self, resp: requests.Response) -> Any:
        """统一响应处理：{code, text, payload}，code==1200 成功。

        payload 非 null 时返回 payload；payload 为 null 且 text 有值时返回 text
        （undo/agreed 等接口的消息放在 text 字段）。
        """
        if resp.status_code == 401:
            raise PermissionError(f"401 未授权/登录过期: {resp.text[:200]}")
        resp.raise_for_status()
        try:
            body = resp.json()
        except ValueError:
            raise RuntimeError(f"非 JSON 响应({resp.status_code}): {resp.text[:200]}")
        code = body.get("code")
        if code != CODE_OK:
            raise RuntimeError(f"Yearning 返回错误 code={code}: {body.get('text')}")
        payload = body.get("payload")
        if payload is None:
            text = body.get("text") or ""
            if text:
                return text
        return payload

    # ---------- 登录 ----------

    def login(self, username: str, password: str, ldap: bool = False) -> dict:
        """登录并保存 token。返回 payload：{token, user/username, real_name, is_record}。"""
        url = f"{self._base()}/{'ldap' if ldap else 'login'}"
        resp = self.session.post(url, json={"username": username, "password": password},
                                 timeout=self.timeout)
        payload = self._check(resp)
        self.token = payload.get("token")
        self.user = payload.get("user") or payload.get("username") or username
        self.real_name = payload.get("real_name", "")
        return payload

    # ---------- 数据源 ----------

    def sources(self, tp: str = "query", idc: str = "") -> list:
        """数据源列表。tp: query|ddl|dml|count|all|idc。返回 [{source, id_c, source_id}]。"""
        params = {"tp": tp}
        if idc:
            params["idc"] = idc
        resp = self.session.get(f"{self._api()}/fetch/source", params=params,
                                headers=self._headers(), timeout=self.timeout)
        return self._check(resp)

    def change_sources(self) -> list:
        """DDL/DML 变更可用数据源（ddl 与 dml 并集，不受查询工单过滤）。"""
        ddl = self.sources("ddl")
        dml = self.sources("dml")
        seen: dict[str, dict] = {}
        for s in ddl + dml:
            seen[s["source_id"]] = s
        return list(seen.values())

    def idc_list(self) -> list:
        resp = self.session.get(f"{self._api()}/fetch/idc", headers=self._headers(),
                                timeout=self.timeout)
        return self._check(resp)

    def is_query_audit(self) -> dict:
        """查询审核开关：{status: bool, export: bool}。status=True 表示查询也要走工单。"""
        resp = self.session.get(f"{self._api()}/fetch/is_query", headers=self._headers(),
                                timeout=self.timeout)
        return self._check(resp)

    def query_status(self) -> bool:
        """当前用户查询工单状态：True=无有效查询工单（需要申请），False=有（可查询）。"""
        resp = self.session.get(f"{self._api()}/fetch/query_status", headers=self._headers(),
                                timeout=self.timeout)
        return self._check(resp)

    # ---------- 查询工单 ----------

    def apply_query_order(self, source_id: str, text: str = "", export: int = 0) -> Any:
        """提交查询工单。返回提示文本。同一用户存在待审工单时后端会返回"工单已存在"。"""
        resp = self.session.post(f"{self._api()}/query/post",
                                  json={"source_id": source_id, "text": text, "export": export},
                                  headers=self._headers(), timeout=self.timeout)
        return self._check(resp)

    def end_query_order(self) -> Any:
        """结束当前用户的查询工单（DELETE /api/v2/query/undo）。"""
        resp = self.session.delete(f"{self._api()}/query/undo", headers=self._headers(),
                                   timeout=self.timeout)
        return self._check(resp)

    # ---------- schema / 表结构 ----------

    def schemas(self, source_id: str, hide: bool = True) -> list:
        """库列表（GET /fetch/base）。hide=True 时剔除 exclude_db_list。"""
        resp = self.session.get(f"{self._api()}/fetch/base",
                                params={"source_id": source_id, "hide": "true" if hide else "false"},
                                headers=self._headers(), timeout=self.timeout)
        return self._check(resp)

    def tables(self, source_id: str, schema: str) -> list:
        """表列表（GET /fetch/table）。"""
        resp = self.session.get(f"{self._api()}/fetch/table",
                                params={"source_id": source_id, "data_base": schema},
                                headers=self._headers(), timeout=self.timeout)
        return self._check(resp)

    def table_fields(self, source_id: str, schema: str, table: str) -> dict:
        """表结构 rows/idx（GET /fetch/fields）。"""
        resp = self.session.get(f"{self._api()}/fetch/fields",
                                params={"source_id": source_id, "data_base": schema, "table": table},
                                headers=self._headers(), timeout=self.timeout)
        return self._check(resp)

    def query_tree(self, source_id: str) -> list:
        """查询页专用库树（GET /query/schema），返回 [{title,key,expand,children}]。"""
        resp = self.session.get(f"{self._api()}/query/schema",
                                params={"source_id": source_id},
                                headers=self._headers(), timeout=self.timeout)
        return self._check(resp)

    def query_tables(self, source_id: str, schema: str) -> list:
        """查询页专用表列表（GET /query/tables，参数 schema）。"""
        resp = self.session.get(f"{self._api()}/query/tables",
                                params={"source_id": source_id, "schema": schema},
                                headers=self._headers(), timeout=self.timeout)
        return self._check(resp)

    # ---------- DDL/DML SQL 工单 ----------

    def post_sql_order(self, source_id: str, data_base: str, table: str, sql: str,
                       text: str, type_: int = 1, backup: int = 0, delay: str = "none",
                       tables: list | None = None, relevant: list | None = None) -> Any:
        """提交 SQL 工单。type_: 1=DML 0=DDL。其余字段由后端补全（work_id/status 等）。"""
        body = {
            "type": type_, "source_id": source_id, "data_base": data_base, "table": table,
            "sql": sql, "text": text, "backup": backup, "delay": delay,
            "tables": tables or [], "relevant": relevant or [],
            "idc": "", "source": "",
        }
        resp = self.session.post(f"{self._api()}/common/post", json=body,
                                 headers=self._headers(), timeout=self.timeout)
        return self._check(resp)

    def sql_test(self, source_id: str, data_base: str, sql: str, kind: int) -> list:
        """SQL 预审核（PUT /fetch/test），kind: 0=DDL 1=DML。返回审核结果列表。"""
        resp = self.session.put(f"{self._api()}/fetch/test",
                                json={"source_id": source_id, "data_base": data_base,
                                      "sql": sql, "kind": kind},
                                headers=self._headers(), timeout=self.timeout)
        return self._check(resp)

    def undo_sql_order(self, work_id: str) -> Any:
        """撤销我的 SQL 工单（POST /audit/order/state {tp:"undo"}，状态置 6）。"""
        resp = self.session.post(f"{self._api()}/audit/order/state",
                                 json={"tp": "undo", "work_id": work_id},
                                 headers=self._headers(), timeout=self.timeout)
        return self._check(resp)

    # ---------- 我的工单（WebSocket 列表） ----------

    def my_orders(self, page: int = 1, page_size: int = 20, type_: int = 2, status: int = 8) -> dict:
        """我的 SQL 工单列表（GET /common/list 为 WebSocket JSON 协议，此处走 HTTP 等价封装）。

        注意：3.x 后端该列表是 WebSocket 接口；本方法在自建辅助层（ws_list_orders）实现。
        """
        from yearning_api.ws import ws_list_orders

        return ws_list_orders(self, page=page, page_size=page_size, type_=type_, status=status)

    def query_orders(self, page: int = 1, page_size: int = 20, status: int = 7,
                     tp: str = "order") -> dict:
        """查询工单列表（GET /audit/query/list?tp=order|record，WebSocket JSON 协议）。"""
        from yearning_api.ws import ws_query_orders

        return ws_query_orders(self, page=page, page_size=page_size, status=status, tp=tp)

    # ---------- 查询执行（WebSocket + msgpack） ----------

    def execute(self, source_id: str, sql: str, schema: str, timeout: float = 120.0,
                export: bool = False, wait_audit: float = 0.0,
                auto_limit: bool = True) -> dict:
        """在指定数据源上执行查询并返回结果集。

        流程：若开启查询审核且当前无有效工单（query_status() 为 True），
        可先 apply_query_order() 再由审核人批准；wait_audit>0 时轮询等待批准。

        auto_limit=True（默认）时裸 SELECT（无 LIMIT）自动补 LIMIT 1000，
        结果里带 auto_limit=True 标记。

        返回: {status, error, query_time, results: [{field:[{title,...}], data:[{col:val}]}],
               export, heartbeat, is_only, auto_limit}
        """
        from yearning_api.ws import ws_execute

        return ws_execute(self, source_id, sql, schema, timeout=timeout, export=export,
                          wait_audit=wait_audit, auto_limit=auto_limit)

    # ---------- 调试 ----------

    def whoami(self) -> dict:
        resp = self.session.get(f"{self._api()}/fetch/userinfo", headers=self._headers(),
                                timeout=self.timeout)
        return self._check(resp)

    def __repr__(self) -> str:  # pragma: no cover
        t = self.token[:12] + "..." if self.token else "None"
        return f"<YearningClient host={self.host!r} user={self.user!r} token={t}>"


# ---------- 便捷函数 ----------


def connect(host: str, username: str = "", password: str = "", ldap: bool = False,
            token: str = "") -> YearningClient:
    """快速构建客户端：给 token 直接复用；给账号密码则登录。"""
    c = YearningClient(host=host, token=token or None)
    if not c.token and username:
        c.login(username, password, ldap=ldap)
    return c


def pretty(data: Any, indent: int = 2) -> str:
    """JSON 美化输出辅助。"""
    try:
        return json.dumps(data, ensure_ascii=False, indent=indent, default=str)
    except TypeError:
        return str(data)


QUERY_STATE_TEXT = {1: "待审核", 2: "已批准(可查询)", 3: "已结束", 4: "已驳回"}
ORDER_STATE_TEXT = {
    0: "REJECT", 1: "SUCCESS", 2: "AUDIT", 3: "PROCESS", 4: "ERROR",
    5: "WAIT", 6: "Undo", 7: "Terminate",
}


def state_text(state: int, kind: str = "query") -> str:
    m = QUERY_STATE_TEXT if kind == "query" else ORDER_STATE_TEXT
    return m.get(state, str(state))
