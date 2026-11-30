# Yearning 查询工作台 Web 界面 — 设计文档

日期：2026-11-27
状态：已确认（用户口头上确认范围：查询申请方，Web 界面，实例地址 https://yearning.example.com）

## 意图与动因

用户当前需要**手动**登录 Yearning（https://yearning.example.com）→ 点工单申请 → 申请对应数据源 →
查询数据。已将其工程化为 `yearning_api`（Python 客户端 + CLI，逆向 3.x 协议并通过 mock 端到端验证）。
现在要一个**Web 界面**，把这四步变成一个页面里的顺手操作。

## 目标

- 一个本地起的 Web 界面（Python 服务，浏览器访问 `http://127.0.0.1:7860`）
- 复刻手工流程：登录 → 选数据源 → 提交查询工单（含等待批准轮询）→ SQL 编辑 + 结果表格
- 复用 `yearning_api` 全部已验证代码，**不重写协议层**
- 结果表格可复制、可导出 CSV/Excel
- token 本地缓存（复用 CLI 的 `~/.yearning-cli.json`），8h 有效期内免重复登录

## 非目标（用户已确认排除）

- 审批人视角（同意/驳回工单）——不做
- DDL/DML SQL 工单提交——不做（保持查询工作台专注）
- 多用户/鉴权——本地单人工具
- 部署到公司服务器——纯本地

## 约束

- 目标实例：`https://yearning.example.com`（内网，Yearning 3.x）
- 平台：Windows 本机（D:\ai-workspace\yearning），Python 3.13 + miniconda
- 依赖保持轻量：服务端 Flask 或 FastAPI + 前端单页（无构建步骤，原生 HTML/JS 或 CDN 引入）

## 方案选择

考虑过三种：

1. **Python 本地 Web 服务 + 浏览器**（选定）
   - 复用 yearning_api，开发量最小，无打包链路；浏览器表格/编辑器体验好。
2. Tauri 桌面壳
   - 跨平台是优点，但 Rust/JS 后端意味着重写或 sidecar 打包 Python，对单人内网工具是过度工程。
3. 终端 TUI
   - 最轻，但 SQL 编辑与结果表格体验差。

用户明确选了 Web。界面形态：Flask 单页应用，`/` 返回一个自包含 HTML（内联 CSS/JS），
`/api/*` 转发到 yearning_api。

## 界面结构（单页，从上到下）

```
┌──────────────────────────────────────────────────┐
│ Yearning 查询工作台      [alice ✓] [⚙实例地址] [退出] │  ← 顶栏：登录态、实例地址（默认 https://yearning.example.com，可改）
├──────────────┬───────────────────────────────────┤
│ 数据源列表    │  工单状态条：查询审核 开 | 当前工单 待审核/已批准(可查询)/无 │
│ ─────────    │  ┌─────────────────────────────┐  │
│ ● 订单库      │  │ SQL 编辑器（textarea 起步）    │  │
│   prod       │  │ schema 下拉 + [执行查询]      │  │
│ ○ 用户库      │  └─────────────────────────────┘  │
│   prod       │  ┌─────────────────────────────┐  │
│              │  │ 结果表格  [导出CSV]  耗时 12ms  │  │
│ [申请查询工单] │  │ id  name  ...                │  │
│ [结束工单]    │  └─────────────────────────────┘  │
│ [刷新]        │  查询历史（本次会话内）             │
└──────────────┴───────────────────────────────────┘
```

- 登录：顶栏未登录时显示登录表单（用户名/密码/LDAP 勾选），登录成功后缓存 token
- 左栏数据源 = `sources("query")`，点击选中；审核开启且无有效工单时点“执行查询”会先引导提工单
- 提交工单后可“轮询等待批准”（间隔 5s，可停止），也可手动刷新状态
- 工单状态语义提示与 CLI 一致：query_status=true → 需申请；false → 可查询

## API 设计（Flask 路由 → yearning_api）

| 路由 | 方法 | 作用 |
|---|---|---|
| `/` | GET | 单页界面 |
| `/api/state` | GET | 登录态+实例地址+工单状态+审核开关 |
| `/api/login` | POST | `{host?, username, password, ldap?}` → 登录并存 token |
| `/api/logout` | POST | 清 token |
| `/api/sources` | GET | 数据源列表 |
| `/api/schemas` | GET | `?source_id=` 库列表 |
| `/api/apply` | POST | `{source_id, text, export}` 提交查询工单 |
| `/api/status` | GET | query_status + is_query_audit |
| `/api/query` | POST | `{source_id, schema, sql, wait_audit?}` 执行查询 |
| `/api/end` | POST | 结束工单 |
| `/api/history` | GET | 会话内查询历史 |

服务端持有单个 YearningClient（进程内存），token 同时落 `~/.yearning-cli.json` 与 CLI 共享。

## 技术选型（我的决定，用户可推翻）

- **Flask**（已在环境里，mock 服务端同栈，无新增重依赖）
- 前端：**单 HTML 文件 + 原生 JS**（无 Node 构建链；表格用纯 DOM 渲染；编辑器先 textarea，
  体验不够再换 CDN 的 CodeMirror——内网环境 CDN 未必可达，故默认零外链）
- 导出：前端 Blob 生成 CSV（Excel 可直接打开）
- 端口 7860（可 `--port` 改）

## 测试

- mock 服务端（已有）跑通界面全流程：登录→数据源→提工单→批准→查询→导出→结束
- 浏览器实际操作验证（本会话有 browser 工具）
- 真实实例 https://yearning.example.com 的连通性测试留给用户（需要账号）

## 交付物

- `webapp.py`（Flask 服务，`python webapp.py` 启动）
- `static/` 或内联前端（倾向内联，单文件好分发）
- README 更新使用说明
