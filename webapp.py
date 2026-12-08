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
    return PAGE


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


# ---------------- 单页前端（零外链） ----------------

PAGE = r"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Yearning 查询工作台</title>
<style>
:root{
  --bg:#0f1419; --panel:#161d27; --panel2:#1b2430; --border:#2a3546;
  --text:#d5dce6; --muted:#7b8a9d; --accent:#3b82f6; --accent2:#60a5fa;
  --ok:#34d399; --warn:#fbbf24; --err:#f87171; --mono:'Cascadia Code',Consolas,monospace;
}
*{box-sizing:border-box; margin:0; padding:0}
body{background:var(--bg); color:var(--text); font:14px/1.6 -apple-system,'Segoe UI',
  'Microsoft YaHei',sans-serif; min-height:100vh}
button{cursor:pointer; border:1px solid var(--border); background:var(--panel2); color:var(--text);
  padding:6px 14px; border-radius:6px; font-size:13px; transition:.15s}
button:hover{border-color:var(--accent)}
button.primary{background:var(--accent); border-color:var(--accent); color:#fff}
button.primary:hover{background:var(--accent2)}
button:disabled{opacity:.45; cursor:not-allowed}
input,select,textarea{background:var(--panel2); border:1px solid var(--border); color:var(--text);
  padding:7px 10px; border-radius:6px; font-size:13px; outline:none; width:100%}
input:focus,select:focus,textarea:focus{border-color:var(--accent)}
textarea{font-family:var(--mono); font-size:13px; line-height:1.5; resize:vertical}
.badge{display:inline-block; padding:2px 10px; border-radius:99px; font-size:12px; font-weight:500}
.badge.ok{background:rgba(52,211,153,.15); color:var(--ok)}
.badge.warn{background:rgba(251,191,36,.15); color:var(--warn)}
.badge.err{background:rgba(248,113,113,.15); color:var(--err)}
.badge.muted{background:rgba(123,138,157,.15); color:var(--muted)}
/* 布局 */
#topbar{display:flex; align-items:center; gap:14px; padding:10px 18px;
  background:var(--panel); border-bottom:1px solid var(--border); position:sticky; top:0; z-index:10}
#topbar .title{font-weight:700; font-size:15px}
#topbar .spacer{flex:1}
#topbar .meta{color:var(--muted); font-size:12px}
#main{display:flex; min-height:calc(100vh - 46px)}
#left{width:280px; min-width:220px; border-right:1px solid var(--border);
  padding:14px; display:flex; flex-direction:column; gap:10px; background:var(--panel)}
#right{flex:1; padding:14px 18px; display:flex; flex-direction:column; gap:12px; overflow:auto}
/* 登录卡 */
#login-wrap{display:flex; align-items:center; justify-content:center; min-height:calc(100vh - 46px)}
#login-card{width:360px; background:var(--panel); border:1px solid var(--border);
  border-radius:10px; padding:28px; display:flex; flex-direction:column; gap:14px}
#login-card h2{font-size:17px}
#login-card label{font-size:12px; color:var(--muted); display:block; margin-bottom:4px}
/* 数据源 */
.src-card{border:1px solid var(--border); border-radius:8px; padding:10px 12px; cursor:pointer;
  background:var(--panel2); transition:.15s}
.src-card:hover{border-color:var(--accent)}
.src-card.active{border-color:var(--accent); background:rgba(59,130,246,.12)}
.src-card .name{font-weight:600}
.src-card .sub{color:var(--muted); font-size:11px; margin-top:2px; word-break:break-all}
/* 状态条 */
#statusbar{display:flex; align-items:center; gap:12px; flex-wrap:wrap;
  background:var(--panel); border:1px solid var(--border); border-radius:8px; padding:10px 14px}
#statusbar .item{display:flex; align-items:center; gap:6px; font-size:13px}
/* 查询区 */
#querybox{background:var(--panel); border:1px solid var(--border); border-radius:8px; padding:12px}
#querybox .row{display:flex; gap:10px; margin-bottom:10px; align-items:center}
#querybox .row select{width:220px}
#sql-editor{min-height:120px}
#query-actions{display:flex; gap:10px; margin-top:10px; align-items:center; flex-wrap:wrap}
/* 结果 */
#resultbox{background:var(--panel); border:1px solid var(--border); border-radius:8px; padding:12px}
#result-tabs{display:flex; gap:6px; margin-bottom:8px; flex-wrap:wrap}
#result-tabs .tab{padding:4px 12px; border-radius:6px; border:1px solid var(--border);
  font-size:12px; cursor:pointer; background:var(--panel2)}
