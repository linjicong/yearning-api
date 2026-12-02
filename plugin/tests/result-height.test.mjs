import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, '..', 'src', 'client.js'), 'utf8');

test('结果表格限制约 10 行高并在内部滚动', () => {
  const match = src.match(/\$\{CSS_NS\}tblWrap\{([^}]*)\}/);
  assert.ok(match, 'tblWrap 样式未找到');
  assert.match(match[1], /max-height:\s*28\dpx/); // 约 10 行（每行 ~25px + 表头）
  assert.match(match[1], /overflow:auto/);
});
