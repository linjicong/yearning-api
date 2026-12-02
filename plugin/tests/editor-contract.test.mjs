import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, '..', 'src', 'client.js'), 'utf8');

test('SqlEditor 保留对外 props 签名', () => {
  assert.ok(src.includes('function SqlEditor({ value, onChange, onRun, tables, schemas, sourceId, schemaName })'));
});

test('使用 CodeMirror 6 的核心扩展', () => {
  for (const token of ['EditorView', 'lineNumbers', 'bracketMatching', 'autocompletion', 'sql(', 'HighlightStyle', 'EditorView.theme']) {
    assert.ok(src.includes(token), `missing ${token}`);
  }
});

test('Ctrl+Enter 执行绑定存在', () => {
  assert.ok(src.includes('"Mod-Enter"') || src.includes("'Mod-Enter'"));
});

test('编辑器卸载时销毁 view', () => {
  assert.ok(src.includes('view.destroy()'));
  assert.ok(src.includes('ctx.effect'));
});

test('补全 source 同步返回候选并门控字段懒加载', () => {
  assert.ok(src.includes('const sqlCompletions = (context) =>'));
  assert.ok(src.includes('planFieldLookups('));
  assert.ok(src.includes("'fields timeout'"));
  assert.ok(src.includes('inFlightRef.current[key] = task'));
  assert.ok(src.includes('options: makeOptions(columns, before)'));
  assert.ok(src.includes('startCompletion(context.view)'));
});

test('CM6 初始化失败时回退旧编辑器', () => {
  assert.ok(src.includes('function FallbackSqlEditor('));
  assert.ok(src.includes('setFailed(true)'));
});

test('主题颜色走宿主 token 并有 fallback', () => {
  const start = src.indexOf('EditorView.theme(');
  assert.ok(start >= 0);
  const segment = src.slice(start, start + 2500);
  assert.ok(segment.includes('var(--dsw-'));
});