#result-tabs .tab.active{border-color:var(--accent); color:var(--accent2)}
.tbl-wrap{overflow:auto; max-height:480px; border:1px solid var(--border); border-radius:6px}
table{border-collapse:collapse; width:100%; min-width:max-content; table-layout:auto;
  font-size:12.5px; font-family:var(--mono)}
th,td{border-bottom:1px solid var(--border); padding:5px 10px; text-align:left; white-space:nowrap;
  max-width:420px; overflow:hidden; text-overflow:ellipsis}
th{background:var(--panel2); position:sticky; top:0; cursor:pointer; user-select:none}
td:hover{overflow:visible; white-space:normal}
td:active{user-select:all}
/* 结果行勾选（复制为 INSERT 用） */
th.chk-col,td.chk-col{width:26px; padding:5px 4px; text-align:center;
  vertical-align:middle; cursor:default}
td.chk-col:active{user-select:none}
th.chk-col input,td.chk-col input{width:15px; height:15px; margin:0; cursor:pointer;
  accent-color:var(--accent); display:inline-block; vertical-align:middle}
tr.sel td{background:rgba(59,130,246,.13)}
tr.sel td.chk-col{box-shadow:inset 3px 0 0 var(--accent)}
#result-meta{color:var(--muted); font-size:12px; margin-top:8px; display:flex; gap:14px; flex-wrap:wrap}
/* 历史 */
#historybox{background:var(--panel); border:1px solid var(--border); border-radius:8px; padding:10px 12px}
#historybox h4{font-size:12px; color:var(--muted); margin-bottom:6px}
.hitem{display:flex; gap:10px; font-size:12px; padding:5px 4px; border-radius:4px; cursor:pointer}
.hitem:hover{background:var(--panel2)}
.hitem .ts{color:var(--muted); min-width:60px}
.hitem .sql{flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
  font-family:var(--mono); font-size:11.5px}
.hitem .ms{color:var(--muted)}
/* toast */
#toast{position:fixed; top:60px; right:18px; z-index:100; display:flex; flex-direction:column; gap:8px}
.toast{background:var(--panel); border:1px solid var(--border); border-left:3px solid var(--accent);
  border-radius:6px; padding:10px 14px; min-width:260px; max-width:420px; font-size:13px;
  box-shadow:0 4px 16px rgba(0,0,0,.4); animation:slidein .2s}
.toast.ok{border-left-color:var(--ok)}
.toast.err{border-left-color:var(--err)}
.toast.warn{border-left-color:var(--warn)}
@keyframes slidein{from{transform:translateX(30px); opacity:0} to{transform:none; opacity:1}}
.poll-dot{display:inline-block; width:8px; height:8px; border-radius:50%; background:var(--warn);
  animation:pulse 1.2s infinite}
@keyframes pulse{0%,100%{opacity:.4} 50%{opacity:1}}
.hidden{display:none!important}
.section-title{font-size:12px; color:var(--muted); margin:4px 0 2px; letter-spacing:.5px}
#applybox{background:var(--panel); border:1px dashed var(--border); border-radius:8px; padding:10px 12px}
#applybox .row{display:flex; gap:8px; margin-top:8px; align-items:center}
</style>
</head>
<body>

<div id="topbar">
  <span class="title">🧭 Yearning 查询工作台</span>
  <span id="tb-meta" class="meta"></span>
  <span class="spacer"></span>
  <span id="tb-user" class="meta"></span>
  <button id="btn-logout" class="hidden">退出登录</button>
</div>

<!-- 登录页 -->
<div id="login-wrap" class="hidden">
  <div id="login-card">
    <h2>登录 Yearning</h2>
    <div><label>实例地址</label><input id="lg-host" placeholder="https://yearning.example.com"></div>
    <div><label>用户名</label><input id="lg-user" autocomplete="username"></div>
    <div><label>密码</label><input id="lg-pass" type="password" autocomplete="current-password"></div>
    <div style="display:flex;align-items:center;gap:8px">
      <input type="checkbox" id="lg-ldap" style="width:auto"><label for="lg-ldap"
        style="margin:0; color:var(--text); font-size:13px">LDAP 登录</label>
    </div>
    <button id="btn-login" class="primary" style="padding:9px">登 录</button>
    <div id="lg-err" style="color:var(--err); font-size:12px"></div>
  </div>
