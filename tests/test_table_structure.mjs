/**
 * 结构回归测试：结果表格的 DOM 结构必须是 div.tblWrap > table > [thead, tbody]。
 *
 * 线上症状（2026-12-08/09 用户多轮反馈「表头和数据没对齐/挤在一起」）
 * --------
 * 用户从 DevTools 复制的真实 DOM 显示：
 *   <div class="ynptblWrap"><table class="ynptbl"><thead>…</thead></table>
 *     <tbody>…</tbody></div>
 * tbody 在 table 外面！数据行根本不参与表格布局（孤儿节点按内联内容流式渲染），
 * 所以数据永远对不齐表头。根因是加勾选列时 thead 结尾多写了一个右括号，
 * 把 table 提前闭合，tbody 变成了外层 div 的子节点——CSS 层面完全正常，
 * 纯 JSX 括号层级错误，且 esbuild 语法检查抓不到（语法合法、层级错误）。
 *
 * 做法
 * --------
 * 从 plugin/src/client.js 抽出「结果区渲染块」（真实源码，不复制），
 * 用 React 真实的 createElement 求值，断言元素树：table 的 children 里
 * 必须同时有 thead 和 tbody（tbody 必须是 table 的子节点）。
 *
 * 运行: node tests/test_table_structure.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(join(ROOT, 'plugin', 'src', 'client.js'), 'utf8');

// 1) 定位结果区渲染块：从 results.length ? h2('div', {box} 到 // SQL 模板库 注释之前
const START = "results.length ? h2('div', { className: `${CSS_NS}box` },";
const END = '// SQL 模板库';
const s0 = src.indexOf(START);
const s1 = src.indexOf(END, s0);
if (s0 < 0 || s1 < 0) throw new Error('无法定位结果区渲染块（锚点被改动？）');
let code = src.slice(s0, s1).trim();
if (code.endsWith(',')) code = code.slice(0, -1);   // 去掉三元表达式结尾的逗号

// 2) 用 React 真实 createElement 求值（react 在 plugin/node_modules）
const req = createRequire(import.meta.url);
const React = req(join(ROOT, 'plugin', 'node_modules', 'react'));
const h2 = React.createElement;

const CSS_NS = 'ynp';
const results = [{ field: ['id', 'name'], data: [{ id: 1, name: 'a' }, { id: 2, name: 'b' }] }];
const mocks = {
  h2, CSS_NS, results,
  activeTab: { resultIdx: 0, busy: false },
  cur: results[0],
  selRows: new Set([0]),
  MAX_TBL_ROWS: 500,
  toggleAll: () => {}, toggleRow: () => {},
  tryFormatTs: () => null,
  navigator: { clipboard: null },
  insertInfo: { single: true, table: 'users' },
  canInsert: true,
  qres: { query_time: 1 },
  copyInsert: () => {}, exportCsv: () => {}, exportXlsx: () => {}, copyMarkdown: () => {},
  updateTab: () => {},
};
const fn = new Function(...Object.keys(mocks), `"use strict"; return (\n${code}\n);`);
const box = fn(...Object.values(mocks));

let failures = 0;
const check = (name, cond, detail) => {
  if (cond) console.log(`[ok] ${name}`);
  else { failures++; console.log(`[FAIL] ${name}${detail ? ` — ${detail}` : ''}`); }
};
const kid = (el, i) => (Array.isArray(el.props.children) ? el.props.children[i] : el.props.children);
// React createElement 不会展平嵌套数组（渲染期才展平），测试里手动递归展平
function flat(c, out = []) {
  if (Array.isArray(c)) { for (const x of c) flat(x, out); return out; }
  if (c === null || c === undefined || c === false) return out;
  out.push(c); return out;
}
const kids = (el) => flat(el.props.children);
const tag = (el) => (el && typeof el === 'object' && typeof el.type === 'string') ? el.type : null;

// 3) 结构断言
check('结果区 box 是 div', tag(box) === 'div', `got ${tag(box)}`);
const boxKids = kids(box);
check('box 有 3 个子块(tabs + tblWrap + 按钮行)', boxKids.filter((x) => tag(x) === 'div').length === 3,
  JSON.stringify(boxKids.map((x) => tag(x))));
const tblWrap = boxKids.find((x) => tag(x) === 'div' && (x.props.className || '').includes('tblWrap'));
check('找到 tblWrap div', !!tblWrap);
const wrapKids = kids(tblWrap);
const table = wrapKids.find((x) => tag(x) === 'table');
check('tblWrap 的子节点里有 table', !!table,
  `children=${wrapKids.map((x) => tag(x) || typeof x).join(',')}`);

const tableKids = kids(table);
const types = tableKids.map((x) => tag(x));
check('★ table 的子节点包含 thead', types.includes('thead'), `children=${types}`);
check('★ table 的子节点包含 tbody（不在 table 外！）', types.includes('tbody'), `children=${types}`);
check('table 的 className 含 ynptbl', (table.props.className || '').includes('ynptbl'));

const thead = tableKids.find((x) => tag(x) === 'thead');
const tbody = tableKids.find((x) => tag(x) === 'tbody');
// thead: 勾选 th + 字段 th×2
const ths = kids(kid(thead, 0)).filter((x) => tag(x) === 'th');
check('thead 有 3 个 th（勾选列+2 字段）', ths.length === 3, `got ${ths.length}`);
check('第一个 th 是勾选列(chkCol)', (ths[0].props.className || '').includes('chkCol'));
// tbody: 2 行，每行 3 个 td（勾选列+2 字段）
const trs = kids(tbody).filter((x) => tag(x) === 'tr');
check('tbody 有 2 个 tr', trs.length === 2, `got ${trs.length}`);
const tds = kids(trs[0]).filter((x) => tag(x) === 'td');
check('数据行有 3 个 td（勾选列+2 字段）', tds.length === 3, `got ${tds.length}`);
check('数据行第一个 td 是勾选列(chkCol)', (tds[0].props.className || '').includes('chkCol'));
check('数据 td 内容正确', kid(tds[1], 0) === '1' && kid(tds[2], 0) === 'a');

console.log('');
if (failures) { console.log(`[FAIL] ${failures} 项断言失败`); process.exit(1); }
console.log('[ok] 结果表格 DOM 结构正确：div.tblWrap > table > [thead, tbody]');
