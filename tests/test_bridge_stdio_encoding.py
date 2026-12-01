"""回归测试：bridge 的 stdio 编码契约（Node 以 UTF-8 写 stdin / 读 stdout）。

复现的线上故障
--------------
Excel 导出报错：
    'utf-8' codec can't encode character '\\udca6' in position 4: surrogates not allowed

根因链（两者缺一不可，已实测坐实）：
1. Host(Node) 用 ``stdin.write(JSON.stringify(...))`` 写 **UTF-8 字节**；
2. daemon 里 ``for line in sys.stdin`` 用的是 **locale 编码**（中文 Windows 为
   GBK），且 stdio 的 ``errors`` 为 ``surrogateescape`` —— bridge.py 此前只
   ``reconfigure`` 了 stdout/stderr，**漏了 stdin**；
3. 于是中文按 GBK 解码：多数情况变成静默乱码（工单说明、中文 SQL 字面量都会被
   打坏），遇 GBK 无法解码的落单字节则变成孤立代理 ``\\udcXX``；
4. 该代理字符进入单元格后，openpyxl 保存时用 ``utf-8`` 严格编码 → 抛
   UnicodeEncodeError。

顺带解释了「为什么只有导出会崩」：单个命令（query 等）走 argv 路径，
Node→CreateProcessW→Python argv 是 Unicode 正确的；只有 daemon 的 stdin 是坏的。

本测试断言：中文（含 3 字 CJK、emoji、混排）经由 daemon stdin 往返后
**内容逐字符不变**，且响应行是合法 UTF-8。

运行: python tests/test_bridge_stdio_encoding.py
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
BRIDGE = REPO / "plugin" / "python" / "bridge.py"
PY = Path(sys.executable)


def _cjk_char_with_utf8_tail(tail: int) -> str:
    """找一个 UTF-8 末字节为 ``tail`` 的常用汉字（用于精确复刻 \\udca6）。"""
    for cp in range(0x4E00, 0x9FA6):
        ch = chr(cp)
        b = ch.encode("utf-8")
        if len(b) == 3 and b[-1] == tail:
            return ch
    raise AssertionError(f"未找到尾字节 {tail:#x} 的汉字")


def cases() -> list[tuple[str, bool]]:
    """(分类, 是否数值) —— 键名与值都覆盖中文/emoji 边界情况。"""
    special = _cjk_char_with_utf8_tail(0xA6)      # 尾字节 0xA6 → 复刻 \udca6
    return [
        ("utf8 尾字节 0xA6 的 3 字中文", f"张伟{special}"),
        ("普通 3 字中文", "李三丰"),
        ("长中文", "数据库查询结果"),
        ("CJK + ASCII 混排", "ID: 张三丰 abc"),
        ("emoji 与中文混排", "😀表情包"),
    ]


def _start_daemon(tmp_home: Path) -> subprocess.Popen:
    env = dict(os.environ)
    env["USERPROFILE"] = str(tmp_home)   # Path.home() 在 Windows 走 USERPROFILE
    env["HOME"] = str(tmp_home)
    env["PYTHONUNBUFFERED"] = "1"
    env.pop("PYTHONIOENCODING", None)    # 与 Host 一致：不注入编码提示
    return subprocess.Popen(
        [str(PY), str(BRIDGE), "--daemon"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        env=env, cwd=str(REPO),
    )


def _read_line(p: subprocess.Popen) -> dict:
    raw = p.stdout.readline()
    assert raw, "daemon 没有输出（可能已崩溃）"
    text = raw.decode("utf-8", "strict")      # 响应必须是合法 UTF-8
    return json.loads(text)


def _roundtrip(p: subprocess.Popen, rid: int, cmd: str, body: dict) -> dict:
    """按 Host 的方式写 stdin：UTF-8 字节 + 换行。"""
    line = json.dumps({"id": rid, "cmd": cmd, "body": body}, ensure_ascii=False)
    p.stdin.write(line.encode("utf-8") + b"\n")
    p.stdin.flush()
    resp = _read_line(p)
    assert resp.get("id") == rid, f"响应 id 不匹配: {resp.get('id')} != {rid}"
    return resp


def main() -> int:
    tmp_home = Path(tempfile.mkdtemp(prefix="yearning_enc_home_"))
    out_dir = Path(tempfile.mkdtemp(prefix="yearning_enc_out_"))
    # 伪造已登录态：xlsx 命令只做本地转换，不联网
    (tmp_home / ".yearning-cli.json").write_text(
        json.dumps({"host": "http://127.0.0.1:1", "token": "a.b.c", "user": "tester"}),
        encoding="utf-8",
    )

    p = _start_daemon(tmp_home)
    failures: list[str] = []
    files: list[Path] = []
    try:
        ready = _read_line(p)
        assert ready.get("payload", {}).get("daemon") == "ready", f"ready 行异常: {ready}"

        rows = cases()
        field = ["分类", "内容"]
        data = [{"分类": k, "内容": v} for k, v in rows]

        resp = _roundtrip(p, 1, "xlsx", {"field": field, "data": data})
        if not resp.get("ok"):
            failures.append(f"xlsx 命令失败: {resp.get('error')}")
        else:
            path = Path(resp["payload"]["file"])
            files.append(path)

            from openpyxl import load_workbook
            wb = load_workbook(path, read_only=True)
            ws = wb.active
            got_field = [str(c) for c in next(ws.iter_rows(min_row=1, max_row=1, values_only=True))]
            got_rows = [r for r in ws.iter_rows(min_row=2, values_only=True)]
            wb.close()

            if got_field != field:
                failures.append(f"表头被破坏: {got_field!r} != {field!r}")
            if len(got_rows) != len(rows):
                failures.append(f"行数不符: {len(got_rows)} != {len(rows)}")
            for i, ((name, expected), got) in enumerate(zip(rows, got_rows)):
                if str(got[0]) != name:
                    failures.append(f"第{i + 2}行分类损坏: {got[0]!r} != {name!r}")
                if str(got[1]) != expected:
                    failures.append(
                        f"第{i + 2}行「{name}」内容损坏:\n  got={got[1]!r}\n  want={expected!r}"
                    )

    finally:
        try:
            if p.stdin and not p.stdin.closed:
                p.stdin.close()
        except Exception:  # noqa: BLE001
            pass
        try:
            p.wait(timeout=10)
        except subprocess.TimeoutExpired:
            p.kill()

    for f in files:
        try:
            f.unlink(missing_ok=True)
        except OSError:
            pass
    shutil.rmtree(tmp_home, ignore_errors=True)
    shutil.rmtree(out_dir, ignore_errors=True)

    if failures:
        print("[FAIL] stdio 编码契约被破坏：")
        for f in failures:
            print("  -", f)
        return 1
    print("[ok] daemon stdin 以 UTF-8 解码，中文/emoji 往返无损（含曾触发 \\udca6 的用例）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
