# 外部 Yearning 生态调研：使用量靠前的工具怎么做的，以及对 dsh-plugin-yearning 的借鉴

> 调研日期：2026-12-01　｜　对象：外部 Yearning 相关的 MCP / 工具 / 插件　｜　目的：看别人怎么把 Yearning 暴露给 AI Agent，能借鉴什么。

## 0. 结论速览（TL;DR）

1. **Yearning 官方（v4）自己给出了"让 Agent 用 Yearning"的标准答案**：不再走 MCP，而是 **OpenAPI 3 (`/api/v4/*`) + SKILL.md Agent Skill + 零依赖 Python helper**，并规定了一套 **5 个只读元数据工具**（`check_syntax`/`describe_table`/`list_indexes`/`table_stats`/`safe_explain`）与"治理式查询"（query grant / session / 列脱敏 / 流式导出）。这是我们最该对标的方向。
2. **npm 上"使用量前几"的真实 Yearning 工具是两个 MCP Server**（绝对量都不大，但在该细分里排前二）：
   - `@rubyls/yearning-mcp`：**14 个只读 + 5 个写工具**，只读开关、`confirm=true` 门禁、MCP annotations、resources、多传输（stdio/sse/http）、Docker、错误码映射。
   - `yearning-mcp`（homeant）：**12 工具 + 3 resources + 1 prompt**，极强"防呆护栏"（不猜 `source_id`、查询与写工单分离、末级审批会执行 SQL 的显式警告）。
3. **对我们插件最有价值的 3 个差距**：
   - **缺"审核/审批侧"能力**：外部两个工具都能 审批/撤回/看工单详情/时间线/回滚 SQL/评论；我们只有提交+我的工单+查询。
   - **缺"库/表/字段浏览"的 Agent 工具**：外部把 `list_databases/list_tables/table_fields` 做成工具供 Agent 逐步探索；我们的 `schemas/tables/fields` 只在 Web 面板路由里，**Agent 侧无法先探 schema 再查询**，`yearning_query` 直接要 `schema` 参数。
   - **安装摩擦高**：外部都是 `npx -y` 纯 Node 零克隆即用；我们需要本地 Python + requests/websocket-client/msgpack，这是它下载量起来的关键。
4. **一行结论**：把我们已有的 `schemas/tables/fields` 暴露成 Agent 工具（几乎零成本）、补齐"审批面"工具、加只读开关 + 危险操作 confirm 门禁 + `source_id` 防呆描述，是性价比最高的借鉴；中长期跟进 v4 的 OpenAPI/SKILL 与 5 个只读元数据工具命名法。

---

## 1. "使用量"口径与榜单

说明：本机 DSH 的 `~/.dsh/dsh-usage` 只记 token 用量、无工具调用次数；因此下面用 **npm 月/周下载量** 与 **GitHub Star** 作为"使用量"代理指标。