</div>

<!-- 主界面 -->
<div id="main" class="hidden">
  <div id="left">
    <div class="section-title">数据源（有权限的查询源）</div>
    <div id="src-list" style="display:flex;flex-direction:column;gap:8px;overflow:auto"></div>
    <button id="btn-refresh-src">刷新数据源</button>
    <div id="applybox">
      <div class="section-title">查询工单</div>
      <input id="ap-text" placeholder="工单说明（选填）">
      <div class="row">
        <label style="display:flex;align-items:center;gap:6px;font-size:12px;margin:0">
          <input type="checkbox" id="ap-export" style="width:auto"> 申请导出
        </label>
      </div>
      <div class="row">
        <button id="btn-apply" class="primary" style="flex:1">提交查询工单</button>
      </div>
      <div class="row">
        <button id="btn-poll" style="flex:1">轮询等待批准</button>
        <button id="btn-end">结束工单</button>
      </div>
    </div>
  </div>

  <div id="right">
    <div id="statusbar">
      <div class="item"><span>查询审核:</span> <span id="st-audit">-</span></div>
      <div class="item"><span>当前工单:</span> <span id="st-order">-</span></div>
      <div class="item hidden" id="st-polling"><span class="poll-dot"></span>
        <span>等待批准中…</span></div>
    </div>

    <div id="querybox">
      <div class="row">
        <select id="q-schema"><option value="">选择数据源后加载库…</option></select>
        <span id="q-src" class="meta" style="font-size:12px"></span>
      </div>
      <textarea id="sql-editor" placeholder="SELECT …（请自行加 LIMIT）" spellcheck="false"></textarea>
      <div id="query-actions">
        <button id="btn-run" class="primary">▶ 执行查询</button>
        <span id="run-meta" class="meta" style="font-size:12px"></span>
      </div>
    </div>

    <div id="resultbox" class="hidden">
      <div id="result-tabs"></div>
      <div class="tbl-wrap"><table id="result-tbl"><thead></thead><tbody></tbody></table></div>
      <div id="result-meta"></div>
      <div class="row" style="margin-top:8px; display:flex; gap:8px; align-items:center; flex-wrap:wrap">
        <input id="ins-table" placeholder="表名" style="width:132px"
          title="INSERT 的目标表名（支持 db.table）">
        <button id="btn-insert">复制 INSERT</button>
        <button id="btn-csv">导出 CSV</button>
      </div>
    </div>

    <div id="historybox">
      <h4>查询历史（本次会话）</h4>
      <div id="history-list"><div class="meta" style="font-size:12px">暂无</div></div>
    </div>
  </div>
</div>

<div id="toast"></div>

<script>
"use strict";
const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);

let curSource = null;      // {source, id_c, source_id}
let curResults = [];       // [{field, data}]
let curResultIdx = 0;
let pollTimer = null;
let selRows = new Set();   // 勾选的结果行号（当前结果集，渲染时重建）
let MAX_ROWS = 500;        // 结果表格渲染上限（勾选/全选只作用于可见行）
let lastQuerySql = "";     // 产生当前结果的那条 SQL（复制 INSERT 靠它识别目标表/是否单表）

function toast(msg, kind="info", ms=3800){
  const t = document.createElement("div");
  t.className = "toast " + (kind === "info" ? "" : kind);
  t.textContent = msg;
  $("#toast").appendChild(t);
  setTimeout(() => t.remove(), ms);
}

async function api(path, opts){
  const r = await fetch(path, opts);
  let j = null;
  try { j = await r.json(); } catch(e){}
  if (r.status === 401 || (j && j.code === 401)){
    showLogin("登录已过期，请重新登录");
    throw new Error(j ? j.error : "未登录");
  }
  return j || {};
}

function showLogin(msg){
  $("#login-wrap").classList.remove("hidden");
  $("#main").classList.add("hidden");
  $("#btn-logout").classList.add("hidden");
  $("#tb-user").textContent = "";
  stopPoll();
  if (msg) $("#lg-err").textContent = msg;
}

function showMain(){
  $("#login-wrap").classList.add("hidden");
  $("#main").classList.remove("hidden");
  $("#btn-logout").classList.remove("hidden");
}

