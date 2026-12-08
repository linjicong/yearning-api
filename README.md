# yearning-api

[Yearning](https://github.com/cookieY/Yearning) 3.x SQL 审核平台的 **非官方 API 客户端 + CLI**。
把「手动登录 Yearning → 点工单申请 → 申请数据源 → 查数据」全流程工程化为命令行/Python API。

> Yearning 官方明确**没有公共 API**（见官方文档 [API 说明](https://next.yearning.io/zh/development/5ns3pe40/)），
> 本项目的接口协议全部逆向自官方前后端开源源码（后端 `Yearning` next 分支 / v3.1.9.1、
> 前端 `gemini-next`），并已通过协议一致的 mock 服务端完成端到端验证。

## 支持的功能

| 功能 | 接口 | 说明 |
|---|---|---|
| 登录 | `POST /login`（LDAP: `/ldap`） | JWT HS256，有效期 8 小时 |
| 数据源列表 | `GET /api/v2/fetch/source?tp=query` | 按用户权限过滤 |
| 查询审核开关 | `GET /api/v2/fetch/is_query` | 查询是否需要走工单 |
| 工单状态 | `GET /api/v2/fetch/query_status` | 当前用户是否有有效工单 |
| 提交查询工单 | `POST /api/v2/query/post` | `{source_id, export, text}` |
| 结束查询工单 | `DELETE /api/v2/query/undo` | |
| **执行查询** | `WS /api/v2/query/results?source_id=` | WebSocket + msgpack，子协议=JWT |
| 查询工单列表 | `WS /api/v2/audit/query/list` | WebSocket + JSON |
| 我的 SQL 工单 | `WS /api/v2/common/list` | WebSocket + JSON |
| 库/表/字段 | `GET /api/v2/fetch/base|table|fields` | |
| SQL 预审核 | `PUT /api/v2/fetch/test` | |
| 提交 DDL/DML 工单 | `POST /api/v2/common/post` | |
| 撤销 SQL 工单 | `POST /api/v2/audit/order/state` | `tp=undo`，状态置 6 |

## 安装

```bash
pip install requests websocket-client msgpack   # 运行依赖
# 或直接把 yearning_api/ 目录拷进你的项目
```

## 快速开始（Python API）

```python
from yearning_api import connect

# 1. 登录（token 8h 有效，可缓存后用 connect(host, token=...) 复用）
c = connect("http://yearning.example.com", username="your_name", password="your_pass")

# 2. 看有权限的数据源
for s in c.sources("query"):
    print(s["source"], s["source_id"])

# 3. 开了查询审核时：提交工单 → 等审核人批准（status=2）
c.apply_query_order("src-order-001", text="排查订单数据")

# 4. 批准后执行查询（WebSocket + msgpack，自动处理）
r = c.execute("src-order-001", "SELECT id, name FROM users LIMIT 10", schema="mydb")
if r["error"]:
    raise SystemExit(r["error"])
for row in r["results"][0]["data"]:
    print(row)

# 5. 用完结束工单（否则占用该用户的唯一工单位）
c.end_query_order()
```

## Web 界面（查询工作台）

不想敲命令行？一键起本地 Web 界面：

```bash
python webapp.py            # 打开 http://127.0.0.1:7860
python webapp.py --port 8080 --default-host https://yearning.example.com
```

功能（对齐 DSH 插件面板）：

- **登录**：用户名 / 密码 / LDAP 勾选，实例地址默认 `https://yearning.example.com`；token 与 CLI 共享，8h 内免登录
- **数据源列表**：左侧卡片展示有权限的查询数据源；已批准工单只剩单源时自动选中
- **多查询 tab**：新建/切换/关闭，每个 tab 独立 SQL/库/结果，localStorage 持久化（含结果快照）
- **执行查询**：选库 → 写 SQL（Ctrl+Enter 执行）→ 结果表格（多结果集 tab、500 行内渲染、点击单元格复制、勾选行复制为 INSERT）
- **库表元数据**：schema 按数据源记忆；选库后表名下拉可点选插入 SQL
- **导出**：CSV（带 BOM）/ Excel（xlsx）/ 复制 Markdown
- **SQL 模板库**：存为模板 / 点用 / 删除（localStorage）
- **DDL/DML 工单区**：独立数据源/库、DML/DDL 切换、预检门禁（有错误级禁止提交）、提交进审核流、我的工单列表 + 撤单
- **查询历史**：带结果快照，点击回填 SQL / 回看结果
- **状态徽章**：查询审核开关 / 当前工单状态（待审核/已批准/无）

技术：Flask（`webapp.py`）+ 自包含前端 `static/index.html`（零外链，内网可用），复用 `yearning_api` 全部协议实现。

## DeepSeek Harness（DSH）插件：dsh-plugin-yearning

`plugin/` 目录是一个 DSH bundle，同时提供两种形态（协议层复用本仓库的 `yearning_api`，经 stdio JSON bridge 驱动）：

- **A · Agent 工具**：`yearning_list_sources` / `yearning_status` / `yearning_apply_query_order` / `yearning_query`（查询侧）+
  `yearning_sql_order` / `yearning_my_orders`（DDL/DML 变更工单：提交进审核流、跟踪审批状态）——
  在任意 DSH 会话里对话查数据/提变更单，agent 自动走状态判断→提工单→查询
- **B · 侧边栏面板**：「Yearning 查询工作台」—— 登录（支持自动登录续期）、多查询 tab、SQL 自动补全（表/列/关键字）、库表元数据三级缓存（REST → 工单通道 SHOW TABLES 回退 → 文件缓存）、持久化查询历史+结果快照、CSV 导出、提交工单后自动轮询等批、SQL 工单区（DML/DDL 提单 + 预审核 + 我的工单列表/撤单）

安装：DSH 插件管理器 `install_bundle` 安装 npm 包 `dsh-plugin-yearning`，或指向本地 `plugin/` 目录（详见 `plugin/README.md`）。

> **内网自签证书**：根 CA 证书文件因安全原因不入库（`*.pem` 均被 .gitignore 排除）。若你的 Yearning 实例使用公司内部 CA，
> 从 Windows 证书库导出根 CA 为 PEM 后放到 `plugin/python/yearning_api/` 下（或 `~/.yearning-ca.pem`）即可。

## CLI 用法

```bash
python -m yearning_api.cli login -H http://yearning.example.com -u user -p pass   # 登录（token 存 ~/.yearning-cli.json）
python -m yearning_api.cli status          # 审核开关 + 当前工单状态
python -m yearning_api.cli sources         # 有权限的数据源
python -m yearning_api.cli tree -s SRC_ID  # 列库（-d DB 列表）
python -m yearning_api.cli apply -s SRC_ID -t "查订单"        # 提交查询工单
python -m yearning_api.cli apply -s SRC_ID --wait-audit 300  # 提交并轮询等待批准
python -m yearning_api.cli query -s SRC_ID -d mydb -q "SELECT ..."   # 执行查询
python -m yearning_api.cli query -s SRC_ID -d mydb -f sql.txt --json # 从文件读 SQL，输出 JSON
python -m yearning_api.cli orders           # 查询工单列表
python -m yearning_api.cli orders --kind sql  # SQL 工单列表
python -m yearning_api.cli end              # 结束当前查询工单
python -m yearning_api.cli test-sql -s SRC_ID -d mydb -q "UPDATE ..."  # SQL 预审核
python -m yearning_api.cli whoami           # 当前用户信息
```

环境变量：`YEARNING_HOST` / `YEARNING_TOKEN` 可替代配置文件；`YEARNING_CLI_CONF` 改配置路径。

## 工作流语义（与 Web UI 一致）

1. **查询审核开**（管理端设置）：`query_status()` 返回 `True` 表示当前**无有效工单**，需先 `apply_query_order()`；审核人批准后工单 `status=2`，此时 `query_status()` 返回 `False`，才能对该数据源执行查询。
2. **同一用户同一时刻只允许一个进行中的查询工单**（后端唯一性约束），重复提交返回"工单已存在"。
3. **查询审计关闭**（`is_query.status=False`）：跳过工单，直接 `execute()`。
4. 工单过期/结束后执行查询，服务端会直接关闭 WebSocket 连接（客户端表现为连接被重置），或返回 `status=True`。

## 测试（协议一致性验证）

```bash
# 终端 1：启动协议 mock 服务端（复刻 yee 后端行为，含 WS 子协议回显）
python tests/mock_server.py 8899

# 终端 2：跑端到端测试
python tests/test_e2e.py
```

覆盖：登录/JWT、数据源权限过滤、工单唯一性、批准状态机、msgpack 查询往返、错误路径、
无权限连接被拒、token 复用。

导出相关的两个回归测试不依赖 mock，直接跑即可（时区断言需 TZ=Asia/Shanghai）：

```bash
TZ=Asia/Shanghai python tests/test_bridge_stdio_encoding.py    # bridge stdio 编码契约
TZ=Asia/Shanghai python tests/test_export_timestamp_bridge.py  # xlsx 时间戳格式化
TZ=Asia/Shanghai node   tests/test_export_timestamp.mjs        # 前端导出时间戳/文件名
```

## 版本兼容性

- 接口协议取证自 **v3.1.9.1（== next 分支，2025-03）**，源码逐文件比对确认两分支查询协议完全一致。
- v4（2026-11 起的 Public Beta）为全新架构（React19/新后端），协议不同，本工具**不支持 v4**。

## 免责声明

- 本工具复用前端使用的内部接口，Yearning 升级可能破坏兼容性；生产使用请锁版本并关注 [Yearning releases](https://github.com/cookieY/Yearning/releases)。
- 查询行为与 Web 页面完全同源（同 token、同审计记录），**所有查询仍走 Yearning 审计**，不绕过任何管控。

## 目录结构

```
yearning_api/
  client.py    # REST 客户端（登录/数据源/工单/schema）
  ws.py        # WebSocket + msgpack 查询执行与列表
  cli.py       # 命令行入口
webapp.py         # Web 界面后端（Flask，python webapp.py 启动）
static/index.html # Web 界面前端（自包含零外链：多 tab/模板/DDL-DML 工单区等）
plugin/           # DSH 插件 bundle（agent 工具 + 侧边栏工作台面板）
  lib/index.js    # Host 半边：4 个 yearning_* 工具 + /api/yearning 路由
  lib/client.js   # Client 半边：React 查询工作台
  python/bridge.py  # stdio JSON bridge（复用 yearning_api）
tests/
  mock_server.py  # 协议一致 mock 服务端
  test_e2e.py     # 端到端测试
  test_bridge_stdio_encoding.py    # bridge stdio 必须按 UTF-8 编解码（中文/emoji 往返）
  test_export_timestamp_bridge.py  # xlsx 写文件端的时间戳格式化（TZ=Asia/Shanghai）
  test_export_timestamp.mjs        # 前端导出时间戳与表格渲染一致、文件名用本地时间
docs/
  design-2026-11-27-web-ui.md   # Web 界面设计文档
  plan-2026-11-27-web-ui.md     # 实施计划
```
