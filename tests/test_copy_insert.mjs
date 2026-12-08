/**
 * 回归测试：复制为 INSERT（单选/多选结果行）的 SQL 字面量与 INSERT 生成。
 *
 * 验证对象
 * --------
 * client.js 的 sqlLiteral() / quoteIdent() / buildInsert()，确保生成的是
 * 可直接执行的合法 INSERT，且：
 * - NULL → NULL
 * - 数字 → 裸数字（忠实还原，不转字符串）
 * - 布尔 → 1/0（MySQL 惯例）
 * - Protobuf Timestamp(seconds=…,nanoseconds=…) → FROM_UNIXTIME(秒[.毫秒])
 * - 时间语义列里的裸 unix 秒/毫秒（字符串）→ 保持裸数字，防止误转日期字符串
 * - 其余字符串 → 单引号包裹，' 用 '' 转义
 * - 表名/列名支持 db.table 与反引号输入
 *
 * 做法：直接从 plugin/src/client.js 取出「时间戳格式化 + SQL 字面量」代码块
 * （真实源码，不复制），在 node 里执行并断言行为，避免测试与实现漂移。
 * 注意：源码保留注释锚点；built lib/client.js 被 esbuild 剥注释，故读 src。
 *
 * 运行: node tests/test_copy_insert.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC_PATH = join(ROOT, 'plugin', 'src', 'client.js');
const src = readFileSync(SRC_PATH, 'utf8');

// 从源码抽出「时间戳格式化 + SQL 字面量」代码块（含依赖：TS_NAME_RE /
// fmtTsName / tryFormatTs / exportCell / localStamp / sqlLiteral / quoteIdent /
// buildInsert），保证测的就是线上源码
const START = '// ---------- 时间戳格式化';
const END = '// ---------- main panel';
const startIdx = src.indexOf(START);
const endIdx = src.indexOf(END);
if (startIdx < 0 || endIdx < 0 || endIdx < startIdx) {
  throw new Error('无法定位 client.js 的格式化代码块（注释锚点被改动？）');
}
const block = src.slice(startIdx, endIdx);

const helpers = new Function(`${block}\nreturn { sqlLiteral, quoteIdent, buildInsert, analyzeSqlTable, fmtTsName, tryFormatTs };`)();
const { sqlLiteral, quoteIdent, buildInsert, analyzeSqlTable, fmtTsName } = helpers;

let failures = 0;
function check(name, cond, detail) {
  if (cond) {
    console.log(`[ok] ${name}`);
  } else {
    failures++;
    console.log(`[FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

// ---------- A. sqlLiteral：各值类型 ----------
check('null → NULL', sqlLiteral('note', null) === 'NULL');
check('undefined → NULL', sqlLiteral('note', undefined) === 'NULL');
check('整数 → 裸数字', sqlLiteral('id', 42) === '42');
check('小数 → 裸数字', sqlLiteral('amount', 42.5) === '42.5');
check('0 → 裸数字', sqlLiteral('id', 0) === '0');
check('布尔 true → 1', sqlLiteral('flag', true) === '1');
check('布尔 false → 0', sqlLiteral('flag', false) === '0');
check('普通字符串 → 单引号', sqlLiteral('name', 'Alice') === "'Alice'");
check("单引号转义 → ''", sqlLiteral('name', "O'Brien") === "'O''Brien'");
check('中文保留', sqlLiteral('name', '张三丰') === "'张三丰'");

// ---------- B. sqlLiteral：时间戳语义 ----------
{
  const got = sqlLiteral('created_at', 'Timestamp(seconds=1717200725, nanoseconds=0)');
  check('protobuf Timestamp → FROM_UNIXTIME(秒)', got === 'FROM_UNIXTIME(1717200725)', got);
}
{
  const got = sqlLiteral('created_at', 'Timestamp(seconds=1717200725, nanoseconds=500000000)');
  check('protobuf Timestamp 带纳秒 → 秒.毫秒', got === 'FROM_UNIXTIME(1717200725.500)', got);
}
check('时间列 10 位秒字符串 → 裸数字', sqlLiteral('created_at', '1717200725') === '1717200725');
check('时间列 13 位毫秒字符串 → 裸数字', sqlLiteral('created_at', '1717200725000') === '1717200725000');
check('时间列已是可读时间串 → 字符串字面量', sqlLiteral('created_at', '2026-12-01 14:52:19') === "'2026-12-01 14:52:19'");
check('非时间列大数字字符串 → 字符串字面量（不误转）', sqlLiteral('order_id', '1717200725000') === "'1717200725000'");
check('非时间列科学计数法不误转', sqlLiteral('order_id', '1.717200725e+12') === "'1.717200725e+12'");
check('时间列识别器仍工作', fmtTsName('created_at') && !fmtTsName('order_id'));

// ---------- C. quoteIdent：表名/列名 ----------
check('裸表名 → 反引号', quoteIdent('users') === '`users`');
check('db.table → 反引号分段', quoteIdent('db.users') === '`db`.`users`');
check('已反引号输入 → 归一化', quoteIdent('`users`') === '`users`');
check('已分段反引号输入 → 归一化', quoteIdent('`db`.`users`') === '`db`.`users`');

// ---------- D. buildInsert：单行/多行 ----------
{
  const rows = [{ id: 1, name: 'Alice' }];
  const got = buildInsert('users', ['id', 'name'], rows);
  check('单行 INSERT 有列名与 VALUES',
    got === 'INSERT INTO `users` (`id`, `name`)\nVALUES\n(1, \'Alice\');', got);
}
{
  const rows = [
    { id: 1, name: 'Alice', note: null },
    { id: 2, name: "O'Brien", note: 'hi' },
  ];
  const got = buildInsert('db.users', ['id', 'name', 'note'], rows);
  check('多行 INSERT 用多组 VALUES',
    got === 'INSERT INTO `db`.`users` (`id`, `name`, `note`)\nVALUES\n(1, \'Alice\', NULL),\n(2, \'O\'\'Brien\', \'hi\');', got);
}
{
  // 混合类型 + 时间戳：确保生成的 SQL 可执行且还原真实值
  const rows = [
    { id: 1, created_at: 'Timestamp(seconds=1717200725, nanoseconds=0)', enabled: true, amount: 0, note: null },
    { id: 2, created_at: '1717200725000', enabled: false, amount: 99.5, note: "a'b" },
  ];
  const got = buildInsert('t', ['id', 'created_at', 'enabled', 'amount', 'note'], rows);
  const ok = got.startsWith('INSERT INTO `t` (`id`, `created_at`, `enabled`, `amount`, `note`)\nVALUES\n')
    && got.includes('(1, FROM_UNIXTIME(1717200725), 1, 0, NULL)')
    && got.includes('(2, 1717200725000, 0, 99.5, \'a\'\'b\')')
    && got.endsWith(';');
  check('混合类型 INSERT 完整正确', ok, got);
}

// ---------- E. 不变量：复制为 INSERT 必须真的用到 buildInsert/sqlLiteral ----------
// 否则改了 helper 但按钮仍读 r.data 裸值，行为会漂移
const copyInsertBody = src.slice(src.indexOf('const copyInsert'), src.indexOf('const exportXlsx'));
check('copyInsert 调用 buildInsert', /buildInsert\(/.test(copyInsertBody));
check('copyInsert 用勾选行', /selRows/.test(copyInsertBody));
check('copyInsert 校验表名', /info\.table/.test(copyInsertBody));
check('copyInsert 写剪贴板', /clipboard\.writeText/.test(copyInsertBody));
{
  // 渲染必须出现「复制 INSERT」按钮与表名输入框
  const renderStart = src.indexOf("h2('div', { className: `${CSS_NS}tblWrap` }");
  const renderEnd = src.indexOf('// SQL 模板库', renderStart);   // 取渲染段之后最近的该注释
  if (renderStart < 0 || renderEnd < 0 || renderEnd < renderStart) {
    throw new Error('无法定位结果渲染代码段（tblWrap / SQL 模板库锚点被改动？）');
  }
  const fromRender = src.slice(renderStart, renderEnd);
  check('结果区有「复制 INSERT」按钮', /复制 INSERT/.test(fromRender));
  check('结果区不再有表名输入框', !/'表名（自动识别）'/.test(fromRender) && !/placeholder: '表名/.test(fromRender));
  check('复制 INSERT 按钮 title 含目标表', /目标表 \$\{insertInfo\.table\}/.test(fromRender));
  check('表格有全选复选框', /全选\/取消全选/.test(fromRender));
  check('表格有行勾选复选框', /勾选此行，复制为 INSERT/.test(fromRender));
}

// ---------- F. analyzeSqlTable：表名自动识别 + 仅单表可复制 ----------
{
  const cases = [
    ['单表', 'SELECT * FROM users', 'users', true],
    ['带库名', 'SELECT * FROM db.users u WHERE id=1', 'db.users', true],
    ['反引号库表', 'SELECT * FROM `zy`.`orders`', 'zy.orders', true],
    ['聚合单表', 'SELECT count(*) FROM users', 'users', true],
    ['字符串含 from', "SELECT 'from' AS x FROM users", 'users', true],
    ['JOIN 多表', 'SELECT * FROM users u JOIN orders o ON u.id=o.uid', null, false],
    ['逗号多表', 'SELECT * FROM a, b', null, false],
    ['子查询', 'SELECT * FROM (SELECT * FROM t) x', null, false],
    ['无 FROM', 'SELECT 1', null, false],
    ['注释干扰', 'SELECT * /* from x */ FROM users -- from y', 'users', true],
  ];
  let bad = 0;
  for (const [label, sql, wantTable, wantSingle] of cases) {
    const r = analyzeSqlTable(sql);
    const ok = r.table === wantTable && r.single === wantSingle;
    if (!ok) { bad++; console.log(`[FAIL] analyzeSqlTable ${label}: got=${JSON.stringify(r)} want=${wantTable}/${wantSingle}`); }
    else console.log(`[ok] analyzeSqlTable ${label} → ${r.table ?? 'null'} / single=${r.single}`);
  }
  failures += bad;
}

console.log('');
if (failures) {
  console.log(`[FAIL] ${failures} 项断言失败`);
  process.exit(1);
}
console.log('[ok] 复制为 INSERT 的字面量、INSERT 生成、表名自动识别与单表判定均正确');
