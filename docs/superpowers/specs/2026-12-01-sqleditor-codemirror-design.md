# 设计：Yearning 工作台 SQL 编辑器升级为 CodeMirror 6（2026-12-01）

## 1. 意图与原因

侧边栏「Yearning 查询」工作台里的 SQL 编辑器当前是手写 `<textarea>` + 自绘下拉补全（[plugin/lib/client.js](D:\ai-workspace\yearning\plugin\lib\client.js) L1066–1185）：
- 没有语法高亮、行号、括号匹配、自动缩进；
- 补全只是「库/表/关键字」首字母前缀匹配，只有 `表.列` 才懒加载字段，不理解上下文、不模糊匹配、不识别别名。

用户明确选了 **B1**：换成真正的代码编辑器（CodeMirror 6），同时把补全做「智能」。目标是：写 SQL 时更好读、更少打错、更少猜库表名/字段名。

## 2. 目标 / 非目标 / 反目标

**目标**
- G1 编辑器：SQL 语法高亮、行号、括号匹配、自动缩进、当前行高亮、选中匹配、Ctrl+Enter 执行；视觉跟随 DSH 亮/暗主题（用 `--dsw-*` token）。
- G2 补全：方言（MySQL）关键字/函数 + 库/表/列，**上下文感知**（`FROM/JOIN/UPDATE/INTO` 后补表，`SELECT/WHERE/ON/GROUP BY/ORDER BY/SET` 后补列，`别名.` 补该表列），**模糊匹配**（CM6 自带），HAVING/LIMIT 等关键字；字段通过已有的 `fields` 接口懒加载并缓存。
- G3 兼容：对外组件契约不变（`value/onChange/onRun/tables/schemas/sourceId/schemaName`），Workbench 其余部分零改动。
- G4 工程：产物仍是单个 `lib/client.js` 且沿用 `window.__ModuleLoader__.load` 注册格式；运行时不新增 npm 依赖（全部内联进产物）。

**非目标**
- 不做 Monaco（体积/Worker 代价过高）；不改 Host 侧 `index.js`、Python bridge、`yearning_api`；不改工单区那个普通 textarea（L1011）；不接 Yearning v4 API。

**反目标（做了就算失败）**
- 把 React 或 `@deepseek-ai/*` 打进 bundle（必须走宿主模块表）；
- 产物格式被 esbuild 改坏，导致插件加载失败；
- 编辑器的 `onChange` 回环导致输入卡死/光标跳动。

## 3. 约束（勘察结论）

- `plugin/lib/client.js` 是**手写单文件**，`window.__ModuleLoader__.load({id:'dsh-plugin-yearning', factory(require){...}})`，浏览器里只有 `require('react')` / `@deepseek-ai/*` 等宿主模块可用；第三方库不能靠 require 拿。
- 兄弟插件 dsh-usage 的 `lib/client.js` 是 496KB 的打包产物，同样用此格式 → 体积不是问题。
- 本机 node v22、npm 可用、registry 可达；`plugin/` 下目前**无** node_modules，需新增 devDependencies 并本地安装。
- 我的浏览器工具当前返回 `Browser access is disabled`，无法在本会话里做视觉验收；需你刷新 GUI 亲验（client 插件 HMR 仅在 `pnpm run dev:web` 同时运行时生效，未验证该 watcher）。

## 4. 方案对比与选型

| 方案 | 做法 | 取舍 | 结论 |
|---|---|---|---|
| A 轻量打磨（已排除） | 保留 textarea + 高亮镜像层 | 无重依赖，但高亮/补全天花板低 | 用户已否 |
| **B1 CodeMirror 6** | esbuild 把 CM6 内联进 client.js | 体积小、面板适配好、补全/高亮现成；代价=引入构建步骤 | **采用** |
| B2 Monaco | 同上但用 Monaco | 功能最强，但数 MB + Worker，侧栏面板偏重 | 否 |

## 5. 实现设计

### 5.1 文件与构建

- 新增 `plugin/src/client.js`：现有 client.js 全量逻辑迁入；顶部用 ESM `import` 引入 React 与 CM6 模块；底部 `export { apply, inject }`（不再自己调 `ModuleLoader.load`）。
- `SqlEditor` 用 CM6 `EditorView` 重写；其余组件（Workbench/LoginCard/结果表格等）保持原样。
- 新增 `plugin/build.mjs`：esbuild `bundle:true, format:'iife', globalName:'YnClient', platform:'browser', target:'es2020', external:['react','react/*','@deepseek-ai/*']`，`write:false` 取产物文本，外面包一层：
  ```js
  window.__ModuleLoader__.load({ id:'dsh-plugin-yearning', factory(require){
    <esbuild iife 产物，内部外部 require('react') 会走该参数>
    return YnClient;
  }});
  ```
- `package.json`：加 `scripts.build = "node build.mjs"`；devDependencies：`esbuild` + `@codemirror/state`、`@codemirror/view`、`@codemirror/commands`、`@codemirror/language`、`@codemirror/lang-sql`、`@codemirror/autocomplete`、`@codemirror/search`、`@lezer/highlight`。`files` 不变（产物 `lib/client.js` 照旧发布）。
- 依赖安装（plugin 目录内）：`env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY -u all_proxy -u NODE_USE_ENV_PROXY npm install --registry https://registry.npmmirror.com`（避开本机死代理 7897；npmmirror 可达已测）。

