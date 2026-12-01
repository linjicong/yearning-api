"""回归测试：xlsx 导出的时间戳在写文件端被转成本地可读时间。

线上症状
--------
导出的 Excel 里 `created_at` 仍是裸值：
    Timestamp(seconds=1787310814, nanoseconds=0)
界面表格里却显示成本地时间。原因：格式化只发生在浏览器（client.js 的
tryFormatTs/exportCell），而改 client.js 需要重建 Web 产物；bundle 未重建时
bridge 收到的还是裸值，写进文件就是裸的。

因此 bridge 在 xlsx 写单元格前再做一次同样的转换（与 client.js 规则一致、
幂等：已格式化的文本不再匹配规则，原样保留）。

运行: python tests/test_export_timestamp_bridge.py
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
BRIDGE_DIR = REPO / "plugin" / "python"
PY = Path(sys.executable)

sys.path.insert(0, str(BRIDGE_DIR))
import bridge as br  # noqa: E402

failures: list[str] = []


def check(name: str, cond: bool, detail: str = "") -> None:
    if cond:
        print(f"[ok] {name}")
    else:
        failures.append(f"{name}{(' — ' + detail) if detail else ''}")
        print(f"[FAIL] {name}{(' — ' + detail) if detail else ''}")


def expected_local(sec: int) -> str:
    dt = datetime.fromtimestamp(sec)
    return f"{dt.year}/{dt.month}/{dt.day} {dt.hour:02d}:{dt.minute:02d}:{dt.second:02d}"


def test_rules() -> None:
    # 1) 用户报告的原值
    raw = "Timestamp(seconds=1787310814, nanoseconds=0)"
    got = br._try_format_ts("created_at", raw)
    check("protobuf Timestamp → 本地可读", got == expected_local(1787310814), f"got={got}")

    # 时区正确性：东八区应比 UTC 晚 8 小时
    if datetime.now().astimezone().utcoffset().total_seconds() == 8 * 3600:
        utc_hour = datetime.utcfromtimestamp(1787310814).hour
        want_hour = (utc_hour + 8) % 24
        check("用的是本地时区而非 UTC",
              got is not None and int(got.split(" ")[1].split(":")[0]) == want_hour,
              f"got={got} utc_hour={utc_hour} want_hour={want_hour}")

    # 2) nanoseconds 参与解析（同秒内不影响秒值，但格式正确）
    got_ns = br._try_format_ts("any_col", "Timestamp(seconds=1787310814, nanoseconds=500000000)")
    check("nanoseconds 参数被正确解析", got_ns == expected_local(1787310814), f"got={got_ns}")

    # 3) 裸数字：列名含时间语义才转
    check("13 位毫秒 + 时间语义列名 → 转换",
          br._try_format_ts("updated_at", 1787310814000) == expected_local(1787310814),
          f"got={br._try_format_ts('updated_at', 1787310814000)}")
    check("10 位秒 + 时间语义列名 → 转换",
          br._try_format_ts("expire_time", "1787310814") == expected_local(1787310814),
          f"got={br._try_format_ts('expire_time', '1787310814')}")
    check("非时间语义列的大数字不动",
          br._try_format_ts("order_id", 1787310814000) is None)

    # 4) 不误伤
    check("科学计数法不转", br._try_format_ts("created_at", "1.787e+12") is None)
    check("已格式化文本幂等", br._try_format_ts("created_at", "2026/8/19 12:33:34") is None)
    check("ISO 字符串原样（与界面一致）",
          br._try_format_ts("created_at", "2026-08-19T04:33:34Z") is None)
    check("无时间语义的普通时间字符串不动",
          br._try_format_ts("remark", "1787310814") is None)
    check("None 不动", br._try_format_ts("created_at", None) is None)
    check("bool 不动", br._try_format_ts("created_at", True) is None)


def test_daemon_xlsx() -> None:
    """整链路：裸值经 daemon → xlsx，单元格必须是格式化后的文本。"""
    home = Path(tempfile.mkdtemp(prefix="yn_ts_home_"))
    (home / ".yearning-cli.json").write_text(
        json.dumps({"host": "http://127.0.0.1:1", "token": "a.b.c"}), encoding="utf-8")
    env = dict(os.environ, USERPROFILE=str(home), HOME=str(home), PYTHONUNBUFFERED="1")
    p = subprocess.Popen([str(PY), str(BRIDGE_DIR / "bridge.py"), "--daemon"],
                         stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                         stderr=subprocess.PIPE, env=env, cwd=str(REPO))
    try:
        p.stdout.readline()   # ready
        payload = {
            "field": ["id", "created_at", "updated_at", "expire_time", "order_id", "note", "备注"],
            "data": [{
                "id": 7,
                "created_at": "Timestamp(seconds=1787310814, nanoseconds=0)",
                "updated_at": 1787310814000,
                "expire_time": "1787310814",
                "order_id": 1787310814000,
                "note": None,
                "备注": "张三丰",
            }],
        }
        p.stdin.write(json.dumps({"id": 1, "cmd": "xlsx", "body": payload},
                                 ensure_ascii=False).encode("utf-8") + b"\n")
        p.stdin.flush()
        resp = json.loads(p.stdout.readline().decode("utf-8", "strict"))
        if not resp.get("ok"):
            check("xlsx 命令成功", False, str(resp.get("error")))
            return
        path = Path(resp["payload"]["file"])
        try:
            from openpyxl import load_workbook
            wb = load_workbook(path, read_only=True)
            rows = list(wb.active.iter_rows(values_only=True))
            wb.close()
            head, row = rows[0], rows[1]
            want = expected_local(1787310814)
            check("表头完整", list(head) == payload["field"], f"got={head}")
            check("created_at 已格式化", row[1] == want, f"got={row[1]!r} want={want!r}")
            check("updated_at 已格式化", row[2] == want, f"got={row[2]!r}")
            check("expire_time 已格式化", row[3] == want, f"got={row[3]!r}")
            check("order_id 仍是数字", isinstance(row[4], int) and row[4] == 1787310814000,
                  f"got={row[4]!r} type={type(row[4]).__name__}")
            check("id 仍是数字", row[0] == 7, f"got={row[0]!r}")
            check("null 仍是空", row[5] is None, f"got={row[5]!r}")
            check("中文完好", row[6] == "张三丰", f"got={row[6]!r}")
        finally:
            path.unlink(missing_ok=True)
    finally:
        try:
            p.stdin.close()
        except Exception:  # noqa: BLE001
            pass
        try:
            p.wait(timeout=10)
        except subprocess.TimeoutExpired:
            p.kill()
        shutil.rmtree(home, ignore_errors=True)


def main() -> int:
    test_rules()
    test_daemon_xlsx()
    print()
    if failures:
        print(f"[FAIL] {len(failures)} 项失败：")
        for f in failures:
            print("  -", f)
        return 1
    print("[ok] xlsx 写文件端已把裸时间戳转成本地时间（幂等、不误伤非时间列）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