// ---------- 登录 ----------

async function tryAutoLogin(){
  const st = await api("/api/state");
  $("#lg-host").value = st.default_host || "https://yearning.example.com";
  if (!st.logged_in) { showLogin(); return; }
  showMain();
  $("#tb-user").textContent = `${st.user}${st.real_name ? " · " + st.real_name : ""}`;
  $("#tb-meta").textContent = st.host;
  if (st.error) toast(st.error, "err", 6000);
  await refreshAll();
}

$("#btn-login").onclick = async () => {
  const btn = $("#btn-login");
  btn.disabled = true; btn.textContent = "登录中…";
  $("#lg-err").textContent = "";
  try{
    const j = await api("/api/login", {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({
        host: $("#lg-host").value, username: $("#lg-user").value,
        password: $("#lg-pass").value, ldap: $("#lg-ldap").checked,
      }),
    });
    if (j.error){ $("#lg-err").textContent = j.error; return; }
    $("#lg-pass").value = "";
    showMain();
    $("#tb-user").textContent = `${j.user}${j.real_name ? " · " + j.real_name : ""}`;
    $("#tb-meta").textContent = j.host;
    toast(`登录成功：${j.user}`, "ok");
    await refreshAll();
  }catch(e){
    $("#lg-err").textContent = String(e.message || e);
  }finally{
    btn.disabled = false; btn.textContent = "登 录";
  }
};

$("#lg-pass").addEventListener("keydown", (e) => { if (e.key === "Enter") $("#btn-login").click(); });

$("#btn-logout").onclick = async () => {
  await api("/api/logout", {method: "POST"});
  location.reload();
};

// ---------- 状态与数据源 ----------

async function refreshAll(){
  await Promise.all([refreshStatus(), refreshSources()]);
}

async function refreshStatus(){
  const j = await api("/api/status");
  if (j.error){ toast(j.error, "err"); return; }
  const audit = j.audit || {};
  $("#st-audit").innerHTML = audit.status
    ? '<span class="badge warn">开 · 查询需工单</span>'
    : '<span class="badge ok">关 · 直接可查</span>';
  renderOrderState(j.query_valid, audit.status);
}

function renderOrderState(valid, auditOn){
  const el = $("#st-order");
  if (valid === null || valid === undefined){ el.innerHTML = '<span class="badge muted">未知</span>'; return; }
  if (valid === false){
    el.innerHTML = '<span class="badge ok">已批准 · 可查询</span>';
  } else if (auditOn){
    el.innerHTML = '<span class="badge warn">无有效工单 · 需申请</span>';
  } else {
    el.innerHTML = '<span class="badge ok">无需工单</span>';
  }
}

async function refreshSources(){
  const j = await api("/api/sources");
  const box = $("#src-list");
  box.innerHTML = "";
  if (j.error){ toast(j.error, "err"); return; }
  const data = j.data || [];
  if (!data.length){ box.innerHTML = '<div class="meta" style="font-size:12px">无可用数据源</div>'; return; }
  // 恢复选中
  let restored = false;
  for (const s of data){
    const card = document.createElement("div");
    card.className = "src-card" + (curSource && curSource.source_id === s.source_id ? " active" : "");
    if (curSource && curSource.source_id === s.source_id) restored = true;
    card.innerHTML = `<div class="name">${esc(s.source)}</div>
      <div class="sub">${esc(s.id_c || s.idc || "")}</div>
      <div class="sub">${esc(s.source_id)}</div>`;
    card.onclick = () => selectSource(s, card);
    box.appendChild(card);
  }
  if (!restored) curSource = null;
}

function selectSource(s, card){
  curSource = s;
  $$(".src-card").forEach(c => c.classList.remove("active"));
  card.classList.add("active");
  $("#q-src").textContent = `${s.source} · ${s.source_id}`;
  loadSchemas(s.source_id);
}

async function loadSchemas(sid){
  const sel = $("#q-schema");
  sel.innerHTML = '<option value="">加载中…</option>';
  const j = await api("/api/schemas?source_id=" + encodeURIComponent(sid));
  sel.innerHTML = "";
  if (j.error){ sel.innerHTML = '<option value="">加载失败</option>'; toast(j.error, "err"); return; }
  const list = j.data || [];
  if (!list.length){ sel.innerHTML = '<option value="">（无库）</option>'; return; }
  for (const d of list){
    const o = document.createElement("option");
    o.value = o.textContent = d;
    sel.appendChild(o);
  }
}

