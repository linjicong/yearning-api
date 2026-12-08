# Yearning plugin for DeepSeek Harness

Yearning SQL 审核平台接入 DSH：一个 bundle 提供两种形态。

## A. Agent 工具（对话里直接查数据）

- `yearning_list_sources` — 列出有权限的查询数据源
- `yearning_status` — 查询审核开关 + 当前工单状态
- `yearning_apply_query_order` — 提交查询工单（等审批人批准）
- `yearning_query` — 通过工单流程执行只读 SELECT（带审计）

对话里说「查一下 xxx」即可，agent 会走 工单状态判断 → 提工单 → 查询。

## B. 侧边栏面板（Yearning 查询工作台）

DSH 左侧边栏出现「Yearning 查询」面板：登录 → 选数据源 → 提交/轮询工单 →
SQL 编辑（Ctrl+Enter 执行）→ 结果表格 → 查询历史。

结果表格支持：点击单元格复制、勾选行（单选/多选）后「复制 INSERT」生成
`INSERT INTO … VALUES`、导出 CSV / Excel、复制 Markdown。目标表名在结果区
的「表名」输入框填（支持 `db.table`，记住上次填写）。

## 架构

```
Client(React 面板) ──fetch /api/yearning/*──> Host 路由 ──> python bridge.py
Agent 工具(yearning_*) ─────────────────────────────────┘        │
                                                                  ▼
                                                     yearning_api（REST+WS msgpack）
                                                                  │
                                                     ~/.yearning-cli.json（token，与 CLI 共享）
```

协议层只有一份 Python 实现；Host 通过 subprocess 调 `python/bridge.py`（stdio JSON 行协议）。

## 配置（cordis.patch.yml 的 config 行）

- `host`：Yearning 实例地址，默认 `https://yearning.example.com`
- `pythonPath`：Python 可执行文件路径；留空自动用 PATH 里的 python（需已安装
  requests / websocket-client / msgpack）
- `enabled`：开关

## 登录说明

token 存在 `~/.yearning-cli.json`，与 yearning-cli / webapp 共享；JWT 8 小时有效，
过期重新登录即可。面板与工具共用同一登录态。

## 限制

- 仅支持 Yearning 3.x 协议（v4 为新架构，不兼容）
- 查询工单批准需审批人在 Yearning Web 端操作；面板可轮询检测

## 开发 / 构建

客户端源码在 `src/`，SQL 编辑器使用 CodeMirror 6。**改完 `src/` 后必须**
`cd plugin && npm run build`，由 esbuild 把依赖内联并重新生成 `lib/client.js`
（产物是单文件，运行时不依赖构建期 devDependencies）。构建后在 DSH 里刷新
界面即可看到更新；注意 F5 只刷新页面、**不会**重新加载插件 bundle——插件代码只在
DSH 启动时读取，改动需**重启 DSH** 后生效；不要手改 `lib/client.js`。

