# SQL Editor CodeMirror 6 升级 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 Yearning 工作台的 textarea SQL 编辑器换成 CodeMirror 6，并让库/表/列补全具备上下文感知和模糊匹配。

**Architecture:** 新增 `plugin/src/` 源码层与 `plugin/build.mjs`（esbuild 把 CodeMirror 内联进产物），仍产出单个 `lib/client.js`，沿用 `window.__ModuleLoader__.load({factory(require){...}})` 格式；React 与 `@deepseek-ai/*` 保持 external。补全上下文判定抽成纯函数模块，便于 node 单测。

**Tech Stack:** CodeMirror 6 (`@codemirror/state|view|commands|language|lang-sql|autocomplete|search`, `@lezer/highlight`), esbuild, node:test, React 18（宿主提供）

**Spec:** `docs/superpowers/specs/2026-12-01-sqleditor-codemirror-design.md`

## Global Constraints

- 产物必须是单文件 `plugin/lib/client.js`，且以 `window.__ModuleLoader__.load({ id: 'dsh-plugin-yearning', factory(require) { ... } })` 注册；`require("react")` / `@deepseek-ai/*` 必须保留为运行时宿主 require，不得内联。
- 运行时零新增 npm 依赖；CodeMirror 全部内联进产物。
- 不改 `plugin/lib/index.js`、Python bridge、`yearning_api`；不改工单区 textarea（原 client.js L1011）。
- `SqlEditor` props 签名保持 `{ value, onChange, onRun, tables, schemas, sourceId, schemaName }`。
- 主题颜色只用宿主 token（`var(--dsw-*)`），给 fallback 值；不写死亮/暗色。
- npm 安装须清死代理：`env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY -u all_proxy -u NODE_USE_ENV_PROXY`，registry 用 `https://registry.npmmirror.com`。
- 安装/发布不得把内网地址或 CA 写进仓库；提交用仓库已配置的 linjicong 身份。

## Review Focus

- 外部 `value` 改变（切 tab / 点历史查询）时不能把用户正在编辑的 doc 覆盖成旧值或造成光标跳动 —— Task 3 静态契约测试 + Task 4 人工验收步骤覆盖。
- `fields` 接口失败/超时/无权限时补全必须继续提供关键字/库/表，不能报错或空白 —— Task 1 的 `buildSqlCompletionItems` 允许 `columns` 为空，测试覆盖。
- 补全弹窗打开时按 Ctrl+Enter 必须执行查询，不能被补全抢走 —— Task 3 静态测试断言 `Mod-Enter` keymap 存在且优先级独立于 autocompletion。
- 宿主缺失某些 CSS token 时编辑器仍可读 —— Task 3 静态测试断言颜色值使用 `var(--dsw-*, fallback)`。
- Workbench 切走/卸载时 EditorView 必须 destroy，不留监听/定时器 —— Task 3 静态测试断言 `view.destroy()` 在 effect cleanup 中。

---

### Task 1: 补全上下文纯函数模块

**Files:**
- Create: `plugin/src/sql-completion.js`
- Test: `plugin/tests/sql-completion.test.mjs`

**Interfaces:**
- Consumes: 无。
- Produces:
  - `analyzeSqlContext(before: string) -> { expect: 'table'|'column'|'mixed', alias: string|null, word: string }`
  - `buildSqlCompletionItems({ before, schemas, tables, columns, keywords, functions }) -> Array<{ label:string, detail:string, type:'table'|'column'|'schema'|'keyword'|'function', boost:number }>`

- [ ] **Step 1: 写失败测试 `plugin/tests/sql-completion.test.mjs`**