$("#btn-refresh-src").onclick = refreshSources;

// ---------- 工单 ----------

$("#btn-apply").onclick = async () => {
  if (!curSource){ toast("请先在左侧选择数据源", "warn"); return; }
  const btn = $("#btn-apply");
  btn.disabled = true;
  try{
    const j = await api("/api/apply", {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({
        source_id: curSource.source_id, text: $("#ap-text").value,
        export: $("#ap-export").checked,
      }),
    });
    if (j.error){ toast(j.error, "err"); return; }
    toast(j.message || "工单已提交", "ok");
    await refreshStatus();
  } finally { btn.disabled = false; }
};

$("#btn-end").onclick = async () => {
  const j = await api("/api/end", {method: "POST"});
  if (j.error){ toast(j.error, "err"); return; }
  toast(j.message || "工单已结束", "ok");
  await refreshStatus();
};

$("#btn-poll").onclick = () => {
  if (pollTimer){ stopPoll(); return; }
  startPoll();
};

function startPoll(){
  $("#btn-poll").textContent = "停止轮询";
  $("#st-polling").classList.remove("hidden");
  const tick = async () => {
    try{
      const j = await api("/api/status");
      if (j.error) return;
      if (j.query_valid === false){
        stopPoll();
        toast("工单已批准，可以查询了！", "ok");
        renderOrderState(false, (j.audit || {}).status);
      } else {
        renderOrderState(j.query_valid, (j.audit || {}).status);
      }
    }catch(e){}
  };
  pollTimer = setInterval(tick, 5000);
  tick();
}

function stopPoll(){
  if (pollTimer){ clearInterval(pollTimer); pollTimer = null; }
  $("#btn-poll").textContent = "轮询等待批准";
  $("#st-polling").classList.add("hidden");
}

// ---------- 查询 ----------

$("#btn-run").onclick = async () => {
  if (!curSource){ toast("请先在左侧选择数据源", "warn"); return; }
  const schema = $("#q-schema").value;
  if (!schema){ toast("请选择库（schema）", "warn"); return; }
  const sql = $("#sql-editor").value.trim();
  if (!sql){ toast("SQL 不能为空", "warn"); return; }
  await runQuery(sql, schema);
};

async function runQuery(sql, schema){
  const btn = $("#btn-run");
  btn.disabled = true; btn.textContent = "查询中…";
  $("#run-meta").textContent = "";
  try{
    const j = await api("/api/query", {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({source_id: curSource.source_id, schema, sql}),
    });
    if (j.error){
      toast(j.error, "err", 6000);
      if (j.hint) toast(j.hint, "warn", 7000);
      return;  // 保留上次成功结果不清空
    }
    if (j.status){
      toast("查询工单已失效，请重新提交工单", "warn", 6000);
      await refreshStatus();
      return;
    }
    curResults = j.results || [];
    curResultIdx = 0;
    lastQuerySql = sql;    // 记住产生这批结果的 SQL（复制 INSERT 识别目标表用）
    renderResults(j);
    await refreshStatus();
    loadHistory();
  } catch(e){
    toast("请求失败: " + e.message, "err");
  } finally {
    btn.disabled = false; btn.textContent = "▶ 执行查询";
  }
}

function renderResults(j){
  const box = $("#resultbox");
  box.classList.remove("hidden");
  selRows = new Set();   // 新结果集清空勾选
  const tabs = $("#result-tabs");
  tabs.innerHTML = "";
  if (!curResults.length){
    tabs.innerHTML = '<span class="meta" style="font-size:12px">无结果集</span>';
    $("#result-tbl").querySelector("thead").innerHTML = "";
    $("#result-tbl").querySelector("tbody").innerHTML = "";
    $("#result-meta").innerHTML = "";
    updateInsertState();
    return;
  }
  curResults.forEach((r, i) => {
    const t = document.createElement("span");
    t.className = "tab" + (i === 0 ? " active" : "");
    t.textContent = `结果 ${i+1}（${r.data.length} 行）`;
    t.onclick = () => {
      curResultIdx = i;
      selRows = new Set();   // 切换结果集清空勾选
      $$("#result-tabs .tab").forEach((x, k) => x.classList.toggle("active", k === i));
      renderTable();
    };
    tabs.appendChild(t);
  });
  renderTable();
  const totalRows = curResults.reduce((a, r) => a + r.data.length, 0);
  $("#result-meta").innerHTML =
    `<span>耗时 ${j.query_time ?? "-"} ms</span><span>结果集 ${curResults.length} 个</span>` +
    `<span>共 ${totalRows} 行</span>` +
    (j.export ? '<span class="badge ok">可导出</span>' : "");
  updateInsertState();
}

