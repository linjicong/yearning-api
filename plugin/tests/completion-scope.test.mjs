import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, '..', 'src', 'client.js'), 'utf8');

test('makeOptions 不引用 sqlCompletions 作用域外的 context', () => {
  const match = src.match(/const makeOptions = (\([\s\S]*?)\n\n\s*const sqlCompletions/);
  assert.ok(match, 'makeOptions 定义未找到');
  const stub = () => [{ label: 'x', detail: '', type: 'keyword', boost: 1 }];
  const makeOptions = new Function('buildSqlCompletionItems', 'metaRef', 'SQL_KEYWORDS', `return ${match[1]};`)(
    stub, { current: { schemas: [], tables: [] } }, ['SELECT'],
  );
  assert.doesNotThrow(() => makeOptions([], 'SELECT na'));
  assert.deepEqual(makeOptions([], 'SELECT na'), [{ label: 'x', detail: '', type: 'keyword', boost: 1 }]);
});
