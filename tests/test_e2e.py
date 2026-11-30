"""端到端测试：mock 服务端 + yearning-api 客户端全链路。

运行: python tests/test_e2e.py
"""

from __future__ import annotations

import json
import os
import sys
import time
import urllib.request

# 让测试直接用仓库内源码
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from mock_server import main as mock_main  # noqa: E402

from yearning_api.client import YearningClient, connect  # noqa: E402

PORT = 8899
HOST = f"http://127.0.0.1:{PORT}"


def http_post(path: str) -> None:
    req = urllib.request.Request(f"{HOST}{path}", method="POST", data=b"")
    urllib.request.urlopen(req, timeout=5).read()


def run() -> None:
    # 重置 mock 状态，保证 e2e 可重复跑
    http_post("/_test/reset")

    # 登录
    c = YearningClient(host=HOST)
    p = c.login("alice", "mock-pass")
    assert c.token and c.token.count(".") == 2, f"JWT 应为三段式: {c.token[:30]}"
    print(f"[ok] login: user={c.user} real_name={c.real_name}")

    # 数据源
    srcs = c.sources("query")
    assert any(s["source_id"] == "src-order-001" for s in srcs), srcs
    print(f"[ok] sources: {len(srcs)} 个 -> {[s['source'] for s in srcs]}")

    # 审核开关 / 状态
    audit = c.is_query_audit()
    assert audit["status"] is True
    assert c.query_status() is True, "初始应无有效工单"
    print(f"[ok] is_query_audit={audit}, query_status(无工单)=True")

    # 提交工单
    resp = c.apply_query_order("src-order-001", text="CLI 测试查询")
    print(f"[ok] apply: {resp}")
    assert c.query_status() is True, "待审工单不算有效"

    # 批准（mock 辅助端点）
    http_post("/_test/approve")
    assert c.query_status() is False, "批准后应为 False(可查询)"
    print("[ok] approved -> query_status=False")

    # 数据源列表此时应只返回工单数据源（后端行为）
    srcs2 = c.sources("query")
    assert len(srcs2) == 1 and srcs2[0]["source_id"] == "src-order-001", srcs2
    print("[ok] sources after approval: 只剩工单数据源")

    # 执行查询（WebSocket + msgpack）
    r = c.execute("src-order-001", "select * from users", "mydb")
    assert r["error"] == "", r
    assert r["results"] and r["results"][0]["field"] == ["id", "name"], r
    assert r["results"][0]["data"][0]["id"] == 1
    print(f"[ok] execute: fields={r['results'][0]['field']} rows={len(r['results'][0]['data'])} "
          f"time={r['query_time']}ms")

    # SQL 错误路径
    r2 = c.execute("src-order-001", "select bad syntax", "mydb")
    assert r2["error"] != "", "应返回错误"
    print(f"[ok] execute error path: {r2['error'][:40]}")

    # 查询工单列表（WebSocket JSON）
    orders = c.query_orders()
    rows = orders.get("data", [])
    assert any(o.get("username") == "alice" for o in rows), rows
    print(f"[ok] query_orders: {len(rows)} 条")

    # SQL 工单列表
    mine = c.my_orders()
    assert mine.get("data"), mine
    print(f"[ok] my_orders: {len(mine['data'])} 条")

    # 结束工单
    end = c.end_query_order()
    print(f"[ok] end: {end}")
    assert c.query_status() is True

    # 结束后查询应被拒（连接被服务端关闭）
    try:
        c.execute("src-order-001", "select 1", "mydb")
        raise AssertionError("工单结束后查询应失败")
    except Exception as e:
        print(f"[ok] execute after end rejected: {type(e).__name__}")

    # token 复用 connect()
    c2 = connect(HOST, token=c.token)
    assert c2.sources("query"), "token 复用应成功"
    print("[ok] token reuse")

    # ---------- SQL 工单（DDL/DML）链路 ----------
    # SQL 预审核：干净 SQL 应无告警
    t = c.sql_test("src-order-001", "mydb", "update users set name='x' where id=1", 1)
    assert (t.get("data") or []) == [], t
    print("[ok] sql_test: 干净 SQL 无告警")

    # SQL 预审核：违规 SQL 应返回审核结果
    t2 = c.sql_test("src-order-001", "mydb", "select bad sql", 1)
    assert t2.get("data"), t2
    print(f"[ok] sql_test: 违规 SQL 检出 {t2['count']} 条")

    # 提交 SQL 工单（DML）
    resp = c.post_sql_order("src-order-001", "mydb", "users",
                            "update users set name='x' where id=1",
                            "e2e 变更", type_=1)
    assert resp, resp
    print(f"[ok] post_sql_order: {resp}")

    # 我的工单列表应包含新工单（status=2 待审）
    mine2 = c.my_orders()
    rows2 = mine2.get("data") or []
    new_order = [o for o in rows2 if o.get("text") == "e2e 变更"]
    assert new_order, rows2
    assert new_order[0]["status"] == 2, new_order
    work_id = new_order[0]["work_id"]
    print(f"[ok] my_orders: 新工单 {work_id} status=2")

    # 撤销工单 -> status=6
    undo = c.undo_sql_order(work_id)
    assert undo, undo
    mine3 = c.my_orders()
    undone = [o for o in (mine3.get("data") or []) if o.get("work_id") == work_id]
    assert undone and undone[0]["status"] == 6, undone
    print(f"[ok] undo_sql_order: {work_id} -> status=6")

    # ---------- 自动 LIMIT ----------
    from yearning_api.ws import wrap_auto_limit
    s2, wrapped = wrap_auto_limit("SELECT * FROM users")
    assert wrapped and s2.endswith("LIMIT 1000"), s2
    s3, w3 = wrap_auto_limit("select * from users limit 1")
    assert not w3 and s3 == "select * from users limit 1"
    s4, w4 = wrap_auto_limit("-- 注释\nSELECT * FROM users")
    assert w4, "带注释的裸 SELECT 也应包装"
    s5, w5 = wrap_auto_limit("update users set a=1")
    assert not w5, "非 SELECT 不包装"
    s6, w6 = wrap_auto_limit("select 1; select 2")
    assert not w6, "多语句不包装"
    print("[ok] wrap_auto_limit: 6 个判定用例")

    # execute 带 auto_limit 标记（mock 下批准后的工单已结束——重新提单+批准）
    c.apply_query_order("src-order-001", text="auto limit test")
    http_post("/_test/approve")
    r3 = c.execute("src-order-001", "select * from users", "mydb")
    assert r3["auto_limit"] is True, r3
    r4 = c.execute("src-order-001", "select * from users limit 1", "mydb")
    assert r4["auto_limit"] is False, r4
    print("[ok] execute auto_limit 标记")
    c.end_query_order()

    print("\nALL E2E TESTS PASSED")


if __name__ == "__main__":
    run()
