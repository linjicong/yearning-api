import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, '..', 'src', 'client.js'), 'utf8');

test('右列外层不滚动，改由主内容区滚动', () => {
  assert.match(src, /\$\{CSS_NS\}right\{[^}]*overflow:hidden/);
  assert.match(src, /\$\{CSS_NS\}rightMain\{[^}]*overflow:auto/);
  assert.match(src, /\$\{CSS_NS\}rightMain\{[^}]*flex:1/);
  assert.match(src, /\$\{CSS_NS\}rightMain\{[^}]*min-height:0/);
});

test('渲染结构：查询主内容与历史分离', () => {
  assert.ok(src.includes("className: `${CSS_NS}rightMain`"));
  // 历史盒必须出现在 rightMain 关闭之后（常驻底部，不被主区滚动裁掉）
  const mainIdx = src.indexOf('className: `${CSS_NS}rightMain`');
  const histIdx = src.indexOf("'查询历史'");
  assert.ok(mainIdx > 0 && histIdx > mainIdx);
});

test('历史盒不可被 flex 压缩到 0', () => {
  assert.match(src, /history\.length \? h2\('div', \{ className: `\$\{CSS_NS\}box`, style: \{ [^}]*flex: 'none'/);
  assert.match(src, /history\.length \? h2\('div', \{ className: `\$\{CSS_NS\}box`, style: \{ [^}]*minHeight: \d+/);
});

test('输入框包含 padding 在内不超过父容器宽度', () => {
  assert.match(src, /\.\$\{CSS_NS\}input,\.\$\{CSS_NS\}textarea,\.\$\{CSS_NS\}select\{[^}]*box-sizing:border-box/);
});
