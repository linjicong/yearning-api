"""yearning-cli — Yearning 3.x 命令行客户端。

把「手动登录 Yearning → 点工单申请 → 申请数据源 → 查询数据」工程化为命令行/API。

用法示例:
    python -m yearning_api.cli login -H http://yearning.example.com -u user -p pass
    python -m yearning_api.cli sources
    python -m yearning_api.cli apply -s <source_id> -t "查订单数据"
    python -m yearning_api.cli query -s <source_id> -d mydb -q "SELECT 1" --wait-audit 60
    python -m yearning_api.cli status
    python -m yearning_api.cli orders
    python -m yearning_api.cli end

配置文件 ~/.yearning-cli.json 保存 host/token（token 8 小时有效，过期重新 login）。
"""

from __future__ import annotations

import argparse
import getpass
import json
import os
import sys
from pathlib import Path

CONF_PATH = Path(os.environ.get("YEARNING_CLI_CONF", Path.home() / ".yearning-cli.json"))

STATE_KEYS = ("host", "token", "user", "real_name")


def _load_state() -> dict:
    if CONF_PATH.exists():
        try:
            return json.loads(CONF_PATH.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
    return {}


def _save_state(st: dict) -> None:
    CONF_PATH.write_text(json.dumps(st, ensure_ascii=False, indent=2), encoding="utf-8")
    try:  # 收紧权限（非关键，失败忽略）
        os.chmod(CONF_PATH, 0o600)
    except OSError:
        pass


def _client_from_state(timeout: float = 60.0):
    from yearning_api.client import YearningClient

    st = _load_state()
    host = st.get("host") or os.environ.get("YEARNING_HOST", "")
    token = st.get("token") or os.environ.get("YEARNING_TOKEN", "")
    if not host:
        sys.exit("未配置 host：请先 login，或设置 YEARNING_HOST/YEARNING_TOKEN 环境变量")
    if not token:
        sys.exit("未登录：请先 login，或设置 YEARNING_TOKEN 环境变量")
    c = YearningClient(host=host, token=token, timeout=timeout)
    c.user = st.get("user", "")
    c.real_name = st.get("real_name", "")
    return c


def _print(data, plain: bool = False):
    if plain:
        print(json.dumps(data, ensure_ascii=False, default=str))
    else:
        from yearning_api.client import pretty

        print(pretty(data))


# ---------------- 子命令 ----------------


def cmd_login(args):
    from yearning_api.client import YearningClient

    password = args.password or getpass.getpass(f"Yearning 密码({args.username}): ")
    c = YearningClient(host=args.host, timeout=args.timeout)
    payload = c.login(args.username, password, ldap=args.ldap)
    _save_state({"host": args.host, "token": c.token, "user": c.user,
                 "real_name": c.real_name})
    print(f"登录成功: {c.user} ({c.real_name})  token 已保存到 {CONF_PATH}")
    if args.show_token:
        print(f"token: {c.token}")
    _print(payload) if args.verbose else None


def cmd_sources(args):
    c = _client_from_state(args.timeout)
    data = c.sources(tp=args.type)
    if args.plain:
        _print(data, plain=True)
        return
    print(f"{'数据源':<30}{'IDC':<12}source_id")
    for s in data:
        print(f"{s.get('source', ''):<30}{s.get('id_c', s.get('idc', '')):<12}{s.get('source_id', '')}")


def cmd_apply(args):
    c = _client_from_state(args.timeout)
    text = args.text or f"CLI 申请查询: {args.source_id}"
    resp = c.apply_query_order(args.source_id, text=text, export=1 if args.export else 0)
    print(f"工单已提交: {resp}")
    print("等待审核人批准后用 query 命令执行查询。")
    if args.wait_audit > 0:
        print(f"轮询等待批准(最长 {args.wait_audit}s)...")
        from yearning_api.ws import _wait_query_ready

        _wait_query_ready(c, args.wait_audit)
        print("工单已批准，可以查询。")


def cmd_query(args):
    c = _client_from_state(args.timeout)
    sql = args.sql
    if args.file:
        sql = Path(args.file).read_text(encoding="utf-8")
    if not sql:
        sys.exit("SQL 为空：用 -q 或 --file 提供")
    result = c.execute(args.source_id, sql, args.schema, timeout=args.wait,
                       wait_audit=args.wait_audit)
    if result.get("error"):
        sys.exit(f"查询失败: {result['error']}")
    if result.get("status"):
        sys.exit("查询工单已失效/过期（status=True）：请重新 apply 后再查询")
    print(f"耗时 {result.get('query_time')} ms, 结果集 {len(result.get('results', []))} 个")
    for i, r in enumerate(result.get("results", []), 1):
        print(f"--- 结果 {i} ({len(r['data'])} 行) ---")
        fields = r["field"]
        if r["data"]:
            print("\t".join(fields))
            for row in r["data"][: args.rows]:
                print("\t".join(str(row.get(f, "")) for f in fields))
        else:
            print("(空)")
    if args.json_out:
        _print(result, plain=True)


def cmd_status(args):
    c = _client_from_state(args.timeout)
    audit = c.is_query_audit()
    valid = c.query_status()
    print(f"查询审核开关: {'开(查询需工单)' if audit.get('status') else '关(直接可查)'}")
    print(f"导出开关: {'开' if audit.get('export') else '关'}")
    print(f"当前用户查询工单: {'无/已过期(需申请)' if valid else '有效(可查询)'}")


def cmd_orders(args):
    c = _client_from_state(args.timeout)
    if args.kind == "query":
        data = c.query_orders(page=args.page, page_size=args.page_size, tp=args.tp)
        rows = data.get("data", [])
        from yearning_api.client import state_text

        print(f"{'work_id':<22}{'用户':<14}{'状态':<16}{'申请时间':<18}数据源")
        for r in rows:
            print(f"{r.get('work_id', ''):<22}{r.get('username', ''):<14}"
                  f"{state_text(r.get('status', 0), 'query'):<16}{r.get('date', ''):<18}"
                  f"{r.get('source_id', '')}")
    else:
        data = c.my_orders(page=args.page, page_size=args.page_size, type_=args.type)
        rows = data.get("data", [])
        from yearning_api.client import state_text

        print(f"{'work_id':<22}{'类型':<6}{'状态':<12}{'时间':<18}库.表")
        for r in rows:
            t = "DML" if r.get("type") == 1 else "DDL"
            print(f"{r.get('work_id', ''):<22}{t:<6}{state_text(r.get('status', 0), 'order'):<12}"
                  f"{r.get('date', ''):<18}{r.get('data_base', '')}.{r.get('table', '')}")
    if args.plain:
        _print(data, plain=True)


def cmd_end(args):
    c = _client_from_state(args.timeout)
    print(c.end_query_order())


def cmd_tree(args):
    c = _client_from_state(args.timeout)
    if args.schema:
        data = c.query_tables(args.source_id, args.schema)
        print("\n".join(str(x) for x in data))
    else:
        data = c.query_tree(args.source_id)
        for db in data:
            print(db.get("title", db.get("key", "")))


def cmd_whoami(args):
    c = _client_from_state(args.timeout)
    _print(c.whoami(), plain=args.plain)


def cmd_test_sql(args):
    c = _client_from_state(args.timeout)
    sql = args.sql
    if args.file:
        sql = Path(args.file).read_text(encoding="utf-8")
    data = c.sql_test(args.source_id, args.schema, sql, kind=1 if args.kind == "dml" else 0)
    _print(data, plain=args.plain)


# ---------------- 参数 ----------------


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="yearning-cli", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--timeout", type=float, default=60.0, help="HTTP 超时秒数")
    sub = p.add_subparsers(dest="cmd", required=True)

    sp = sub.add_parser("login", help="登录并保存 token")
    sp.add_argument("-H", "--host", required=True, help="例如 http://yearning.example.com")
    sp.add_argument("-u", "--username", required=True)
    sp.add_argument("-p", "--password", default=None, help="不填则交互输入")
    sp.add_argument("--ldap", action="store_true", help="LDAP 登录")
    sp.add_argument("--show-token", action="store_true")
    sp.add_argument("--verbose", action="store_true")
    sp.set_defaults(func=cmd_login)

    sp = sub.add_parser("sources", help="列出有权限的数据源")
    sp.add_argument("-t", "--type", default="query", choices=["query", "ddl", "dml", "count", "all"])
    sp.add_argument("--plain", action="store_true", help="输出 JSON")
    sp.set_defaults(func=cmd_sources)

    sp = sub.add_parser("apply", help="提交查询工单")
    sp.add_argument("-s", "--source", dest="source_id", required=True)
    sp.add_argument("-t", "--text", default=None, help="工单说明")
    sp.add_argument("--export", action="store_true", help="申请导出权限")
    sp.add_argument("--wait-audit", type=float, default=0.0, help="提交后轮询等待批准秒数")
    sp.set_defaults(func=cmd_apply)

    sp = sub.add_parser("query", help="执行查询（WebSocket）")
    sp.add_argument("-s", "--source", dest="source_id", required=True)
    sp.add_argument("-d", "--schema", required=True, help="库名")
    sp.add_argument("-q", "--sql", default=None)
    sp.add_argument("-f", "--file", default=None, help="从文件读 SQL")
    sp.add_argument("--wait", type=float, default=120.0, help="结果等待秒数")
    sp.add_argument("--wait-audit", type=float, default=0.0, help="先等工单批准")
    sp.add_argument("--rows", type=int, default=50, help="最多打印行数")
    sp.add_argument("--json", dest="json_out", action="store_true", help="额外输出 JSON")
    sp.set_defaults(func=cmd_query)

    sp = sub.add_parser("status", help="查看审核开关与工单状态")
    sp.set_defaults(func=cmd_status)

    sp = sub.add_parser("orders", help="工单列表")
    sp.add_argument("--kind", default="query", choices=["query", "sql"])
    sp.add_argument("--tp", default="order", choices=["order", "record"])
    sp.add_argument("--type", dest="type", type=int, default=2, help="SQL 工单类型 2=全部")
    sp.add_argument("--page", type=int, default=1)
    sp.add_argument("--page-size", type=int, default=20)
    sp.add_argument("--plain", action="store_true")
    sp.set_defaults(func=cmd_orders)

    sp = sub.add_parser("end", help="结束当前查询工单")
    sp.set_defaults(func=cmd_end)

    sp = sub.add_parser("tree", help="列库/表（查询页专用接口）")
    sp.add_argument("-s", "--source", dest="source_id", required=True)
    sp.add_argument("-d", "--schema", default=None, help="给了就列表")
    sp.set_defaults(func=cmd_tree)

    sp = sub.add_parser("whoami", help="当前用户信息")
    sp.add_argument("--plain", action="store_true")
    sp.set_defaults(func=cmd_whoami)

    sp = sub.add_parser("test-sql", help="SQL 预审核")
    sp.add_argument("-s", "--source", dest="source_id", required=True)
    sp.add_argument("-d", "--schema", required=True)
    sp.add_argument("-q", "--sql", default=None)
    sp.add_argument("-f", "--file", default=None)
    sp.add_argument("--kind", default="dml", choices=["dml", "ddl"])
    sp.add_argument("--plain", action="store_true")
    sp.set_defaults(func=cmd_test_sql)

    return p


def main(argv=None) -> int:
    args = build_parser().parse_args(argv)
    try:
        args.func(args)
        return 0
    except PermissionError as e:
        print(f"[未授权] {e}", file=sys.stderr)
        return 2
    except RuntimeError as e:
        print(f"[错误] {e}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("[中断]", file=sys.stderr)
        return 130


if __name__ == "__main__":
    sys.exit(main())
