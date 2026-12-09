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
// box-sizing 契约：插件整个子树必须 border-box（否则 panel height:100% + padding 撑出容器 30px，
// 底部的 SQL 工单区被裁——2026-12-09 用户实测 panel 1248 vs 容器 1218 实锤）
check('插件 CSS 声明 view 子树 box-sizing:border-box',
  /\$\{CSS_NS\}view, \.\$\{CSS_NS\}view \*, \.\$\{CSS_NS\}view \*::before, \.\$\{CSS_NS\}view \*::after\{box-sizing:border-box\}/.test(src),
  '缺少 box-sizing:border-box 规则');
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

// ================= SQL 工单区结构（right > rightMain 可滚动内容列） =================
// 线上症状（2026-12-09）：工单区右列内容直接放在 overflow:hidden 的 right 里，
// 无滚动容器，内容超高被裁——最下面（预检结果/工单列表）超出界面够不到。
// 修复：右列内容包一层 rightMain（overflow:auto）。此测试防回归。
{
  const START2 = "h2('div', { className: `${CSS_NS}box`, style: orderZoneOpen ?";
  const s2 = src.indexOf(START2);
  const tail = src.indexOf("'撤单')", s2);
  if (s2 < 0 || tail < 0) throw new Error('无法定位 SQL 工单区渲染块（锚点被改动？）');
  let code2 = src.slice(s2, tail + `'撤单')`.length);
  // 尾部补上与源码一致的收尾（与源码同步维护；测试作用域止于 box 表达式，不含外层 body 的闭合）
  code2 += ' : null))) : null))) : null)';
  const m2 = {
    h2, CSS_NS,
    orderZoneOpen: true,
    setOrderZoneOpen: () => {},
    orders: [{ work_id: 'w1', data_base: 'db', table: '', date: '2026-12-09 10:00', type: 1, text: '测试', status: 2 }],
    refreshOrders: () => {}, ordersBusy: false,
    changeSources: [{ source: 's1', source_id: 'sid', id_c: '生产' }],
    orderSel: { source_id: 'sid' }, selectOrderSource: () => {},
    orderKind: 1, setOrderKind: () => {},
    orderSchema: 'db', orderSchemas: ['db'], rememberSchema: () => {},
    orderSql: 'UPDATE t SET a=1', setOrderSql: () => {},
    orderText: '说明', setOrderText: () => {},
    doSqlTest: () => {}, doSqlPost: () => {}, doSqlUndo: () => {},
    auditResult: { unavailable: false, items: [{ level: 1, table_name: 't', text: '警告' }] },
    ORDER_STATUS: { 1: '已执行', 2: '待审核' },
  };
  const fn2 = new Function(...Object.keys(m2), `"use strict"; return (\n${code2}\n);`);
  const box2 = fn2(...Object.values(m2));

  const byTag = (list, t) => list.filter((x) => tag(x) === t);
  const kids2 = kids(box2);
  check('工单区 box 是 div', tag(box2) === 'div' && (box2.props.className || '').includes('box'));
  const zone2 = kids2.find((x) => tag(x) === 'div' && (x.props.className || '').includes('zone'));
  check('box 里有 zone（展开态）', !!zone2);
  const zk = kids(zone2);
  const right2 = zk.find((x) => tag(x) === 'div' && (x.props.className || '').includes('right'));
  check('zone 里有 right', !!right2);
  const rk = kids(right2);
  check('★ right 的子节点是 rightMain（可滚动）', rk.length === 1 && (rk[0].props.className || '').includes('rightMain'),
    `children=${rk.map((x) => tag(x)).join(',')}`);
  const rm = rk[0];
  const rmk = kids(rm);
  const rows = byTag(rmk, 'div');
  check('rightMain 里有表单行(≥2 个 div)', rows.length >= 2, `divs=${rows.length}`);
  check('rightMain 里有 textarea(变更 SQL)', rmk.some((x) => tag(x) === 'textarea'));
  check('rightMain 里有 input(工单说明)', rmk.some((x) => tag(x) === 'input' && (x.props.placeholder || '').includes('工单说明')));
  const scrollLists = rmk.filter((x) => tag(x) === 'div' && (x.props.className || '').includes('scrollList'));
  check('rightMain 里有预检/工单列表(≥1 个 scrollList)', scrollLists.length >= 1, `lists=${scrollLists.length}`);
  // 预检明细行与工单行都是 ynp_hist：用工单列表里的「含撤单按钮的行」来区分
  const undoRow = scrollLists.flatMap((l) => kids(l)).find((row) =>
    tag(row) === 'div' && (row.props.className || '').includes('hist')
      && kids(row).some((x) => tag(x) === 'button'));
  check('工单列表行渲染(含撤单按钮)', !!undoRow);

  console.log('');
  if (failures) { console.log(`[FAIL] ${failures} 项断言失败`); process.exit(1); }
  console.log('[ok] SQL 工单区 DOM 结构正确：right > rightMain > 表单/列表（可滚动，不再溢出）');
}