function renderTable(){
  const r = curResults[curResultIdx];
  if (!r) return;
  const thead = $("#result-tbl").querySelector("thead");
  const tbody = $("#result-tbl").querySelector("tbody");
  thead.innerHTML = "";
  tbody.innerHTML = "";
  const trh = document.createElement("tr");
  // 表头：全选复选框 + 列名
  const thAll = document.createElement("th");
  thAll.className = "chk-col";
  const cbAll = document.createElement("input");
  cbAll.type = "checkbox";
  cbAll.title = "全选/取消全选";
  const visibleCount = Math.min(r.data.length, MAX_ROWS);
  cbAll.checked = selRows.size > 0 && selRows.size === visibleCount;
  cbAll.onchange = () => toggleAll(visibleCount);
  thAll.appendChild(cbAll);
  trh.appendChild(thAll);
  for (const f of r.field){
    const th = document.createElement("th");
    th.textContent = f;
    trh.appendChild(th);
  }
  thead.appendChild(trh);
  r.data.slice(0, MAX_ROWS).forEach((row, ri) => {
    const tr = document.createElement("tr");
    if (selRows.has(ri)) tr.className = "sel";
    // 行首勾选列
    const tdChk = document.createElement("td");
    tdChk.className = "chk-col";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = selRows.has(ri);
    cb.title = "勾选此行，复制为 INSERT";
    cb.onchange = () => toggleRow(ri);
    tdChk.appendChild(cb);
    tr.appendChild(tdChk);
    for (const f of r.field){
      const td = document.createElement("td");
      const v = row[f];
      const ts = tryFormatTs(f, v);
      td.textContent = v === null || v === undefined ? "NULL" : (ts || String(v));
      td.title = td.textContent;
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  });
  if (r.data.length > MAX_ROWS){
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = r.field.length + 1;
    td.style.color = "var(--muted)";
    td.textContent = `仅显示前 ${MAX_ROWS} 行（共 ${r.data.length} 行，导出 CSV 含全部）`;
    tr.appendChild(td);
    tbody.appendChild(tr);
  }
}

// 单元格点击复制（勾选列不参与，避免点复选框把空值复制到剪贴板）
$("#result-tbl").addEventListener("click", (e) => {
  const td = e.target.closest("td");
  if (!td || td.classList.contains("chk-col")) return;
  const text = td.textContent;
  if (navigator.clipboard) navigator.clipboard.writeText(text).then(
    () => toast("已复制: " + text.slice(0, 60), "ok", 1500),
    () => {});
});

// ---------- CSV 导出 ----------

// 复制为 INSERT：记住上次填的目标表名（localStorage）
const LS_KEY = "yearning-webapp:ui";
const lsGetAll = () => { try { return JSON.parse(localStorage.getItem(LS_KEY) || "{}"); } catch { return {}; } };
const lsSet = (patch) => { try { localStorage.setItem(LS_KEY, JSON.stringify({ ...lsGetAll(), ...patch })); } catch {} };

// 复制为 INSERT 的表名输入：恢复上次填写 + 记住本次
let insertTable = lsGetAll().insertTable || "";
const insInput = $("#ins-table");
insInput.value = insertTable;
insInput.addEventListener("input", (e) => {
  insertTable = e.target.value;
  lsSet({ insertTable });
});
$("#btn-insert").onclick = copyInsert;

$("#btn-csv").onclick = () => {
  const r = curResults[curResultIdx];
  if (!r || !r.data.length){ toast("当前无结果可导出", "warn"); return; }
  const cols = r.field;
  const lines = [cols.map(csvCell).join(",")];
  for (const row of r.data) lines.push(cols.map(c => csvCell(row[c])).join(","));
  const blob = new Blob(["\ufeff" + lines.join("\r\n")], {type: "text/csv;charset=utf-8"});
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  // 本地时间（toISOString() 是 UTC，会比本地早 8 小时）
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}-${p2(d.getHours())}-${p2(d.getMinutes())}-${p2(d.getSeconds())}`;
  a.download = `yearning_${stamp}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
};