用 `node:test` + `node:assert/strict`。断言：
- `analyzeSqlContext('SELECT * FROM ')` → `expect:'table'`
- `analyzeSqlContext('SELECT * FROM users u WHERE u.')` → `expect:'column'`, `alias:'u'`
- `analyzeSqlContext('SELECT na')` → `expect:'mixed'`, `word:'na'`
- `analyzeSqlContext('')` → `expect:'mixed'`
- `buildSqlCompletionItems({ before:'SELECT * FROM ', schemas:['db1'], tables:['users','orders'], columns:{users:['id','name']}, keywords:['SELECT'], functions:['COUNT'] })` → 返回数组含 label `users`/`orders` 且它们的 `boost` 大于 label `SELECT` 的 boost；`type` 正确。
- 同上但 `columns:{}` → 不抛异常，仍返回表/关键字项。

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test plugin/tests/sql-completion.test.mjs`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现 `plugin/src/sql-completion.js`**

`analyzeSqlContext`：取 `before` 尾部 token（`[\w$]*$`），检测 `alias.` 模式（`([A-Za-z_]\w*)\.[\w$]*$` → column+alias）；否则从后往前找最近的 `FROM|JOIN|UPDATE|INTO|TABLE` → table，`SELECT|WHERE|ON|AND|OR|GROUP BY|ORDER BY|HAVING|SET` → column，都没有 → mixed。`buildSqlCompletionItems`：按 expect 给表/列 `boost`（列在 column/alias 场景 boost 最高，表在 table 场景最高），合并关键字/函数/库/表/列并去重，不做前缀过滤（交给 CM6 模糊匹配）。

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test plugin/tests/sql-completion.test.mjs`
Expected: PASS（全部用例）

- [ ] **Step 5: Commit**

`git add plugin/src/sql-completion.js plugin/tests/sql-completion.test.mjs && git commit -m "feat(plugin): add testable SQL completion context helpers"`

---

### Task 2: esbuild 构建链与产物格式

**Files:**
- Modify: `plugin/package.json`（加 `scripts.build`、devDependencies）
- Create: `plugin/build.mjs`
- Test: `plugin/tests/build-artifact.test.mjs`
- Generate (commit): `plugin/lib/client.js`（本任务先生成“空壳”，Task 3 会重建）

**Interfaces:**
- Consumes: 无。
- Produces: `npm run build` 命令；`plugin/lib/client.js` 产物。

- [ ] **Step 1: 写失败测试 `plugin/tests/build-artifact.test.mjs`**

`node:test` 读 `plugin/lib/client.js`，断言：
- 文本含 `window.__ModuleLoader__.load(` 与 `id: 'dsh-plugin-yearning'`
- 文本含 `require("react")`（或 `require('react')`）
- 文本不含 `require("@codemirror/` 与 `require('@codemirror/`
- 文件体积 > 100KB（CM 内联的证据）

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test plugin/tests/build-artifact.test.mjs`
Expected: FAIL（产物尚未生成 / 体积不足）

- [ ] **Step 3: 改 `plugin/package.json`**

加 `"scripts": { "build": "node build.mjs" }`；devDependencies 固定为：`esbuild`, `@codemirror/state`, `@codemirror/view`, `@codemirror/commands`, `@codemirror/language`, `@codemirror/lang-sql`, `@codemirror/autocomplete`, `@codemirror/search`, `@lezer/highlight`（版本用 `^` 与本机 npm 解析结果一致即可）。不加入 dependencies。

- [ ] **Step 4: 安装 devDependencies（清代理）**

Run（workdir `plugin/`）:
`env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY -u all_proxy -u NODE_USE_ENV_PROXY npm install --registry https://registry.npmmirror.com`
Expected: 成功生成 `plugin/node_modules`，无 ECONNREFUSED。

- [ ] **Step 5: 写 `plugin/build.mjs`**

用 esbuild JS API：`build({ entryPoints:['src/client.js'], bundle:true, format:'cjs', platform:'browser', target:'es2020', external:['react','react/*','@deepseek-ai/*'], write:false, legalComments:'none' })`；取 `outputFiles[0].text`，包成：
```
window.__ModuleLoader__.load({
  id: 'dsh-plugin-yearning',
  factory(require) {
    var module = { exports: {} }; var exports = module.exports;
    <产物>
    return module.exports;
  },
});
```
写到 `lib/client.js`；打印体积。入口 `src/client.js` 本任务先用临时最小实现：`module.exports = { apply(){}, inject:['slots','locale','layout'] };`（Task 3 覆盖）。