| 对象 | 形态 | 使用量信号 | 说明 |
|---|---|---|---|
| [cookieY/Yearning](https://github.com/cookieY/Yearning) | Yearning 本体（Go，v4） | **8,985 ★ / 2,028 fork** | 官方，v4 已是"AI Agentic SQL Review & Database Change Governance" |
| [@rubyls/yearning-mcp](https://www.npmjs.com/package/@rubyls/yearning-mcp) | MCP Server（TS） | **月 ~69 / 周 21** | 真实 Yearning 工具里 npm 下载量第一 |
| [yearning-mcp](https://www.npmjs.com/package/yearning-mcp)（homeant） | MCP Server（TS） | **月 ~53 / 周 13** | 第二 |
| [terminal-bridge-setup](https://www.npmjs.com/package/terminal-bridge-setup) | Chrome 插件 + native messaging | 月 ~80 / 周 31 | 通用"终端桥"（JumpServer/Arthas/**Yearning**），另一种接入范式 |
| [archery-mcp](https://github.com/itzhouq/archery-mcp) | 只读 MCP（TS，兄弟平台 Archery） | — | "看 schema + 校验发布 SQL"的只读 MCP 参考 |
| [lddsb/yearning-sdk](https://pkg.go.dev/github.com/lddsb/yearning-sdk) | Go SDK | — | 社区 Go 客户端 |
| **dsh-plugin-yearning（我们）** | DSH 插件（JS + Python bridge） | npm 刚发（月 0） | 6 个 `yearning_*` 工具 + 侧边栏工作台 |

> 注意：这个细分市场整体很小（头部月下载也就几十），所以**借鉴价值在设计，不在规模**。

---

## 2. 使用量前二的两个 MCP Server 是怎么做的

两者都是 **TypeScript + `@modelcontextprotocol/sdk`**，都对齐 **Yearning v3.1.9** 的 REST + WebSocket(msgpack) 协议，都**不直连数据库**、复用 Yearning 的权限/脱敏/审计/工单流程。差别在覆盖面与工程化程度。

### 2.1 `@rubyls/yearning-mcp`（下载量第一，功能最全）

- **架构**：`src/clients/{rest,ws}.ts` 分 REST 与 WS(msgpack) 两路；`src/server.ts`（~900 行）注册工具；`src/render.ts` 把 JSON 渲染成 Markdown 表格；`src/config.ts` 管 `YEARNING_*` 与 `MCP_*` 环境变量。
- **传输**：`stdio` / `sse` / `streamable-http` 三选一；HTTP 模式带 `MCP_AUTH_TOKEN` Bearer 鉴权 + `/health` 健康检查；提供 Docker 镜像 `rubyls/yearning-mcp`。
- **工具清单**：**14 个只读**（`yearning_user_info`/`list_sources`/`list_databases`/`list_tables`/`table_fields`/`sql_check`/`my_orders`/`order_detail`/`order_timeline`/`rollback_sql`/`audit_orders`/`query_status`/`run_query`/`order_comments`）+ **5 个写**（`submit_order`/`undo_order`/`audit_order`/`submit_query_order`/`post_comment`）。
- **值得抄的设计点**：
  1. **只读开关**：`YEARNING_READ_ONLY=true` 时**根本不注册写工具**（不是靠提示词拦截）。`server.ts` 里 `if (!config.yearning.readOnly) { ...registerTool(写工具) }`。
  2. **危险写操作 `confirm=true` 字面量门禁**：`confirm: z.literal(true)`，不给 `confirm` 就不会提交/撤回/审批；审批 `agree` 额外标 `destructiveHint`。
  3. **MCP annotations 语义化**：`readOnlyHint / destructiveHint / idempotentHint / openWorldHint`，让客户端知道哪些是只读、哪些有破坏性。
  4. **`response_format: markdown|json`**：默认 Markdown 表格（带 ✅⚠️❌ 状态表情），需要机读再给 JSON。
  5. **错误码→可操作提示**：`401`→"认证失败，检查用户名/密码"；`403`→"权限不足（非 admin/不在审核人列表）"；`5555 + illegal`→"该接口当前 Yearning 版本不支持"。
  6. **Resources**：`yearning://user-info`、`yearning://sources` 供只读浏览。
  7. **工具描述里写清"建议流程"**：`sql_check → submit_order → audit_order`。
- **已知坑（他们也踩了）**：部分 `/fetch/*` 接口是 **GET + JSON body**，前置代理丢 GET body 会静默返回空；WS 鉴权依赖 `Sec-WebSocket-Protocol` 透传裸 JWT 且需正确 `Origin`。

### 2.2 `yearning-mcp`（homeant，第二）

- **架构**：`mcp/src/client.ts`（~21KB 协议层）+ `mcp/src/server.ts`（~16KB 工具注册，全量返回 JSON）+ `index.ts`。纯 `npx -y yearning-mcp` 即用，`stdio`，日志只走 stderr（严禁 stdout 破坏 JSON-RPC）。
- **工具清单**：**12 个工具**（`list_sources`/`list_databases`/`list_tables`/`list_order_sources`/`check_sql_order`/`submit_sql_order`/`list_sql_orders`/`review_sql_order`/`query`/`submit_query_order`/`list_query_orders`/`review_query_order`）+ **3 个 Resources**（`yearning://sources`、`yearning://{sourceId}/databases`、`yearning://{sourceId}/{schema}/tables`）+ **1 个 Prompt**（`query_workflow`）。
- **值得抄的设计点**：
  1. **极强"防呆护栏"**（server instructions 里反复强调）：**`source_id` 不是库名、不是数据源中文名、不是 IDC，不知道就先 `list_sources`，绝不猜测**。这直接治"agent 乱填参数"。
  2. **查询与写工单彻底分离**：`query` 只做只读（并明说写操作会被查询通道过滤成空语句报 `Error 1065`，必须走 `check_sql_order`+`submit_sql_order`）。
  3. **高危语义显式化**：`review_sql_order` 描述里写"最后审批节点 `agree` 会触发 Yearning 执行 SQL，必须在用户明确要求时才调用"。
  4. **Prompt 固化标准流程**：把"发现 source_id → list_databases → list_tables → query"写成 `query_workflow` prompt。
- **局限**：查询/审批/执行都依赖 Yearning 的 SQL 审核 RPC 服务在线，否则 `rpc调用失败`。

### 2.3 Yearning v4 本体（官方范式，最该关注）

[v4 README](https://github.com/cookieY/Yearning) 明确：**不需要 MCP、不需要本地 binary**，直接 `/api/v4/*` + 官方 `SKILL.md` + 零依赖 `scripts/yearning_api.py`。要点：

- **5 个只读元数据工具**（Agent 可安全调用、绝不变更数据）：`check_syntax`、`describe_table`、`list_indexes`、`table_stats`、`safe_explain`。→ 一套很好的"AI 探数据库"工具命名法。
- **治理式只读查询**：`query_access` 流程申请**限时 Query Grant** → `query_session` → 服务端**列级脱敏** → **HMAC 签名流式游标分页**（最多 5000 行/页、6h TTL）→ 受 `can_export` 控制的 XLSX/CSV/JSONL 导出。
- **冻结式多级审批**：提交即快照（规则/阶段/审批人/SQL SHA-256/AI 复核），连 admin 都不能改；**审批 ≠ 自动执行**，由冻结的执行人显式触发。
- **协议工程细节**（对做客户端很有参考）：双提交 CSRF（`X-CSRF-Token`）、`Idempotency-Key`、乐观并发 `If-Match`、SQL 加密存储 + 显式 `audit-reveal`、SSE 事件流 `GET /api/v4/events/stream`。
- **v3→v4 不兼容**：官方提供离线迁移；我们和上面两个 MCP 都锁 **v3**（v3.1.9 契约）。这是一条重要边界。

---

## 3. 我们插件现状 vs 外部头部（差距表）

现状（见 [plugin/lib/index.js](D:\ai-workspace\yearning\plugin\lib\index.js)）：6 个工具 `yearning_list_sources / yearning_status / yearning_apply_query_order / yearning_query / yearning_sql_order / yearning_my_orders`；架构是 **JS Host + 常驻 Python bridge（stdio JSON 行协议）+ yearning_api**，另有侧边栏工作台。

| 能力维度 | 外部头部（rubyls / homeant / v4） | 我们 | 差距/影响 |
|---|---|---|---|
| 库/表/字段浏览（Agent 工具） | ✅ `list_databases/list_tables/table_fields`（+ v4 `describe_table/list_indexes`） | ❌ 仅 Web 路由有 `schemas/tables/fields` | **Agent 无法先探 schema**；`yearning_query` 却强制要 `schema`（index.js L410） |
| 审核/审批面 | ✅ 审批/驳回/撤回、待我审、工单详情/时间线/回滚SQL/评论 | ❌ 无（只有提交 + 我的工单） | 插件只能"提交方"用，审批人用不了 |
| 只读开关 | ✅ `readOnly` 不注册写工具 | ⚠️ 只有 `enabled` 总开关 | 演示/只读场景不安全 |
| 危险操作 confirm 门禁 | ✅ `z.literal(true)` + destructive 语义 | ❌ `yearning_sql_order` 直提 | 误提交风险 |
| 防呆护栏文案 | ✅ "不猜 source_id / 只读通道 / 末级同意会执行" | ⚠️ 有 GUIDANCE 但不够强 | agent 易填错 `source_id` |
| 错误提示 | ✅ 401/403/5555 → 中文可操作 | ⚠️ 多为原始 error 透传 | 排查体验差 |
| 结果渲染 / 行数 | ✅ Markdown 表格 + `limit`(≤1000) + json 可选 | ⚠️ 纯文本、固定前 100 行 | 大结果不好用 |
| 安装摩擦 | ✅ `npx -y` 纯 Node 零依赖 | ⚠️ 需 Python + requests/ws/msgpack | **采纳门槛高** |
| 协议版本 | v3.1.9（外部）/ v4（官方） | v3 | v4 需另做 |

> 好消息：`schemas()/tables()/table_fields()` 在 [yearning_api/client.py](D:\ai-workspace\yearning\yearning_api\client.py) 里**已经实现**，`schemas/tables/fields` 在 [plugin/python/bridge.py](D:\ai-workspace\yearning\plugin\python\bridge.py) 与 Web 路由里也**已经通了**——把它们做成 Agent 工具几乎是"接线"工作量。

---

## 4. 可借鉴清单（按性价比排序）

### P0　高价值、低成本（建议先做）

1. **把 `schemas / tables / fields` 暴露成 3 个 Agent 工具**（如 `yearning_list_databases`、`yearning_list_tables`、`yearning_table_fields`）。
   - 依据：client + bridge + route 全都有了，只需在 `makeTools()` 里加 `defineTool`。收益：Agent 能"先探库表、再写 SQL"，显著减少 `yearning_query` 因 schema/表名瞎猜而失败。
2. **补"审批面"工具**：`yearning_audit_orders`（待我审）、`yearning_sql_audit`（agree/reject/undo，末级同意会执行）、`yearning_order_detail`、`yearning_order_timeline`、`yearning_rollback_sql`（可含评论）。
   - 依据：外部两个工具与 v4 都有；`undo_sql_order` 已在 client 里。需要新增 client 方法（对应 `/api/v2/fetch/detail|timeline|steps|roll|comment`、`/api/v2/audit/order/state`）+ bridge 命令 + 工具。让插件从"提交方"覆盖到"审批方"。
3. **加 `source_id` 防呆护栏**（文案层，零成本）：在 `GUIDANCE` 与每个工具 `description` 里加——"`source_id` 不是库名/中文名/IDC，不知道就先 `yearning_list_sources`，**不要猜**"；并写明"`yearning_query` 只读，写操作走 `yearning_sql_order`，末级审批同意会执行 SQL"。
4. **加只读开关 `readonly`**：为 true 时不注册 `yearning_sql_order`（及后续写/审工具）。参照 rubyls 的 `YEARNING_READ_ONLY`。
5. **危险写操作加 `confirm` 门禁**：`yearning_sql_order` / 审批 `agree` 增加 `confirm: true` 必填，未确认不提交。

### P1　中等收益

6. **错误码映射**：401/403/5555（及 bridge 超时/daemon 失败）转成中文可操作提示，而不是直接抛原始 error。
7. **结果参数化**：`yearning_query` 增加 `limit`（如 ≤1000）与可选 `response_format=markdown|json`；查询结果用 Markdown 表格渲染（带状态表情）。
8. **工单协作**：`yearning_post_comment` / 读评论。
9. **降低安装摩擦**：这是外部工具能起来的关键。可考虑把 `yearning_api` 依赖（requests/websocket-client/msgpack）随插件内置 / 用纯 Node 实现 WS+msgpack 协议，做到"装了插件就能用"，不依赖用户机器的 Python 环境。

### P2　方向性（中期）

10. **跟进 v4**：把 v4 的 `/api/v4/*`（OpenAPI 3）与 `SKILL.md` 模式纳入；采用其 **5 个只读工具命名法**（`describe_table`/`list_indexes`/`table_stats`/`safe_explain`/`check_syntax`）；理解其 governed query（grant/session/masking/streaming export）模型，避免将来 v3→v4 迁移时推倒重来。
11. **把"先探 schema 再执行"固化为流程/prompt**：像 homeant 的 `query_workflow` 那样，在系统提示里固化"list_sources → list_databases → list_tables → query"顺序。

---

## 5. 风险与注意

- **版本边界**：外部两个 MCP 都锁 Yearning **v3.1.9**，官方 v4 **与 v3 不兼容**（走离线迁移）。我们的插件目前是 v3，别把 v4 的接口细节直接套到 v3 上。
- **审批末级执行是高危**：`review/audit` 的末级 `agree` 会真的执行 SQL，必须"用户明确要求 + confirm 门禁"双重约束，工具描述里要显式警告。
- **下载量绝对值很小**：说明这是个小众市场；借鉴意义在"产品/工具设计"，不必追求照搬全部功能。
- **GET+JSON body 代理陷阱**、**WS 鉴权 Origin/Protocol**：若自研客户端要留意（我们 Python 侧已经处理 WS msgpack，但换纯 Node 时要重踩）。

## 6. 参考链接

- Yearning 本体 v4：<https://github.com/cookieY/Yearning>　· 文档 <https://v4.yearning.io>　· Agent SKILL <https://github.com/cookieY/Yearning/blob/v4/skills/yearning/SKILL.md>
- `@rubyls/yearning-mcp`：<https://www.npmjs.com/package/@rubyls/yearning-mcp>　· <https://github.com/rubyLs/yearning_mcp>
- `yearning-mcp`（homeant）：<https://www.npmjs.com/package/yearning-mcp>　· <https://github.com/homeant/Yearning-MCP>
- `archery-mcp`（只读 MCP 参考）：<https://github.com/itzhouq/archery-mcp>
- `lddsb/yearning-sdk`（Go SDK）：<https://pkg.go.dev/github.com/lddsb/yearning-sdk>
- `terminal-bridge-setup`（终端桥范式）：<https://www.npmjs.com/package/terminal-bridge-setup>