function csvCell(v){
  if (v === null || v === undefined) return "";
  const s = String(v);
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

// ---------- 复制为 INSERT（单选/多选结果行） ----------
// 列名是否带时间语义（判断裸 unix 秒/毫秒要不要保持数字，防止误转日期串）
const TS_NAME_RE = /(time|date|_at$|^at$|^ts$|created|updated|expire|approve)/i;
const fmtTsName = (name) => TS_NAME_RE.test(String(name));

// 表格展示：Timestamp(seconds=...) 字符串 / 时间列的裸 unix 秒毫秒 → 本地可读时间
const PROTO_TS_RE = /^Timestamp\(seconds=(\d+)(?:\s*,\s*nanoseconds=(\d+))?\)$/i;
function tryFormatTs(name, raw){
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  const m = s.match(PROTO_TS_RE);
  if (m){
    const ms = Number(m[1]) * 1000 + Math.floor(Number(m[2] || 0) / 1e6);
    return new Date(ms).toLocaleString("zh-CN", { hour12: false });
  }
  if (fmtTsName(name) && /^\d{10,13}$/.test(s)){
    const n = Number(s);
    const ms = s.length === 13 ? n : n * 1000;
    const d = new Date(ms);
    if (d.getFullYear() > 1971 && d.getFullYear() < 2100) return d.toLocaleString("zh-CN", { hour12: false });
  }
  return null;
}

// 数据库真实值 → SQL 字面量。要的是"库里存的值"，不是界面上的展示值：
// NULL→NULL；number→裸数字；boolean→1/0；Protobuf Timestamp→FROM_UNIXTIME(秒[.毫秒])；
// 时间语义列里的裸 unix 秒/毫秒→保持裸数字；其余→单引号字符串（' 用 '' 转义）。
function sqlLiteral(name, v){
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "NULL";
  if (typeof v === "boolean") return v ? "1" : "0";
  const s = String(v);
  const m = s.match(/^Timestamp\(seconds=(\d+)(?:,\s*nanoseconds=(\d+))?\)$/i);
  if (m){
    const nano = Number(m[2] ?? 0);
    const frac = nano ? String(Math.floor(nano / 1e6)).padStart(3, "0") : "";
    return `FROM_UNIXTIME(${m[1]}${frac ? "." + frac : ""})`;
  }
  if (fmtTsName(name) && /^\d{10,13}$/.test(s)) return s;
  return `'${s.replace(/'/g, "''")}'`;
}

// 标识符反引号包裹；支持 `db`.`table` 或 db.table 输入（用户可能已带反引号）
function quoteIdent(s){
  const t = String(s).replace(/`/g, "");
  return "`" + t.replace(/\./g, "`.`") + "`";
}

// 生成单条/多行 INSERT：field 为列名数组，rows 为数据对象数组
function buildInsert(table, field, rows){
  const cols = field.map(quoteIdent);
  const tuples = rows.map((row) => `(${field.map((f) => sqlLiteral(f, row[f])).join(", ")})`);
  return `INSERT INTO ${quoteIdent(table)} (${cols.join(", ")})\nVALUES\n${tuples.join(",\n")};`;
}

// 分析 SQL 的目标表 / 是否单表。复制 INSERT 只对「SELECT ... FROM 单表」有意义，
// JOIN/多表/子查询/聚合派生出的结果无法 INSERT 回某一张表，故返回 single=false。
// 返回 {table: "db.tbl"|null, single: bool}
function analyzeSqlTable(sql){
  if (!sql || !String(sql).trim()) return { table: null, single: false };
  let s = String(sql);
  s = s.replace(/--[^\n\r]*/g, " ");            // 行注释
  s = s.replace(/\/\*[\s\S]*?\*\//g, " ");       // 块注释
  s = s.replace(/'(?:[^'\\]|\\.)*'/g, "''");     // 单引号字符串
  s = s.replace(/"(?:[^"\\]|\\.)*"/g, '""');     // 双引号字符串
  const m = s.match(/\bfrom\b([\s\S]*?)(?:\bwhere\b|\bgroup\b|\border\b|\bhaving\b|\blimit\b|\bunion\b|\bfor\b|$)/i);
  if (!m) return { table: null, single: false };
  const from = m[1].trim();
  if (!from) return { table: null, single: false };
  // 多表：JOIN / 逗号并列 / 子查询括号
  if (/\bjoin\b/i.test(from) || /,/.test(from) || /\(/.test(from)) {
    return { table: null, single: false };
  }
  let tbl = from.split(/\s+/)[0].replace(/[`"']/g, "").replace(/;$/, "");
  if (!tbl || /^dual$/i.test(tbl)) return { table: null, single: false };
  return { table: tbl, single: true };
}

// 根据当前结果的 SQL 自动填表名、按「单表/非单表」启用或禁用复制 INSERT
function updateInsertState(){
  const info = analyzeSqlTable(lastQuerySql);
  const ins = $("#ins-table"), btn = $("#btn-insert");
  if (!ins || !btn) return;
  const r = curResults[curResultIdx];
  const hasRows = !!(r && r.data && r.data.length);
  const ok = info.single && hasRows;
  if (info.single){
    insertTable = info.table;
    ins.value = info.table;
  } else {
    insertTable = "";
    ins.value = "";
  }
  ins.disabled = !ok;
  ins.placeholder = info.single ? "表名（自动识别）"
    : (lastQuerySql ? "非单表查询，不支持" : "表名");
  btn.disabled = !ok;
  btn.title = ok ? `复制为 INSERT（目标表 ${info.table}）`
    : (info.single ? "当前无结果" : "仅单表查询（SELECT ... FROM 单表）可复制为 INSERT");
}

function currentResult(){
  return curResults[curResultIdx] || null;
}

function toggleRow(ri){
  if (selRows.has(ri)) selRows.delete(ri); else selRows.add(ri);
  renderTable();
}

function toggleAll(visibleCount){
  const allSel = selRows.size === visibleCount && [...selRows].every((i) => i < visibleCount);
  selRows = allSel ? new Set() : new Set(Array.from({ length: visibleCount }, (_, i) => i));
  renderTable();
}

async function copyInsert(){
  const r = currentResult();
  if (!r || !r.data.length){ toast("当前无结果可复制", "warn"); return; }
  const info = analyzeSqlTable(lastQuerySql);
  if (!info.single){ toast("仅单表查询（SELECT ... FROM 单表）可复制为 INSERT", "warn"); return; }
  // 表名：自动识别的优先，允许输入框覆盖
  const table = (insertTable || info.table || "").trim();
  if (!table){ toast("未能识别目标表", "warn"); return; }
  const visible = r.data.slice(0, MAX_ROWS);
  // 有勾选 → 用勾选行（按行号升序）；没勾选 → 复制全部可见行
  const rows = selRows.size
    ? [...selRows].sort((a, b) => a - b).map((i) => visible[i]).filter(Boolean)
    : visible;
  if (!rows.length){ toast("无可复制的行", "warn"); return; }
  const sql = buildInsert(table, r.field, rows);
  try{
    await navigator.clipboard.writeText(sql);
    toast(`INSERT 已复制（${rows.length} 行 → ${table}）`, "ok");
  }catch{
    toast("剪贴板不可用", "err");
  }
}

// ---------- 历史 ----------

async function loadHistory(){
  const j = await api("/api/history");
  const box = $("#history-list");
  box.innerHTML = "";
  const data = j.data || [];
  if (!data.length){ box.innerHTML = '<div class="meta" style="font-size:12px">暂无</div>'; return; }
  for (const h of data){
    const el = document.createElement("div");
    el.className = "hitem";
    el.innerHTML = `<span class="ts">${h.ts}</span><span class="sql">${esc(h.sql)}</span>` +
      `<span class="ms">${h.rows}行/${h.query_time}ms</span>`;
    el.title = h.sql;
    el.onclick = () => {
      $("#sql-editor").value = h.sql;
      if (h.schema){
        const sel = $("#q-schema");
        if (![...sel.options].some(o => o.value === h.schema)){
          const o = document.createElement("option");
          o.value = o.textContent = h.schema;
          sel.appendChild(o);
        }
        sel.value = h.schema;
      }
      $("#sql-editor").focus();
    };
    box.appendChild(el);
  }
}

function esc(s){
  return String(s ?? "").replace(/[&<>"']/g, c =>
    ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}

// Ctrl+Enter 执行
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !$("#main").classList.contains("hidden")){
    e.preventDefault();
    $("#btn-run").click();
  }
});

tryAutoLogin();
</script>
</body>
</html>
"""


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