- [ ] **Step 6: 构建并运行测试**

Run: `npm run build && node --test plugin/tests/build-artifact.test.mjs`（workdir 视路径调整）
Expected: 体积断言会 FAIL（临时入口太小）—— 这是预期的；先确认 wrapper/react 三条断言通过，然后继续 Task 3，Task 3 完成后本测试必须全绿。
> 说明：本任务的完成判据是“构建脚本可用 + wrapper 三条断言通过”；体积断言由 Task 3 的 CodeMirror 入口满足。

- [ ] **Step 7: Commit**

`git add plugin/package.json plugin/build.mjs plugin/tests/build-artifact.test.mjs && git commit -m "build(plugin): bundle client with esbuild into ModuleLoader format"`

---

### Task 3: 用 CodeMirror 6 重写 SqlEditor

**Files:**
- Create: `plugin/src/client.js`（由现 `plugin/lib/client.js` 迁入全量逻辑，替换 SqlEditor）
- Modify: `plugin/src/sql-completion.js`（如需导出 `parseAlias` 供 editor 用；本任务不改其对外签名）
- Test: `plugin/tests/editor-contract.test.mjs`
- Generate: `plugin/lib/client.js`（重新构建）

**Interfaces:**
- Consumes: Task 1 的 `analyzeSqlContext` / `buildSqlCompletionItems`；Task 2 的 `npm run build`。
- Produces: `SqlEditor({value,onChange,onRun,tables,schemas,sourceId,schemaName})`（组件内使用，签名不变）；`module.exports = { apply, inject }`。

- [ ] **Step 1: 写失败测试 `plugin/tests/editor-contract.test.mjs`**

读 `plugin/src/client.js` 原文，断言包含：
- `function SqlEditor({ value, onChange, onRun, tables, schemas, sourceId, schemaName })`
- `EditorView`, `lineNumbers`, `bracketMatching`, `autocompletion`, `sql(`, `HighlightStyle`, `EditorView.theme`
- `"Mod-Enter"` 或 `'Mod-Enter'`
- `view.destroy()` 与 `ctx.effect` 在同一 useEffect cleanup 附近（简单字符串断言即可）
- 每个颜色 token 写法含 `var(--dsw-`（检查 `EditorView.theme` 段落）
Run: `node --test plugin/tests/editor-contract.test.mjs`，Expected: FAIL（src/client.js 尚不存在）。

- [ ] **Step 2: 迁移 client.js 到 src/client.js**

把 `plugin/lib/client.js` 全文复制到 `plugin/src/client.js`；去掉首行 `window.__ModuleLoader__.load({ id..., factory(require) {` 与末尾 `return { apply, inject }; } });`；开头加：
```js
const React = require('react');
const { useState, useEffect, useRef, useCallback } = React;
const { EditorView, keymap, lineNumbers, highlightActiveLineGutter, drawSelection, highlightActiveLine } = require('@codemirror/view');
const { EditorState } = require('@codemirror/state');
const { defaultKeymap, history, historyKeymap, indentWithTab } = require('@codemirror/commands');
const { bracketMatching, syntaxHighlighting, HighlightStyle } = require('@codemirror/language');
const { autocompletion, completionKeymap, startCompletion, closeBrackets, closeBracketsKeymap } = require('@codemirror/autocomplete');
const { sql, MySQL } = require('@codemirror/lang-sql');
const { tags } = require('@lezer/highlight');
const { analyzeSqlContext, buildSqlCompletionItems } = require('./sql-completion.js');
```
末尾 `module.exports = { apply, inject };`。保留现有 CSS 字符串与所有非 SqlEditor 组件不动。

- [ ] **Step 3: 重写 `SqlEditor` 函数体（保留签名）**