### 5.2 SqlEditor 组件（重写要点）

- Props 不变：`{value, onChange, onRun, tables, schemas, sourceId, schemaName}`。
- 受控同步：`EditorView.updateListener` 里把 `docChanged` 的文本 `onChange(next)`；外层 `value` 变化时仅当与当前 doc 不一致才 dispatch 替换（避免回环/光标跳动），用 `useRef` 存 view / 同步标志。
- 扩展：
  - 基础：`lineNumbers()`, `highlightActiveLineGutter()`, `history()`, `drawSelection()`, `highlightActiveLine()`, `bracketMatching()`, `closeBrackets()`, `autocompletion({override: [...], activateOnTyping:true})`, `keymap.of([...defaultKeymap, ...historyKeymap, ...completionKeymap, {key:'Mod-Enter', run: onRun}])`, `sql({dialect: MySQL})`, `syntaxHighlighting(HighlightStyle.define(...))`, `EditorView.theme(...)`。
  - 主题：`EditorView.theme({...}, {dark:false})` 里颜色一律用 `var(--dsw-alias-*)` / `var(--dsw-font-family)`，亮暗自动跟随宿主；不写死色值。
  - 尺寸：外层容器 flex:1、min-height:96px；编辑器 `height:"100%"`，内层 `.cm-scroller{overflow:auto}`。
  - 卸载：`useEffect` cleanup `view.destroy()`；`apply` 里注册的 CSS 仍由 `ctx.effect` 清理（沿用现有注入方式）。
- Ctrl+Enter 走 `onRun()`（与现状一致）；Tab/Enter/Esc 由 CM6 补全 keymap 处理。

### 5.3 智能补全引擎

- 一个 `CompletionSource`（`async (ctx) => ...`）：
  1. 取光标前文本 `ctx.matchBefore(/[\w.]*$/)` 与更长的上下文片段。
  2. 分析前文决定 expect：`表`（`FROM|JOIN|UPDATE|INTO|TABLE` 之后）、`列`（`SELECT|WHERE|ON|AND|OR|GROUP BY|ORDER BY|HAVING|SET` 之后，`<alias>.` 模式则解析别名→表）、否则 `混合`。
  3. 候选项池：关键字/函数（CM6 `sqlCompletionSource` 的 keyword/function + 我们补的常用 MySQL 函数）、`schemas`、`tables`、当前/指定表的字段（按 tableName 查内存缓存，未命中则 `apiCall('fields', ...)` 懒加载并缓存，沿用现有 colCache 思路）。
  4. 模糊匹配交给 CM6（它就是 fuzzy 打分）；每项带 `detail`（库/表/列/关键字）与 `type` 图标，`boost` 按上下文加权（expect=表则表优先，expect=列则列优先）。
  5. `validFor: /^[\w.]*$/` 保持打字时补全不闪退。
- 字段懒加载是异步的：首次补全触发 `fields` 请求，回来后调用 `startCompletion()` 再刷一次候选。

### 5.4 兼容与降级

- 保留现有 `complList` CSS 不再使用（可删）；新增 `.ynpEditor*` 少量样式。
- `fields` 接口失败/无权限时：静默跳过列候选，关键字/库/表仍可用；不弹错误。
- 若 CM6 初始化异常（极端情况）：`try/catch` 回退到原 textarea 版 SqlEditor（保留旧实现为 `FallbackSqlEditor`），保证可用性。

## 6. 验证方式

1. `npm run build` 成功；`node --check plugin/lib/client.js` 通过。
2. 检查产物：`grep` 确认 `require("react")`/宿主模块仍以 require 形式存在、无 `require("codemirror")` 漏网；产物体积记录（预期数百 KB）。
3. 对补全上下文判定函数写一个小 node 单测（纯函数，不依赖 DOM），覆盖 `FROM→表`、`<alias>.→列`、`WHERE→列` 三类。
4. 视觉/交互验收受限于浏览器工具不可用：请你在 GUI 里刷新页面后检查 —— 高亮/行号出现、输入 `sel` 出关键字、`FROM u` 出表、`u.` 出列、`Ctrl+Enter` 执行、亮暗主题跟随、切工单 tab 后 editor 正常销毁重建。
5. 不重启 DSH（Host 未改）；若界面未更新，刷新 GUI 即可。

## 7. 留给实现者的细节

- 具体 CM6 包的版本号以本地安装解析为准；`sql({dialect})` 用 MySQL（当前 Yearning 实例是 MySQL 协议；后续可有配置项）。
- `HighlightStyle` 的标签色值按宿主 token 做映射，视觉微调以你的反馈为准。
- 是否把 `src/`、`build.mjs` 加入 npm `files` 由发布策略决定（默认不加，产物自足）。

## 8. 待你确认

- 采用 **B1 + 构建改造** 的顺序与取舍是否 OK？
- 视觉微调（配色/字号/高度）允许我先用 token 做一版，再按你反馈迭代？
