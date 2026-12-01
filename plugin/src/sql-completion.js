/** SQL 补全的上下文判定与候选项构造（纯函数，便于 node 单测）。 */

const TABLE_CTX = /\b(FROM|JOIN|UPDATE|INTO|TABLE)\b\s*[\w$]*$/i;
const COLUMN_CTX = /\b(SELECT|WHERE|ON|AND|OR|GROUP\s+BY|ORDER\s+BY|HAVING|SET)\b\s*[\w$]*$/i;
const ALIAS_DOT = /([A-Za-z_]\w*)\.[\w$]*$/;
const WORD = /[\w$]*$/;

const CLAUSE_KEYWORDS = new Set(['WHERE', 'ON', 'LEFT', 'RIGHT', 'INNER', 'OUTER', 'FULL', 'CROSS', 'GROUP', 'ORDER', 'HAVING', 'LIMIT', 'UNION', 'JOIN', 'SET', 'VALUES']);

/** 解析光标前文本里的 FROM/JOIN 表别名映射：别名（或表名本身）→ 真实表名。 */
export function parseTableAliases(before) {
  const text = typeof before === 'string' ? before : '';
  const map = {};
  const re = /\b(?:FROM|JOIN)\s+([A-Za-z_]\w*)(?:\s+(?:AS\s+)?([A-Za-z_]\w*))?/gi;
  let m;
  while ((m = re.exec(text))) {
    const table = m[1];
    const alias = m[2] && !CLAUSE_KEYWORDS.has(m[2].toUpperCase()) ? m[2] : null;
    if (alias) map[alias.toLowerCase()] = table;
    map[table.toLowerCase()] = table;
  }
  return map;
}

/** 从光标前文本推断当前补全期望。 */
export function analyzeSqlContext(before) {
  const text = typeof before === 'string' ? before : '';
  const aliasMatch = text.match(ALIAS_DOT);
  if (aliasMatch) return { expect: 'column', alias: aliasMatch[1], word: aliasMatch[0].split('.').pop() };
  const word = text.match(WORD)?.[0] ?? '';
  if (TABLE_CTX.test(text)) return { expect: 'table', alias: null, word };
  if (COLUMN_CTX.test(text)) {
    // `SELECT na`：字段列表刚开始，不能确定是列（也可能是表/关键字）；
    // 只有已出现 FROM（作用域内）或逗号后才按列补全。
    const selectOnly = /\bSELECT\s+[\w$]*$/i.test(text);
    if (!selectOnly || /\bFROM\b/i.test(text) || /,\s*[\w$]*$/.test(text)) {
      return { expect: 'column', alias: null, word };
    }
  }
  return { expect: 'mixed', alias: null, word };
}

/** 仅列上下文需要字段；把别名映射到真实表，返回去重的待查表。 */
export function planFieldLookups(before, tables = []) {
  const ctx = analyzeSqlContext(before);
  if (ctx.expect !== 'column') return [];
  const aliases = parseTableAliases(before);
  const valid = new Set(tables.map((t) => String(t).toLowerCase()));
  const wanted = ctx.alias
    ? [[ctx.alias, aliases[ctx.alias.toLowerCase()] || null]]
    : Object.entries(aliases).map(([a, t]) => [a, t]);
  const out = [];
  const seen = new Set();
  for (const [alias, table] of wanted) {
    if (!table || !valid.has(String(table).toLowerCase())) continue;
    const key = String(table).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ alias, table });
  }
  return out;
}

/** 合并库/表/列/关键字/函数成候选列表；前缀过滤交给 CM6 的模糊匹配。 */
export function buildSqlCompletionItems({ before = '', schemas = [], tables = [], columns = {}, keywords = [], functions = [] }) {
  const ctx = analyzeSqlContext(before);
  const items = [];
  const push = (label, detail, type, boost) => {
    if (!label || items.some((x) => x.label === label)) return;
    items.push({ label, detail, type, boost });
  };
  const tableBoost = ctx.expect === 'table' ? 30 : 10;
  const columnBoost = ctx.expect === 'column' ? 30 : 10;
  for (const k of keywords) push(k, '关键字', 'keyword', ctx.expect === 'mixed' ? 12 : 1);
  for (const f of functions) push(f, '函数', 'function', ctx.expect === 'mixed' ? 11 : 2);
  for (const s of schemas) push(s, '库', 'schema', ctx.expect === 'mixed' ? 9 : 1);
  for (const t of tables) push(t, '表', 'table', tableBoost);
  if (ctx.expect === 'column' && ctx.alias) {
    for (const c of columns[ctx.alias] ?? []) push(c, `列 · ${ctx.alias}`, 'column', columnBoost + 5);
  } else if (ctx.expect === 'column') {
    for (const cols of Object.values(columns)) for (const c of cols) push(c, '列', 'column', columnBoost);
  }
  return items.sort((a, b) => b.boost - a.boost);
}