用 `useRef(null)` 存 view；`useEffect` 创建 `new EditorView({ state: EditorState.create({ doc: value, extensions: [...] }), parent: hostRef.current })`；`updateListener` 中 `docChanged` 调 `onChange(update.state.doc.toString())`；第二个 `useEffect` 在 `value !== view.state.doc.toString()` 时 dispatch 替换（避免回环）；cleanup `view.destroy()`。扩展列表：lineNumbers / highlightActiveLineGutter / history / drawSelection / highlightActiveLine / bracketMatching / closeBrackets / autocompletion({override:[sqlCompletionSource], activateOnTyping:true}) / keymap.of([...closeBracketsKeymap, ...completionKeymap, ...defaultKeymap, ...historyKeymap, indentWithTab, {key:'Mod-Enter', run: () => { onRun(); return true; }}]) / sql({ dialect: MySQL }) / syntaxHighlighting(HighlightStyle.define([...])) / EditorView.theme({...}, {dark:false}) / EditorView.updateListener。补全 source：按 Task 1 的 buildSqlCompletionItems 生成 items；列缓存用 useRef map；未命中调用现有 `apiCall('fields', { source_id: sourceId, schema: schemaName, table })`，成功后 `startCompletion(view)`；失败静默。

- [ ] **Step 4: 运行契约测试与构建**

Run: `node --test plugin/tests/editor-contract.test.mjs && npm run build && node --test plugin/tests/build-artifact.test.mjs && node --check plugin/lib/client.js`
Expected: 全部 PASS；产物体积 >100KB；无 `require("@codemirror/`。

- [ ] **Step 5: Commit**

`git add plugin/src/client.js plugin/lib/client.js plugin/tests/editor-contract.test.mjs && git commit -m "feat(plugin): replace SQL textarea with CodeMirror 6 editor"`

---

### Task 4: 文档、兜底与整体验收

**Files:**
- Modify: `plugin/README.md`（加“开发/构建”段：改 src 后须 `npm run build`；F5 刷新 GUI 生效）
- Test: `plugin/tests/*.test.mjs`（跑全套）

**Interfaces:**
- Consumes: Task 2/3 产物。
- Produces: 可发布的 `plugin/lib/client.js`；README 构建说明。

- [ ] **Step 1: 确认兜底存在**

检查 `src/client.js` 中 CM6 初始化 try/catch 回退到 `FallbackSqlEditor`（保留原 textarea+下拉版函数）；若缺失，补上并在 `node --test plugin/tests/editor-contract.test.mjs` 加一条断言 `FallbackSqlEditor` 字符串存在。

- [ ] **Step 2: 跑全套测试与产物检查**

Run（仓库根）：`node --test plugin/tests/*.test.mjs && node --check plugin/lib/client.js`
Expected: PASS。

- [ ] **Step 3: 更新 README**

在 `plugin/README.md` 末尾加 3–5 行：源码在 `src/`、改后 `cd plugin && npm run build` 生成 `lib/client.js`、GUI 刷新生效、devDependencies 仅构建期。

- [ ] **Step 4: 人工验收清单（交给你）**

列出请你刷新 GUI 后确认：高亮/行号；输入 `sel` 出关键字；`FROM u` 出表；`u.` 出列；Ctrl+Enter 执行；亮暗主题跟随；切 tab 后无残留；工单区 textarea 未受影响。记录结果（通过/不通过）到提交信息或交付说明。

- [ ] **Step 5: Commit**

`git add plugin/README.md && git commit -m "docs(plugin): document client build step and editor verification"`

---

## Self-Review（写完计划后已执行）

- **Spec coverage**：G1→Task3；G2→Task1+3；G3→Task3 签名断言；G4→Task2；约束→Global Constraints；降级→Task1 空 columns + Task4 兜底；验证→Task2/3/4。无遗漏。
- **Step scan**：每步单一动作、可检查；Task 2 Step 6 明确说明了唯一预期的中间失败。
- **Type consistency**：`analyzeSqlContext`/`buildSqlCompletionItems` 名称与返回字段在 Task1 与 Task3 一致；`SqlEditor` props 一致。
- **Review Focus**：5 条均落到 Task1/3/4 的测试或人工步骤。
- **Proportion**：计划比 spec 略长，但主要是 test 断言与命令，未写产品代码正文。
