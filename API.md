# Yearning 3.x 接口逆向文档

> 取证来源：`cookieY/Yearning`（后端 Go，next 分支 = v3.1.9.1）、`cookieY/gemini-next`（前端 Vue3）。
> 所有结论均经过源码阅读 + mock 端到端验证。

## 1. 通用约定

- REST 前缀：`/api/v2`
- 鉴权：`Authorization: Bearer <JWT>`（yee JWT 中间件，AuthScheme=Bearer）
- 响应统一结构：`{"code": 1200, "text": "...", "payload": ...}`，`code != 1200` 即失败（5555=通用错误，1301=登录失败）
- JWT：HS256 签名，claims `{name, real_name, is_record, exp}`，**有效期 8 小时**
- 登录接口在 JWT 组之外：`POST /login`（普通）、`POST /ldap`（LDAP）、`POST /register`

## 2. 查询工单全流程

### 2.1 登录

```
POST /login
{"username": "u", "password": "p"}

<- {"code":1200, "payload": {"token": "eyJ...", "user": "u", "real_name": "n", "is_record": 2}}
```

### 2.2 数据源列表（用户权限过滤）

```
GET /api/v2/fetch/source?tp=query      # query|ddl|dml|count|all|idc
Authorization: Bearer <token>

<- payload: [{"source": "订单库", "id_c": "prod", "source_id": "src-xxx"}, ...]
```

注意 `id_c`（不是 `idc`）。**查询审核开启且有进行中工单时，只返回该工单的数据源。**

### 2.3 查询审核开关

```
GET /api/v2/fetch/is_query
<- payload: {"status": true, "export": true}   # status=查询是否需工单
```

### 2.4 工单状态

```
GET /api/v2/fetch/query_status
<- payload: true   # true=无有效工单（需申请）；false=有已批准工单（可查询）
```

语义注意：返回 `true` 表示"**需要申请**"（无工单或已过期），`false` 表示"可以查询"。

### 2.5 提交查询工单

```
POST /api/v2/query/post
{"source_id": "src-xxx", "export": 0, "text": "申请说明"}

<- payload: "工单已提交,请等待审核人审核！"
```

后端语义：
- `GloOther.Query=false`（审计关闭）时直接创建 status=2（免审）
- 同一用户存在 status=2 的工单时返回"工单已存在"
- 工单状态机：`1=待审核 → 2=已批准 → 3=结束/过期 → 4=驳回`

### 2.6 审核人批准（如需自己走流程）

```
POST /api/v2/audit/query/agreed    {"work_id": "W-xxx"}
POST /api/v2/audit/query/reject    {"work_id": "W-xxx"}
```

（需要 assigned 审核人的 token。）

### 2.7 执行查询（WebSocket + msgpack）

```
GET ws(s)://host/api/v2/query/results?source_id=src-xxx
Sec-WebSocket-Protocol: <JWT 裸 token>        # 无 Bearer 前缀！
```

上行（二进制，msgpack）：
```
{"type": 4, "sql": "SELECT ...", "schema": "mydb"}
```
文本 `"ping"` 作为心跳（下行回 msgpack `{"heartbeat":"pong"}`）。

下行（二进制，msgpack）：
```
{
  "error": "",                  # 非空即失败
  "status": false,              # true=工单失效（需重新申请）
  "query_time": 123,            # 毫秒
  "export": true,               # 工单是否含导出权限
  "is_only": true,              # 查询审核是否开启
  "results": [
    {"field": [{"title": "id", "dataIndex": "id", "width": 200, ...}],
     "data": [{"id": 1, ...}, ...]}
  ]
}
```

权限语义：
- 无有效工单（status!=2）或 source_id 不匹配 → **服务端直接关闭连接**（不发错误帧）
- 工单过期 → 下行 `{"status": true}` 并把工单置 3
- 数据值：`[]byte` 超 1MB 显示"BLOB 字段过大"；敏感字段（insulate_word_list）显示"敏感字段"

### 2.8 结束查询工单

```
DELETE /api/v2/query/undo
<- payload: "工单已结束"
```

### 2.9 查询工单列表（WebSocket + JSON）

```
GET ws://host/api/v2/audit/query/list?tp=order     # tp=order 全部 / record 我的
Sec-WebSocket-Protocol: <JWT>

上行 JSON: {"current": 1, "pageSize": 20, "expr": {"status": 7, "username": "", "work_id": "", "picker": ["", ""]}}
下行 JSON: {"code":1200, "payload": {"data": [CoreQueryOrder...], "page": 总数}}
```

## 3. SQL 工单（DDL/DML）

```
POST /api/v2/common/post
{
  "type": 1,                  # 0=DDL 1=DML
  "source_id": "src-xxx",
  "data_base": "mydb", "table": "orders",
  "sql": "UPDATE ...", "text": "说明",
  "backup": 0, "delay": "none",
  "tables": [], "relevant": []
}
```

`source`/`idc`/`work_id`/`status`/`date`/`assigned`/`current_step` 由后端从数据源与流程模板补全。

我的工单列表：`WS GET /api/v2/common/list`（上行/下行同 2.9 JSON 协议，expr 含 `type`/`status`/`text`）。

## 4. Schema / 表结构

```
GET /api/v2/fetch/base?source_id=xxx&hide=true     # 库列表（hide 剔除 exclude_db_list）
GET /api/v2/fetch/table?source_id=xxx&data_base=db # 表列表
GET /api/v2/fetch/fields?source_id=xxx&data_base=db&table=tbl   # rows/idx
GET /api/v2/query/schema?source_id=xxx             # 查询页树（GET /query/:tp 分支）
GET /api/v2/query/tables?source_id=xxx&schema=db   # 查询页表列表
```

## 5. SQL 预审核

```
PUT /api/v2/fetch/test
{"source_id": "xxx", "data_base": "db", "sql": "...", "kind": 1}   # kind 0=DDL 1=DML
<- payload: [{status, level, error, sql, affect_rows}, ...]
```

## 6. 关键源码索引（next 分支）

| 内容 | 文件 |
|---|---|
| 路由注册 | `src/router/router.go` |
| 查询工单提交 | `src/handler/personal/query.go` `ReferQueryOrder` |
| WS 查询执行 | 同上 `SocketQueryResults`（msgpack 协议在 `queryResults` 结构体 tag） |
| JWT 工厂 | `src/lib/factory/jwtAuth.go`（8h exp；`WsTokenParse` 从子协议解析） |
| 响应结构 | `src/handler/common/types.go` `Resp{payload, code, text}` |
| 权限过滤 | `src/handler/fetch/fetch.go` `FetchSource`（CoreGrained→权限组→数据源） |
| 审核动作 | `src/handler/order/query/query.go` `QueryHandlerSets`（agreed/reject/undo/stop） |

## 7. v4 差异预警

v4（2026-11 Public Beta）是 AI Agentic 全新架构（单二进制 Go + React19），**以上协议不适用**。
使用前先确认实例版本（页面 About 或 `GET /` 的前端资源特征）。
